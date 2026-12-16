import { useQuery } from "@tanstack/react-query";
import { Activity, Check, Clock3, Database, Globe, Inbox, RefreshCw, Send, Server, ShieldCheck, ShieldX, Users, X, Zap } from "lucide-react";
import type { Me } from "../../shared/http";
import { adminApi } from "../api";
import { Panel, StatCard, errorText } from "../components";

const ICONS: Record<string, typeof Send> = {
  Postfix: Send,
  Dovecot: Inbox,
  Rspamd: ShieldCheck,
  MariaDB: Database,
  Redis: Zap,
  ClamAV: ShieldX,
  Worker: Clock3,
  Controller: Server,
};

const STATUS_LABEL: Record<string, string> = {
  healthy: "Healthy",
  down: "Down",
  starting: "Starting",
  disabled: "Off",
};

export function PageHeading({ title, subtitle, onRefresh }: { title: string; subtitle: string; onRefresh?: () => void }) {
  return (
    <section className="page-heading">
      <div>
        <p className="eyebrow">MAIL SERVER</p>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      {onRefresh && (
        <button className="refresh" onClick={onRefresh}>
          <RefreshCw size={16} /> Refresh
        </button>
      )}
    </section>
  );
}

export function OverviewPage({ me }: { me: Me }) {
  return me.role === "super" ? <SuperOverview /> : <DomainOverview me={me} />;
}

function SuperOverview() {
  const health = useQuery({ queryKey: ["health"], queryFn: adminApi.health, refetchInterval: 15_000 });
  const stats = useQuery({ queryKey: ["stats"], queryFn: adminApi.stats, refetchInterval: 30_000 });
  const h = health.data;
  const allHealthy = h && h.summary.requiredHealthy === h.summary.requiredTotal;
  const s = stats.data;
  const rspamdNote = s?.rspamdAvailable ? "via rspamd" : "rspamd unreachable";

  return (
    <>
      <PageHeading
        title="Overview"
        subtitle="Mail infrastructure and delivery health."
        onRefresh={() => {
          void health.refetch();
          void stats.refetch();
        }}
      />
      {health.error ? (
        <div className="health-banner" style={{ background: "#fde7e7", borderColor: "#f3c9c9" }}>
          <div className="health-check" style={{ background: "#d3352f" }}>
            <X size={19} />
          </div>
          <div>
            <strong>Couldn't reach the API</strong>
            <span>{errorText(health.error)}</span>
          </div>
        </div>
      ) : h ? (
        <div className="health-banner" style={allHealthy ? undefined : { background: "#fef3d9", borderColor: "#f7e2ad" }}>
          <div className="health-check" style={allHealthy ? undefined : { background: "#b3790a" }}>
            <Check size={19} />
          </div>
          <div>
            <strong>{allHealthy ? "All systems operational" : "Some required services are down"}</strong>
            <span>
              {h.summary.requiredHealthy} of {h.summary.requiredTotal} required services healthy
            </span>
          </div>
          <div className="updated">
            <Clock3 size={15} /> Updated {new Date(health.dataUpdatedAt).toLocaleTimeString()}
          </div>
        </div>
      ) : null}

      <section className="stats-grid">
        <StatCard icon={Users} label="Mailboxes" value={s?.mailboxCount ?? "—"} tone="blue" note={`${s?.domainCount ?? 0} domain(s)`} />
        <StatCard icon={Activity} label="Messages scanned" value={s?.rspamd?.scanned ?? "—"} tone="violet" note={rspamdNote} />
        <StatCard icon={ShieldX} label="Spam rejected" value={s?.rspamd?.actions?.reject ?? "—"} tone="amber" note={rspamdNote} />
        <StatCard icon={ShieldCheck} label="Clean" value={s?.rspamd?.actions?.["no action"] ?? "—"} tone="green" note={rspamdNote} />
      </section>

      <Panel title="Services" subtitle="Live checks against each container">
        <div className="service-table">
          <div className="service-row table-head" style={{ gridTemplateColumns: "2fr .9fr .8fr" }}>
            <span>SERVICE</span>
            <span>STATUS</span>
            <span>LATENCY</span>
          </div>
          {(h?.services ?? []).map((svc) => {
            const Icon = ICONS[svc.name] ?? Server;
            return (
              <div className={`service-row ${svc.status === "disabled" ? "muted-row" : ""}`} key={svc.name} style={{ gridTemplateColumns: "2fr .9fr .8fr" }}>
                <div className="service-name">
                  <div className="service-icon blue">
                    <Icon size={17} />
                  </div>
                  <div>
                    <strong>
                      {svc.name}
                      {svc.optional && <small style={{ marginLeft: 6, opacity: 0.6 }}>optional</small>}
                    </strong>
                    <span>{svc.detail}</span>
                  </div>
                </div>
                <span className={svc.status === "healthy" ? "healthy" : "unhealthy"}>
                  <i /> {STATUS_LABEL[svc.status] ?? svc.status}
                </span>
                <span>{svc.latencyMs != null ? `${svc.latencyMs} ms` : "—"}</span>
              </div>
            );
          })}
        </div>
      </Panel>
    </>
  );
}

function DomainOverview({ me }: { me: Me }) {
  const mailboxes = useQuery({ queryKey: ["mailboxes"], queryFn: adminApi.mailboxes });
  const domains = useQuery({ queryKey: ["domains"], queryFn: adminApi.domains });
  return (
    <>
      <PageHeading title="Overview" subtitle={`Managing ${me.domain}`} />
      <Panel title="Your domain" subtitle={me.domain}>
        <div className="stats-grid">
          <StatCard icon={Users} label="Mailboxes" value={mailboxes.data?.mailboxes.length ?? "—"} tone="blue" note={me.domain} />
          <StatCard icon={Globe} label="Aliases" value={domains.data?.domains[0]?.aliasCount ?? "—"} tone="violet" note={me.domain} />
        </div>
      </Panel>
    </>
  );
}
