import crypto from "node:crypto";

export interface Session {
  email: string;
  password: string;
  role: "super" | "domain" | "user";
  domain: string;
  expires: number;
}

export interface AdminScope {
  role: "domain" | "super";
  domain: string | null;
}

const SESSION_TTL_MS =
  (Number(process.env.SESSION_TTL_MINUTES) || 120) * 60 * 1000;

export function isSuperAdminEmail(email: string): boolean {
  const list = (process.env.SUPER_ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return list.includes(email.toLowerCase());
}

// --- Session store -------------------------------------------------------
// Redis when REDIS_URL + SESSION_SECRET are set (sessions survive restarts
// and redeploys), otherwise an in-process Map (lost on restart). Sessions
// hold the mailbox password -- IMAP needs it on every call -- so in Redis
// they're AES-256-GCM encrypted with a key from SESSION_SECRET, and keyed by
// a hash of the token so a Redis dump yields neither passwords nor tokens.

interface SessionStore {
  get(token: string): Promise<Session | null>;
  set(token: string, session: Session): Promise<void>;
  touch(token: string): Promise<void>;
  delete(token: string): Promise<void>;
}

function memoryStore(): SessionStore {
  const sessions = new Map<string, Session>();
  setInterval(() => {
    const now = Date.now();
    for (const [token, session] of sessions) {
      if (session.expires < now) sessions.delete(token);
    }
  }, 60_000).unref();
  return {
    async get(token) {
      const session = sessions.get(token);
      if (!session) return null;
      if (session.expires < Date.now()) {
        sessions.delete(token);
        return null;
      }
      return session;
    },
    async set(token, session) {
      sessions.set(token, session);
    },
    async touch(token) {
      const session = sessions.get(token);
      if (session) session.expires = Date.now() + SESSION_TTL_MS;
    },
    async delete(token) {
      sessions.delete(token);
    },
  };
}

// Mapped to a 503 by withApiErrors (see UNAVAILABLE_CODES in handler.ts).
class SessionStoreUnavailable extends Error {
  code = "SESSION_STORE_UNAVAILABLE";
}

function redisStore(url: string, secret: string): SessionStore {
  const key = crypto.createHash("sha256").update(secret).digest();
  const redisKey = (token: string) =>
    `mailjustu:session:${crypto.createHash("sha256").update(token).digest("hex")}`;

  function encrypt(session: Session): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([
      cipher.update(JSON.stringify(session), "utf8"),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64");
  }

  function decrypt(blob: string): Session | null {
    try {
      const buf = Buffer.from(blob, "base64");
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        buf.subarray(0, 12),
      );
      decipher.setAuthTag(buf.subarray(12, 28));
      const json = Buffer.concat([
        decipher.update(buf.subarray(28)),
        decipher.final(),
      ]).toString("utf8");
      return JSON.parse(json) as Session;
    } catch {
      return null; // e.g. SESSION_SECRET changed -- treat as signed out
    }
  }

  type Client = ReturnType<typeof import("redis").createClient>;
  let client: Client | null = null;
  const ready = (async () => {
    const { createClient } = await import("redis");
    client = createClient({
      url,
      // Fail fast while disconnected instead of queueing requests forever.
      disableOfflineQueue: true,
      socket: {
        connectTimeout: 3000,
        reconnectStrategy: (retries) => Math.min(retries * 200, 3000),
      },
    });
    client.on("error", (err) => console.error("session redis:", err.message));
    await client.connect();
  })();
  ready.catch(() => {});

  async function redis(): Promise<Client> {
    if (!client?.isReady) {
      // Right after boot: give the first connect a moment.
      await Promise.race([ready, new Promise((r) => setTimeout(r, 2000))]);
    }
    if (!client?.isReady)
      throw new SessionStoreUnavailable("Session store unavailable");
    return client;
  }

  const ttlSeconds = Math.ceil(SESSION_TTL_MS / 1000);
  return {
    async get(token) {
      const blob = await (await redis()).get(redisKey(token));
      return blob ? decrypt(blob) : null;
    },
    async set(token, session) {
      await (await redis()).set(redisKey(token), encrypt(session), {
        EX: ttlSeconds,
      });
    },
    async touch(token) {
      // Sliding expiry is Redis' own TTL; `expires` inside stays as written.
      await (await redis()).expire(redisKey(token), ttlSeconds);
    },
    async delete(token) {
      await (await redis()).del(redisKey(token));
    },
  };
}

function createStore(): SessionStore {
  const url = process.env.REDIS_URL;
  const secret = process.env.SESSION_SECRET || "";
  if (url && secret.length >= 32) return redisStore(url, secret);
  if (url) {
    console.warn(
      "REDIS_URL is set but SESSION_SECRET is missing or shorter than 32 chars -- " +
        "using in-memory sessions (lost on restart). Set SESSION_SECRET in env/api.env.",
    );
  }
  return memoryStore();
}

const store = createStore();

// role: 'super' (sees everything) | 'domain' (scoped) | 'user' (webmail only).
export async function createSession(
  email: string,
  password: string,
  role: Session["role"],
  domain: string,
): Promise<string> {
  const token = crypto.randomUUID();
  await store.set(token, {
    email,
    password,
    role,
    domain,
    expires: Date.now() + SESSION_TTL_MS,
  });
  return token;
}

export async function destroySession(token: string) {
  await store.delete(token);
}

function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization") || "";
  const [scheme, token] = header.split(" ");
  return scheme === "Bearer" ? token : null;
}

async function getSession(req: Request): Promise<Session | null> {
  const token = bearerToken(req);
  if (!token) return null;
  const session = await store.get(token);
  if (!session) return null;
  await store.touch(token);
  return session;
}

export class ApiAuthError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function requireSession(req: Request): Promise<Session> {
  const session = await getSession(req);
  if (!session) throw new ApiAuthError(401, "Not authenticated");
  return session;
}

// Domain admins and super admins. adminScope.domain is null for a super
// admin (no restriction); otherwise the one domain this caller may touch.
export async function requireDomainAdmin(req: Request): Promise<{
  session: Session;
  adminScope: AdminScope;
}> {
  const session = await getSession(req);
  if (!session || (session.role !== "domain" && session.role !== "super")) {
    throw new ApiAuthError(401, "Not authorized");
  }
  return {
    session,
    adminScope: {
      role: session.role,
      domain: session.role === "super" ? null : session.domain,
    },
  };
}

// Super admins only -- Services/health/stats, domain creation/deletion.
export async function requireSuperAdmin(req: Request): Promise<Session> {
  const session = await getSession(req);
  if (!session || session.role !== "super")
    throw new ApiAuthError(401, "Not authorized");
  return session;
}
