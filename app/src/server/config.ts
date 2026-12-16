import fs from "node:fs";
import path from "node:path";

// Secrets are files written by the `init` service into the shared secrets
// volume (see compose.yaml), never env vars: they don't leak into
// `docker inspect`, child processes or crash dumps. An env var of the same
// name (upper-cased) wins, for local dev and tests.
export function readSecret(name: string, fallback?: string): string {
  const fromEnv = process.env[name.toUpperCase()];
  if (fromEnv) return fromEnv;
  const dir = process.env.SECRETS_DIR || "/secrets";
  try {
    return fs.readFileSync(path.join(dir, name), "utf8").trim();
  } catch {
    if (fallback !== undefined) return fallback;
    throw new Error(
      `Missing secret "${name}" (expected ${path.join(dir, name)} or $${name.toUpperCase()})`,
    );
  }
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}


function str(name: string, fallback: string): string {
  return process.env[name] || fallback;
}

export function loadConfig() {
  const mailHostname = str("MAIL_HOSTNAME", "mail.mailjustu.test");
  const mailDomain = str("MAIL_DOMAIN", mailHostname.replace(/^mail\./, ""));
  return {
    version: str("APP_VERSION", "dev"),
    port: num("PORT", 8080),
    mailHostname,
    mailDomain,
    adminEmail: str("ADMIN_EMAIL", `postmaster@${mailDomain}`).toLowerCase(),
    trustProxy: process.env.TRUST_PROXY === "1",
    webDir: str("WEB_DIR", path.resolve("dist/web")),
    dataDir: str("DATA_DIR", "/data"),
    dkimDir: str("DKIM_DIR", "/dkim"),

    db: {
      host: str("DB_HOST", "db"),
      port: num("DB_PORT", 3306),
      user: str("DB_USER", "mailjustu"),
      database: str("DB_NAME", "mailjustu"),
      password: () => readSecret("db_password"),
    },
    imap: {
      host: str("IMAP_HOST", "dovecot"),
      port: num("IMAP_PORT", 993),
      masterUser: str("DOVECOT_MASTER_USER", "mailjustu"),
      masterPassword: () => readSecret("master_password"),
      poolMaxPerUser: num("IMAP_POOL_MAX_PER_USER", 3),
      poolIdleMs: num("IMAP_POOL_IDLE_SECONDS", 60) * 1000,
    },
    sieve: {
      host: str("SIEVE_HOST", "dovecot"),
      port: num("SIEVE_PORT", 4190),
    },
    smtp: {
      host: str("SMTP_HOST", "postfix"),
      port: num("SMTP_PORT", 10587),
      user: str("SMTP_RELAY_USER", "relay"),
      password: () => readSecret("relay_password"),
    },
    doveadm: {
      url: str("DOVEADM_URL", "http://dovecot:8080/doveadm/v1"),
      password: () => readSecret("doveadm_password", ""),
    },
    rspamd: {
      url: str("RSPAMD_URL", "http://rspamd:11334"),
      password: () => readSecret("rspamd_password", ""),
    },

    // Limits, session length and login throttling are DB settings now
    // (lib/settings.ts, admin > Settings), not env vars.
    worker: {
      pollMs: num("WORKER_POLL_SECONDS", 2) * 1000,
      maxAttempts: num("SCHEDULED_SEND_MAX_ATTEMPTS", 5),
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
