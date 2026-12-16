import { ImapFlow, type ListResponse } from "imapflow";

// IMAP access as any mailbox through Dovecot's master user: the login is
// "<mailbox>*<master user>" with the master password (see
// services/dovecot/dovecot.conf: auth_master_user_separator). So the web
// app never stores, sees or needs a mailbox password after login.
//
// Connections are pooled per mailbox: each lease is exclusive (callers
// mailboxOpen() different folders, which is per-connection state), up to
// maxPerUser at once, closed after idleMs unused.

export interface ImapOptions {
  host: string;
  port: number;
  masterUser: string;
  masterPassword: string;
  maxPerUser: number;
  idleMs: number;
}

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

export interface MailAccess {
  withImap<T>(email: string, fn: (client: ImapFlow) => Promise<T>): Promise<T>;
  closeAll(email: string): void;
}

export class ImapPool implements MailAccess {
  private pools = new Map<string, Pool>();
  private specialUse = new Map<string, string>();

  constructor(private opts: ImapOptions) {}

  private newClient(email: string) {
    const client = new ImapFlow({
      host: this.opts.host,
      port: this.opts.port,
      secure: true,
      // Container-to-container on the private compose network, against
      // Dovecot's (possibly self-signed) certificate.
      tls: { rejectUnauthorized: false },
      auth: { user: `${email}*${this.opts.masterUser}`, pass: this.opts.masterPassword },
      logger: false,
      disableAutoIdle: true,
    });
    // A dropped socket must not become an uncaught exception.
    client.on("error", () => {});
    return client;
  }

  private pool(key: string): Pool {
    let pool = this.pools.get(key);
    if (!pool) {
      pool = { conns: [], connecting: 0, waiters: [] };
      this.pools.set(key, pool);
    }
    return pool;
  }

  private wake(pool: Pool) {
    pool.waiters.shift()?.();
  }

  private drop(key: string, pool: Pool, conn: Pooled) {
    clearTimeout(conn.idleTimer);
    pool.conns = pool.conns.filter((c) => c !== conn);
    conn.client.logout().catch(() => conn.client.close());
    if (!pool.conns.length && !pool.connecting && !pool.waiters.length) this.pools.delete(key);
    this.wake(pool);
  }

  private park(key: string, pool: Pool, conn: Pooled) {
    conn.busy = false;
    if (pool.waiters.length) return this.wake(pool);
    conn.idleTimer = setTimeout(() => this.drop(key, pool, conn), this.opts.idleMs);
    conn.idleTimer.unref();
  }

  private async acquire(key: string, email: string): Promise<Pooled> {
    const pool = this.pool(key);
    for (;;) {
      for (const conn of [...pool.conns]) {
        if (conn.busy) continue;
        if (!conn.client.usable) {
          this.drop(key, pool, conn);
          continue;
        }
        clearTimeout(conn.idleTimer);
        conn.busy = true;
        return conn;
      }
      if (pool.conns.length + pool.connecting < this.opts.maxPerUser) {
        pool.connecting++;
        const client = this.newClient(email);
        try {
          await client.connect();
        } catch (err) {
          this.wake(pool);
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

  async withImap<T>(email: string, fn: (client: ImapFlow) => Promise<T>): Promise<T> {
    const key = email.toLowerCase();
    const conn = await this.acquire(key, key);
    const pool = this.pool(key);
    try {
      return await fn(conn.client);
    } finally {
      if (conn.client.usable) this.park(key, pool, conn);
      else this.drop(key, pool, conn);
    }
  }

  closeAll(email: string) {
    const key = email.toLowerCase();
    const pool = this.pools.get(key);
    if (!pool) return;
    for (const conn of [...pool.conns]) if (!conn.busy) this.drop(key, pool, conn);
  }

  // Resolves "Archive"/"Trash"/... to the account's real mailbox name via
  // SPECIAL-USE, creating it if missing. Cached per account.
  async resolveFolder(client: ImapFlow, email: string, use: string): Promise<string> {
    return resolveSpecialFolder(client, email, use, this.specialUse);
  }
}

export async function resolveSpecialFolder(
  client: ImapFlow,
  email: string,
  use: string,
  cache = new Map<string, string>(),
): Promise<string> {
  if (use.toUpperCase() === "INBOX") return "INBOX";
  const cacheKey = `${email}:${use}`;
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  const list = await client.list();
  const match = list.find((box: ListResponse) => box.specialUse === `\\${use}`);
  const path = match ? match.path : use;
  if (!match && !list.some((box) => box.path === path)) {
    await client.mailboxCreate(path).catch(() => {});
  }
  cache.set(cacheKey, path);
  return path;
}
