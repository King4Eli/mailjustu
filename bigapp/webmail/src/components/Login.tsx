import { useState } from "react";
import { Mail, Eye, EyeOff } from "lucide-react";
import { login } from "../api";

interface LoginProps {
  onLogin: (email: string, role: "super" | "domain" | "user") => void;
}

export function Login({ onLogin }: LoginProps) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // No self-service reset: login here is the real IMAP/mailbox password,
  // not a separate app account, and there's no recovery-email concept in
  // this schema -- only an admin can set a new one (admin dashboard's
  // Mailboxes tab).
  const [showForgot, setShowForgot] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return; // Enter pressed again while a request is in flight
    setError("");
    setLoading(true);
    try {
      const data = await login(email.trim(), password);
      onLogin(data.email, data.role);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign in failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      className="flex h-screen w-full items-center justify-center"
      style={{ background: "var(--bg)" }}
    >
      <form
        onSubmit={handleSubmit}
        aria-busy={loading}
        className="w-full max-w-sm rounded-2xl border p-8 shadow-sm"
        style={{
          borderColor: "var(--border)",
          background: "var(--bg-elevated)",
        }}
      >
        <div className="mb-6 flex items-center gap-2">
          <div
            className="flex h-9 w-9 items-center justify-center rounded-lg text-white"
            style={{ background: "var(--accent)" }}
          >
            <Mail size={20} />
          </div>
          <span
            className="text-lg font-semibold"
            style={{ color: "var(--text)" }}
          >
            Mailbox
          </span>
        </div>

        {/* A disabled fieldset disables every input and button inside it. */}
        <fieldset disabled={loading} className="m-0 min-w-0 border-0 p-0">
        <label
          className="mb-1 block text-xs font-medium"
          style={{ color: "var(--text-muted)" }}
        >
          Email
        </label>
        <input
          type="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@mail.example.com"
          className="mb-4 w-full rounded-lg border px-3 py-2 text-sm outline-none disabled:opacity-60"
          style={{
            borderColor: "var(--border)",
            color: "var(--text)",
            background: "transparent",
          }}
        />

        <label
          className="mb-1 block text-xs font-medium"
          style={{ color: "var(--text-muted)" }}
        >
          Password
        </label>
        <div className="relative mb-5">
          <input
            type={showPassword ? "text" : "password"}
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            className="w-full rounded-lg border px-3 py-2 pr-9 text-sm outline-none disabled:opacity-60"
            style={{
              borderColor: "var(--border)",
              color: "var(--text)",
              background: "transparent",
            }}
          />
          <button
            type="button"
            onClick={() => setShowPassword((v) => !v)}
            tabIndex={-1}
            aria-label={showPassword ? "Hide password" : "Show password"}
            className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1"
            style={{ color: "var(--text-faint)" }}
          >
            {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
          </button>
        </div>

        {error && (
          <p
            role="alert"
            className="mb-4 text-sm"
            style={{ color: "var(--danger)" }}
          >
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full rounded-lg py-2.5 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:opacity-60"
          style={{ background: "var(--accent)" }}
        >
          {loading ? "Signing in…" : "Sign in"}
        </button>

        <button
          type="button"
          onClick={() => setShowForgot((v) => !v)}
          className="mt-3 w-full text-center text-xs disabled:opacity-60"
          style={{ color: "var(--text-faint)" }}
        >
          Forgot password?
        </button>
        {showForgot && (
          <p
            className="mt-2 text-center text-xs"
            style={{ color: "var(--text-muted)" }}
          >
            Ask your admin to reset it in the dashboard.
          </p>
        )}
        </fieldset>
      </form>
    </div>
  );
}
