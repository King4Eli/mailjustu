import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminApi, type OptionalService } from "../api";
import { ErrorText, Panel, Toggle } from "../components";
import { PageHeading } from "./Overview";

const TRANSITIONAL = new Set(["starting", "stopping", "pulling"]);

const STATUS_TEXT: Record<string, string> = {
  running: "Running",
  stopped: "Off",
  starting: "Starting…",
  stopping: "Stopping…",
  pulling: "Downloading image…",
  error: "Error",
};

export function ServicesPage() {
  const qc = useQueryClient();
  const services = useQuery({
    queryKey: ["services"],
    queryFn: adminApi.services,
    // Poll quickly while something is changing, slowly otherwise.
    refetchInterval: (q) =>
      q.state.data?.services.some((s) => TRANSITIONAL.has(s.status)) ? 2_000 : 15_000,
  });
  const toggle = useMutation({
    mutationFn: (v: { name: string; enabled: boolean }) => adminApi.setService(v.name, v.enabled),
    onMutate: async (v) => {
      await qc.cancelQueries({ queryKey: ["services"] });
      qc.setQueryData(["services"], (old: Awaited<ReturnType<typeof adminApi.services>> | undefined) =>
        old && {
          ...old,
          services: old.services.map((s) =>
            s.name === v.name ? { ...s, enabled: v.enabled, status: v.enabled ? "starting" : "stopping" } : s,
          ),
        },
      );
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["services"] });
      void qc.invalidateQueries({ queryKey: ["health"] });
    },
  });

  return (
    <>
      <PageHeading
        title="Services"
        subtitle="Optional containers. Switching one on starts it within seconds; switching it off stops and removes it."
        onRefresh={() => void services.refetch()}
      />
      {services.data && !services.data.controllerOnline && (
        <div className="notice">
          The service controller (<code>mailctl</code>) isn't reporting in, so changes here won't take effect until it
          runs. Check <code>docker compose ps mailctl</code>.
        </div>
      )}
      <Panel title="Optional services" subtitle="Core services (Postfix, Dovecot, rspamd, MariaDB) always run.">
        <ErrorText error={services.error || toggle.error} />
        <div className="service-table">
          <div className="service-row table-head" style={{ gridTemplateColumns: "2.2fr 1fr 56px" }}>
            <span>SERVICE</span>
            <span>STATUS</span>
            <span>ON</span>
          </div>
          {services.data?.services.map((s) => <ServiceRow key={s.name} service={s} onToggle={(enabled) => toggle.mutate({ name: s.name, enabled })} />)}
        </div>
      </Panel>
    </>
  );
}

function ServiceRow({ service, onToggle }: { service: OptionalService; onToggle: (enabled: boolean) => void }) {
  return (
    <div className="service-row" style={{ gridTemplateColumns: "2.2fr 1fr 56px" }}>
      <div className="service-name">
        <div>
          <strong>{service.label}</strong>
          <span>{service.description}</span>
        </div>
      </div>
      <div>
        <span className={service.status === "running" ? "healthy" : "unhealthy"}>
          <i /> {STATUS_TEXT[service.status] ?? service.status}
        </span>
        {service.statusDetail && (
          <div className={`service-status ${service.status === "error" ? "error" : ""}`}>{service.statusDetail}</div>
        )}
      </div>
      <Toggle
        checked={service.enabled}
        label={`${service.enabled ? "Turn off" : "Turn on"} ${service.label}`}
        disabled={TRANSITIONAL.has(service.status)}
        onChange={onToggle}
      />
    </div>
  );
}
