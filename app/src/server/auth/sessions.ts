import crypto from "node:crypto";
import type { Db } from "../db";
import { exec, one } from "../db";

export type Role = "super" | "domain" | "user";

export interface SessionUser {
  mailboxId: number;
  email: string;
  role: Role;
  domain: string;
  domainId: number;
  tokenHash: string;
}

const DB_ROLE_TO_ROLE: Record<string, Role> = {
  super_admin: "super",
  domain_admin: "domain",
  user: "user",
};

export function toRole(dbRole: string): Role {
  return DB_ROLE_TO_ROLE[dbRole] ?? "user";
}

export function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

// Renew the sliding expiry at most this often, not on every request.
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export async function createSession(
  db: Db,
  mailboxId: number,
  ttlMs: number,
  meta: { ip?: string; userAgent?: string },
): Promise<string> {
  const token = crypto.randomBytes(32).toString("base64url");
  await exec(
    db,
    `INSERT INTO sessions (token_hash, mailbox_id, expires_at, ip, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
    [
      hashToken(token),
      mailboxId,
      new Date(Date.now() + ttlMs),
      meta.ip?.slice(0, 64) ?? null,
      meta.userAgent?.slice(0, 255) ?? null,
    ],
  );
  return token;
}

export async function getSession(db: Db, token: string, ttlMs: number): Promise<SessionUser | null> {
  const tokenHash = hashToken(token);
  const row = await one<{
    mailbox_id: number;
    email: string;
    role: string;
    domain: string;
    domain_id: number;
    last_seen_at: Date;
  }>(
    db,
    `SELECT s.mailbox_id, s.last_seen_at, m.email, m.role, d.name AS domain, d.id AS domain_id
     FROM sessions s
     JOIN mailboxes m ON m.id = s.mailbox_id AND m.active = 1
     JOIN domains d ON d.id = m.domain_id
     WHERE s.token_hash = ? AND s.expires_at > NOW()`,
    [tokenHash],
  );
  if (!row) return null;
  if (Date.now() - new Date(row.last_seen_at).getTime() > TOUCH_INTERVAL_MS) {
    await exec(db, "UPDATE sessions SET last_seen_at = NOW(), expires_at = ? WHERE token_hash = ?", [
      new Date(Date.now() + ttlMs),
      tokenHash,
    ]);
  }
  return {
    mailboxId: row.mailbox_id,
    email: row.email,
    role: toRole(row.role),
    domain: row.domain,
    domainId: row.domain_id,
    tokenHash,
  };
}

export async function destroySession(db: Db, tokenHash: string) {
  await exec(db, "DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
}

// Signs a mailbox out everywhere, e.g. after a password reset.
export async function destroyMailboxSessions(db: Db, mailboxId: number, exceptTokenHash?: string) {
  await exec(db, "DELETE FROM sessions WHERE mailbox_id = ? AND token_hash <> ?", [
    mailboxId,
    exceptTokenHash ?? "",
  ]);
}

export async function purgeExpiredSessions(db: Db) {
  await exec(db, "DELETE FROM sessions WHERE expires_at <= NOW()");
}
