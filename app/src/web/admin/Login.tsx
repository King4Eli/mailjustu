import { useState } from "react";
import { Mail } from "lucide-react";
import { login, logout, type Me } from "../shared/http";
import { ErrorText } from "./components";

export function AdminLogin({ onSignedIn, notAdmin }: { onSignedIn: (me: Me) => void; notAdmin?: string }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (loading) return;
    setError(null);
    setLoading(true);
    try {
      const me = await login(email.trim(), password);
      if (me.role === "user") {
        await logout();
        throw new Error("This mailbox doesn't have admin access.");
      }
      onSignedIn(me);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="token-gate">
      <form onSubmit={submit} className="token-gate-card" aria-busy={loading}>
        <div className="brand" style={{ padding: 0, marginBottom: 20 }}>
          <div className="brand-mark">
            <Mail size={20} />
          </div>
          <span>Postmaster</span>
        </div>
        {notAdmin && (
          <p className="token-hint" style={{ marginTop: 0 }}>
            You're signed in to webmail as {notAdmin}, which isn't an admin. Sign in with an admin mailbox.
          </p>
        )}
        <label className="token-label" htmlFor="admin-email">Email</label>
        <input
          id="admin-email"
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="postmaster@example.com"
          className="token-input"
          autoComplete="username"
          autoFocus
          required
        />
        <label className="token-label" htmlFor="admin-password">Password</label>
        <input
          id="admin-password"
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="token-input"
          autoComplete="current-password"
          required
        />
        <ErrorText error={error} />
        <button type="submit" className="refresh" style={{ width: "100%", justifyContent: "center" }} disabled={loading}>
          {loading ? "Signing in…" : "Sign in"}
        </button>
        <p className="token-hint">Super admins and domain admins can sign in here.</p>
      </form>
    </div>
  );
}
