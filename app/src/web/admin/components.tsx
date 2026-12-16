import { useState, type ComponentType, type ReactNode } from "react";
import { AlertTriangle, Copy, Eye, EyeOff, Shuffle } from "lucide-react";
import type { DnsRecord } from "./api";

type IconType = ComponentType<{ size?: number }>;

export function formatBytes(bytes: number | null): string | null {
  if (bytes == null) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong";
}

export function StorageUsage({ usedBytes, quotaMb }: { usedBytes: number | null; quotaMb: number | null }) {
  if (usedBytes == null) return <span style={{ color: "#9aa1b2" }}>—</span>;
  if (!quotaMb) return <span>{formatBytes(usedBytes)}</span>;
  const pct = Math.min(100, (usedBytes / (quotaMb * 1024 * 1024)) * 100);
  return (
    <div className="storage-usage">
      <span>
        {formatBytes(usedBytes)} of {quotaMb} MB
      </span>
      <div className="storage-bar">
        <div
          className="storage-bar-fill"
          style={{ width: `${pct}%`, background: pct > 90 ? "#d3352f" : "#5b4cd9" }}
        />
      </div>
    </div>
  );
}

export function StatCard(props: { icon: IconType; label: string; value: ReactNode; tone: string; note: string }) {
  const { icon: Icon, label, value, tone, note } = props;
  return (
    <article className="stat-card">
      <div className={`stat-icon ${tone}`}>
        <Icon size={20} />
      </div>
      <div className="stat-label">{label}</div>
      <div className="stat-row">
        <strong>{value}</strong>
      </div>
      <div className="stat-note">{note}</div>
    </article>
  );
}

export function Panel({ title, subtitle, children, actions }: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="panel services-panel">
      <div className="panel-head">
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function ErrorText({ error }: { error: unknown }) {
  if (!error) return null;
  return <p className="token-error">{errorText(error)}</p>;
}

// Destructive actions need the exact name typed back.
export function ConfirmDeleteModal(props: {
  title: string;
  message: string;
  confirmText: string;
  onConfirm: () => Promise<unknown>;
  onCancel: () => void;
}) {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const matches = input.trim() === props.confirmText;

  async function confirm() {
    if (!matches || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.onConfirm();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={props.onCancel}>
      <div className="modal-card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="modal-icon danger">
          <AlertTriangle size={20} />
        </div>
        <h3>{props.title}</h3>
        <p>{props.message}</p>
        <label className="token-label">
          Type <strong>{props.confirmText}</strong> to confirm
        </label>
        <input
          className="token-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder={props.confirmText}
          autoFocus
          onKeyDown={(e) => e.key === "Enter" && confirm()}
        />
        <ErrorText error={error} />
        <div className="modal-actions">
          <button className="modal-cancel" onClick={props.onCancel} disabled={busy}>
            Cancel
          </button>
          <button className="modal-danger-confirm" onClick={confirm} disabled={!matches || busy}>
            {busy ? "Deleting…" : "Delete permanently"}
          </button>
        </div>
      </div>
    </div>
  );
}

const PASSWORD_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%^&*";

export function generatePassword(length = 16): string {
  // Rejection sampling: no modulo bias.
  const out: string[] = [];
  const limit = 256 - (256 % PASSWORD_CHARS.length);
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length * 2))) {
      if (b < limit && out.length < length) out.push(PASSWORD_CHARS[b % PASSWORD_CHARS.length]);
    }
  }
  return out.join("");
}

export function PasswordInput(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  generator?: boolean;
  autoFocus?: boolean;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="password-field">
      <input
        type={show ? "text" : "password"}
        required
        minLength={10}
        placeholder={props.placeholder ?? "Password (10+ characters)"}
        value={props.value}
        autoFocus={props.autoFocus}
        autoComplete="new-password"
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button
        type="button"
        className="row-menu"
        onClick={() => setShow((v) => !v)}
        aria-label={show ? "Hide password" : "Show password"}
        title={show ? "Hide password" : "Show password"}
      >
        {show ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
      {props.generator && (
        <button
          type="button"
          className="row-menu"
          onClick={() => {
            props.onChange(generatePassword());
            setShow(true);
          }}
          aria-label="Generate random password"
          title="Generate random password"
        >
          <Shuffle size={16} />
        </button>
      )}
    </div>
  );
}

export function DnsRecords({ records }: { records: DnsRecord[] }) {
  const line = (r: DnsRecord) => `${r.type}\t${r.name}\t${r.value}`;
  return (
    <div className="dns-records">
      <div className="dns-records-head">
        <span>DNS records to add at your registrar</span>
        <button className="text-button" onClick={() => navigator.clipboard?.writeText(records.map(line).join("\n"))}>
          <Copy size={13} /> Copy all
        </button>
      </div>
      {records.map((r) => (
        <div className="dns-record" key={r.type + r.name}>
          <div className="dns-record-main">
            <span className="dns-type">{r.type}</span>
            <code>{r.name}</code>
            <code className="dns-value">{r.value}</code>
            <button
              className="row-menu"
              onClick={() => navigator.clipboard?.writeText(line(r))}
              aria-label={`Copy ${r.type} record`}
            >
              <Copy size={14} />
            </button>
          </div>
          <p className="dns-purpose">{r.purpose}</p>
        </div>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, disabled, label }: {
  checked: boolean;
  onChange: (v: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`toggle ${checked ? "on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}
