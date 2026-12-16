import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Plus, Trash2 } from "lucide-react";
import type { Me, Role } from "../../shared/http";
import { adminApi, type Mailbox } from "../api";
import { ConfirmDeleteModal, ErrorText, Panel, PasswordInput, StorageUsage, Toggle } from "../components";
import { PageHeading } from "./Overview";

const ROLE_LABEL: Record<Role, string> = { user: "User", domain: "Domain admin", super: "Super admin" };

export function MailboxesPage({ me }: { me: Me }) {
  const qc = useQueryClient();
  const isSuper = me.role === "super";
  const mailboxes = useQuery({ queryKey: ["mailboxes"], queryFn: adminApi.mailboxes });
  const [pendingDelete, setPendingDelete] = useState<Mailbox | null>(null);
  const [resetting, setResetting] = useState<Mailbox | null>(null);
  const invalidate = () => qc.invalidateQueries({ queryKey: ["mailboxes"] });

  const update = useMutation({
    mutationFn: (v: { id: number; patch: Parameters<typeof adminApi.updateMailbox>[1] }) =>
      adminApi.updateMailbox(v.id, v.patch),
    onSettled: invalidate,
  });

  const cols = isSuper ? "1.6fr .7fr 1.1fr .9fr 56px 32px 32px" : "1.6fr .7fr 1.1fr 56px 32px 32px";

  return (
    <>
      <PageHeading title="Mailboxes" subtitle="Create, disable and remove mail accounts." onRefresh={invalidate} />
      <Panel title="Mailboxes" subtitle={isSuper ? "All domains" : me.domain}>
        <CreateMailboxForm isSuper={isSuper} defaultDomain={me.domain} onCreated={invalidate} />
        <ErrorText error={mailboxes.error || update.error} />
        <div className="service-table" style={{ marginTop: 20 }}>
          <div className="service-row table-head" style={{ gridTemplateColumns: cols }}>
            <span>EMAIL</span>
            <span>CREATED</span>
            <span>STORAGE</span>
            {isSuper && <span>ROLE</span>}
            <span>ACTIVE</span>
            <span />
            <span />
          </div>
          {mailboxes.data?.mailboxes.map((m) => {
            const isSelf = m.email === me.email;
            return (
              <div className={`service-row ${m.active ? "" : "muted-row"}`} key={m.id} style={{ gridTemplateColumns: cols }}>
                <span>
                  {m.email}
                  {isSelf && <small style={{ marginLeft: 6, opacity: 0.6 }}>you</small>}
                </span>
                <span>{new Date(m.created_at).toLocaleDateString()}</span>
                <StorageUsage usedBytes={m.storageUsedBytes} quotaMb={m.quota_mb} />
                {isSuper && (
                  <select
                    className="role-select"
                    value={m.role}
                    disabled={isSelf}
                    aria-label={`Role of ${m.email}`}
                    onChange={(e) => update.mutate({ id: m.id, patch: { role: e.target.value as Role } })}
                  >
                    {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
                      <option key={r} value={r}>
                        {ROLE_LABEL[r]}
                      </option>
                    ))}
                  </select>
                )}
                <Toggle
                  checked={m.active}
                  disabled={isSelf}
                  label={`${m.active ? "Disable" : "Enable"} ${m.email}`}
                  onChange={(active) => update.mutate({ id: m.id, patch: { active } })}
                />
                <button className="row-menu" onClick={() => setResetting(m)} aria-label={`Reset password for ${m.email}`} title="Reset password">
                  <KeyRound size={16} />
                </button>
                <button
                  className="row-menu"
                  onClick={() => setPendingDelete(m)}
                  disabled={isSelf}
                  aria-label={`Delete ${m.email}`}
                  title={isSelf ? "You can't delete your own mailbox" : "Delete"}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            );
          })}
          {mailboxes.data?.mailboxes.length === 0 && <div className="empty">No mailboxes yet — create one above.</div>}
        </div>
      </Panel>

      {pendingDelete && (
        <ConfirmDeleteModal
          title="Delete mailbox?"
          message={`This deletes ${pendingDelete.email}, its aliases, filters and queued mail, and signs it out. Stored messages stay on disk until removed by an operator.`}
          confirmText={pendingDelete.email}
          onCancel={() => setPendingDelete(null)}
          onConfirm={async () => {
            await adminApi.deleteMailbox(pendingDelete.id);
            setPendingDelete(null);
            await invalidate();
          }}
        />
      )}
      {resetting && <ResetPasswordModal mailbox={resetting} onClose={() => setResetting(null)} />}
    </>
  );
}

function CreateMailboxForm({ isSuper, defaultDomain, onCreated }: { isSuper: boolean; defaultDomain: string; onCreated: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("user");
  const create = useMutation({
    mutationFn: () => adminApi.createMailbox(email.trim(), password, role),
    onSuccess: () => {
      setEmail("");
      setPassword("");
      setRole("user");
      onCreated();
    },
  });
  return (
    <>
      <form
        className="mailbox-form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <input type="email" required placeholder={`user@${defaultDomain}`} value={email} onChange={(e) => setEmail(e.target.value)} />
        <PasswordInput value={password} onChange={setPassword} generator />
        {isSuper && (
          <select className="role-select" value={role} onChange={(e) => setRole(e.target.value as Role)} aria-label="Role">
            {(Object.keys(ROLE_LABEL) as Role[]).map((r) => (
              <option key={r} value={r}>
                {ROLE_LABEL[r]}
              </option>
            ))}
          </select>
        )}
        <button type="submit" className="refresh" disabled={create.isPending}>
          <Plus size={16} /> {create.isPending ? "Creating…" : "Create mailbox"}
        </button>
      </form>
      <ErrorText error={create.error} />
    </>
  );
}

function ResetPasswordModal({ mailbox, onClose }: { mailbox: Mailbox; onClose: () => void }) {
  const [password, setPassword] = useState("");
  const reset = useMutation({
    mutationFn: () => adminApi.updateMailbox(mailbox.id, { password }),
    onSuccess: onClose,
  });
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          reset.mutate();
        }}
      >
        <h3>Reset password</h3>
        <p>
          Sets a new password for {mailbox.email} and signs it out on every device. Mail apps using the old password
          will need the new one.
        </p>
        <PasswordInput value={password} onChange={setPassword} generator autoFocus />
        <ErrorText error={reset.error} />
        <div className="modal-actions">
          <button type="button" className="modal-cancel" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="refresh" disabled={reset.isPending || password.length < 10}>
            {reset.isPending ? "Saving…" : "Set password"}
          </button>
        </div>
      </form>
    </div>
  );
}
