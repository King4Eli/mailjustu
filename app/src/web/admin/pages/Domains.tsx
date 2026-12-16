import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import type { Me } from "../../shared/http";
import { adminApi, type Domain, type DomainDefaults } from "../api";
import { ConfirmDeleteModal, DnsRecords, ErrorText, Panel } from "../components";
import { PageHeading } from "./Overview";

function LimitInputs({ defaults, values, onChange }: {
  defaults?: DomainDefaults;
  values: { maxMailboxes: string; maxAliasesPerMailbox: string; quotaMb: string };
  onChange: (v: { maxMailboxes: string; maxAliasesPerMailbox: string; quotaMb: string }) => void;
}) {
  const field = (key: keyof typeof values, label: string, dflt: number | null | undefined) => (
    <input
      type="number"
      min="0"
      placeholder={`${label} (default ${dflt ?? "∞"})`}
      value={values[key]}
      onChange={(e) => onChange({ ...values, [key]: e.target.value })}
      style={{ maxWidth: 210 }}
      aria-label={label}
    />
  );
  return (
    <>
      {field("maxMailboxes", "Max mailboxes", defaults?.maxMailboxesPerDomain)}
      {field("maxAliasesPerMailbox", "Max aliases/mailbox", defaults?.maxAliasesPerMailbox)}
      {field("quotaMb", "Quota MB/mailbox", defaults?.quotaMb)}
    </>
  );
}

const emptyLimits = { maxMailboxes: "", maxAliasesPerMailbox: "", quotaMb: "" };

export function DomainsPage({ me }: { me: Me }) {
  const qc = useQueryClient();
  const isSuper = me.role === "super";
  const domains = useQuery({ queryKey: ["domains"], queryFn: adminApi.domains });
  const [expanded, setExpanded] = useState<number | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Domain | null>(null);
  const [name, setName] = useState("");
  const [limits, setLimits] = useState(emptyLimits);
  const invalidate = () => qc.invalidateQueries({ queryKey: ["domains"] });
  const defaults = domains.data?.defaults;

  const create = useMutation({
    mutationFn: () => adminApi.createDomain(name.trim(), limits),
    onSuccess: async (res) => {
      setName("");
      setLimits(emptyLimits);
      await invalidate();
      setExpanded((res as { id: number }).id);
    },
  });

  const show = (v: number | null | undefined, d: number | null | undefined, unit = "") =>
    v ? `${v}${unit}` : `default (${d ? `${d}${unit}` : "∞"})`;

  return (
    <>
      <PageHeading title="Domains" subtitle="Domains this server receives mail for." onRefresh={invalidate} />
      <Panel title="Domains" subtitle="Click a domain for the DNS records it needs.">
        {isSuper && (
          <>
            <form
              className="mailbox-form"
              onSubmit={(e) => {
                e.preventDefault();
                create.mutate();
              }}
            >
              <input type="text" required placeholder="example.com" value={name} onChange={(e) => setName(e.target.value)} aria-label="Domain name" />
              <LimitInputs defaults={defaults} values={limits} onChange={setLimits} />
              <button type="submit" className="refresh" disabled={create.isPending}>
                <Plus size={16} /> {create.isPending ? "Adding…" : "Add domain"}
              </button>
            </form>
            <ErrorText error={create.error} />
          </>
        )}
        <ErrorText error={domains.error} />
        <div className="service-table" style={{ marginTop: 20 }}>
          <div className="service-row table-head" style={{ gridTemplateColumns: "1.3fr .6fr .8fr .8fr .8fr 32px" }}>
            <span>DOMAIN</span>
            <span>MAILBOXES</span>
            <span>MAILBOX LIMIT</span>
            <span>ALIAS LIMIT</span>
            <span>QUOTA</span>
            <span />
          </div>
          {domains.data?.domains.map((d) => (
            <div key={d.id}>
              <div
                className="service-row"
                style={{ gridTemplateColumns: "1.3fr .6fr .8fr .8fr .8fr 32px", cursor: "pointer" }}
                onClick={() => setExpanded(expanded === d.id ? null : d.id)}
              >
                <span>{d.name}</span>
                <span>{d.mailboxCount}</span>
                <span>{show(d.max_mailboxes, defaults?.maxMailboxesPerDomain)}</span>
                <span>{show(d.max_aliases_per_mailbox, defaults?.maxAliasesPerMailbox)}</span>
                <span>{show(d.quota_mb, defaults?.quotaMb, " MB")}</span>
                {isSuper && d.name !== me.domain ? (
                  <button
                    className="row-menu"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPendingDelete(d);
                    }}
                    aria-label={`Delete ${d.name}`}
                  >
                    <Trash2 size={16} />
                  </button>
                ) : (
                  <span />
                )}
              </div>
              {expanded === d.id && (
                <>
                  <DnsRecords records={d.dnsRecords} />
                  {isSuper && <EditLimits domain={d} defaults={defaults} onSaved={invalidate} />}
                </>
              )}
            </div>
          ))}
          {domains.data?.domains.length === 0 && <div className="empty">No domains yet.</div>}
        </div>
      </Panel>
      {pendingDelete && (
        <ConfirmDeleteModal
          title="Delete domain?"
          message={`This deletes ${pendingDelete.name}, its DKIM key, and every mailbox and alias on it (${pendingDelete.mailboxCount} mailbox${pendingDelete.mailboxCount === 1 ? "" : "es"}).`}
          confirmText={pendingDelete.name}
          onCancel={() => setPendingDelete(null)}
          onConfirm={async () => {
            await adminApi.deleteDomain(pendingDelete.id);
            setPendingDelete(null);
            await invalidate();
            await qc.invalidateQueries({ queryKey: ["mailboxes"] });
          }}
        />
      )}
    </>
  );
}

function EditLimits({ domain, defaults, onSaved }: { domain: Domain; defaults?: DomainDefaults; onSaved: () => void }) {
  const [values, setValues] = useState({
    maxMailboxes: domain.max_mailboxes?.toString() ?? "",
    maxAliasesPerMailbox: domain.max_aliases_per_mailbox?.toString() ?? "",
    quotaMb: domain.quota_mb?.toString() ?? "",
  });
  const save = useMutation({ mutationFn: () => adminApi.updateDomain(domain.id, values), onSuccess: onSaved });
  return (
    <form
      className="mailbox-form"
      style={{ marginTop: 4 }}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <LimitInputs defaults={defaults} values={values} onChange={setValues} />
      <button type="submit" className="refresh" disabled={save.isPending}>
        {save.isPending ? "Saving…" : "Save limits"}
      </button>
      <ErrorText error={save.error} />
    </form>
  );
}
