import { createHash } from "node:crypto";
import { ImapFlow, type ListResponse } from "imapflow";

// Connection pool: reusing an authenticated connection skips the TCP + TLS
// handshake + LOGIN that every API call used to pay. Each lease is exclusive
// (callers mailboxOpen() different folders, which is per-connection state);
// up to MAX_PER_USER connections per account cover the webmail's parallel
// requests, and idle ones close after IDLE_MS.
const MAX_PER_USER = Number(process.env.IMAP_POOL_MAX_PER_USER) || 3;
const IDLE_MS = (Number(process.env.IMAP_POOL_IDLE_SECONDS) || 60) * 1000;

interface Pooled {
  client: ImapFlow;
  busy: boolean;
  idleTimer?: NodeJS.Timeout;
}

interface Pool {
  conns: Pooled[];
  connecting: number;
  waiters: (() => void)[];
}

const pools = new Map<string, Pool>();

// Keyed by password hash too, so a changed password never reuses a
// connection authenticated with the old one.
function poolKey(email: string, password: string) {
  const hash = createHash("sha256").update(password).digest("hex");
  return `${email.toLowerCase()}:${hash}`;
}

function getPool(key: string): Pool {
  let pool = pools.get(key);
  if (!pool) {
    pool = { conns: [], connecting: 0, waiters: [] };
    pools.set(key, pool);
  }
  return pool;
}

function newClient(email: string, password: string) {
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || "mail_justu_dovecot",
    port: Number(process.env.IMAP_PORT) || 993,
    secure: true,
    tls: { rejectUnauthorized: false },
    auth: { user: email, pass: password },
    logger: false,
    // We close idle connections ourselves; no background IDLE needed.
    disableAutoIdle: true,
  });
  // A long-lived client must have an error listener, or a dropped socket
  // becomes an uncaught exception. Unusable clients are dropped on release.
  client.on("error", () => {});
  return client;
}

function wakeOne(pool: Pool) {
  pool.waiters.shift()?.();
}

function drop(key: string, pool: Pool, conn: Pooled) {
  clearTimeout(conn.idleTimer);
  pool.conns = pool.conns.filter((c) => c !== conn);
  conn.client.logout().catch(() => conn.client.close());
  if (pool.conns.length === 0 && pool.connecting === 0 && !pool.waiters.length)
    pools.delete(key);
  wakeOne(pool);
}

function park(key: string, pool: Pool, conn: Pooled) {
  conn.busy = false;
  if (pool.waiters.length > 0) return wakeOne(pool);
  conn.idleTimer = setTimeout(() => drop(key, pool, conn), IDLE_MS);
  conn.idleTimer.unref();
}

async function acquire(
  key: string,
  email: string,
  password: string,
): Promise<Pooled> {
  const pool = getPool(key);
  for (;;) {
    for (const conn of [...pool.conns]) {
      if (conn.busy) continue;
      if (!conn.client.usable) {
        drop(key, pool, conn);
        continue;
      }
      clearTimeout(conn.idleTimer);
      conn.busy = true;
      return conn;
    }
    if (pool.conns.length + pool.connecting < MAX_PER_USER) {
      pool.connecting++;
      const client = newClient(email, password);
      try {
        await client.connect();
      } catch (err) {
        wakeOne(pool);
        throw err;
      } finally {
        pool.connecting--;
      }
      const conn: Pooled = { client, busy: true };
      pool.conns.push(conn);
      return conn;
    }
    await new Promise<void>((resolve) => pool.waiters.push(resolve));
  }
}

export async function withImap<T>(
  email: string,
  password: string,
  fn: (client: ImapFlow) => Promise<T>,
): Promise<T> {
  const key = poolKey(email, password);
  const conn = await acquire(key, email, password);
  const pool = getPool(key);
  try {
    return await fn(conn.client);
  } finally {
    if (conn.client.usable) park(key, pool, conn);
    else drop(key, pool, conn);
  }
}

// Login: always a fresh LOGIN (never trusts a pooled connection), then the
// connection is kept so the webmail's first requests skip the handshake.
export async function verifyImapLogin(email: string, password: string) {
  const client = newClient(email, password);
  await client.connect();
  const key = poolKey(email, password);
  const pool = getPool(key);
  if (pool.conns.length + pool.connecting >= MAX_PER_USER) {
    await client.logout().catch(() => client.close());
    return;
  }
  const conn: Pooled = { client, busy: true };
  pool.conns.push(conn);
  park(key, pool, conn);
}

// Logout: close this account's idle connections now rather than at IDLE_MS.
export function closeImapConnections(email: string) {
  const prefix = `${email.toLowerCase()}:`;
  for (const [key, pool] of pools) {
    if (!key.startsWith(prefix)) continue;
    for (const conn of [...pool.conns]) if (!conn.busy) drop(key, pool, conn);
  }
}

const SPECIAL_USE_CACHE = new Map<string, string>();

// Resolves e.g. "Archive"/"Trash" to whatever the account's mailbox is
// actually named, via IMAP SPECIAL-USE, with a plain-name fallback.
export async function resolveFolder(
  client: ImapFlow,
  email: string,
  specialUse: string,
): Promise<string> {
  const cacheKey = `${email}:${specialUse}`;
  if (SPECIAL_USE_CACHE.has(cacheKey)) return SPECIAL_USE_CACHE.get(cacheKey)!;
  const list = await client.list();
  const match = list.find(
    (box: ListResponse) => box.specialUse === `\\${specialUse}`,
  );
  const path = match ? match.path : specialUse;
  if (!match) {
    await client.mailboxCreate(path).catch(() => {});
  }
  SPECIAL_USE_CACHE.set(cacheKey, path);
  return path;
}
