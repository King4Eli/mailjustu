import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { HttpError } from "../lib/errors";
import { getSession, type SessionUser } from "./sessions";
import type { Deps } from "../deps";

export const SESSION_COOKIE = "mj_session";
// Custom header every client request carries. A cross-site form or fetch
// can't set it without a CORS preflight, which this API never grants:
// that, plus SameSite=Lax cookies, is the CSRF protection.
export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "mailjustu";

export type AppEnv = {
  Variables: {
    deps: Deps;
    user: SessionUser;
  };
};

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export const csrf: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    if (c.req.header(CSRF_HEADER) !== CSRF_VALUE)
      throw new HttpError(403, "Missing or invalid request header");
    const origin = c.req.header("origin");
    if (origin) {
      const host = c.req.header("x-forwarded-host") || c.req.header("host");
      let originHost = "";
      try {
        originHost = new URL(origin).host;
      } catch {
        // unparsable origin -> mismatch below
      }
      if (originHost !== host) throw new HttpError(403, "Cross-origin request refused");
    }
  }
  await next();
};

async function loadUser(c: Context<AppEnv>): Promise<SessionUser | null> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const deps = c.get("deps");
  return getSession(deps.db, token, (await deps.settings.get()).sessionTtlMs);
}

export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  c.set("user", user);
  await next();
};

export const requireDomainAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  if (user.role === "user") throw new HttpError(403, "Admin access required");
  c.set("user", user);
  await next();
};

export const requireSuperAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const user = await loadUser(c);
  if (!user) throw new HttpError(401, "Not signed in");
  if (user.role !== "super") throw new HttpError(403, "Super admin access required");
  c.set("user", user);
  await next();
};

// null = may act on every domain (super admin); else the one domain allowed.
export function adminDomainScope(user: SessionUser): string | null {
  return user.role === "super" ? null : user.domain;
}

export function clientIp(c: Context<AppEnv>): string {
  const deps = c.get("deps");
  if (deps.config.trustProxy) {
    const fwd = c.req.header("x-forwarded-for");
    if (fwd) return fwd.split(",")[0].trim();
    const real = c.req.header("x-real-ip");
    if (real) return real;
  }
  // @hono/node-server exposes the socket via env.incoming
  const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  return incoming?.socket?.remoteAddress || "unknown";
}

export function isHttps(c: Context<AppEnv>): boolean {
  if (process.env.COOKIE_SECURE === "1") return true;
  if (process.env.COOKIE_SECURE === "0") return false;
  if (c.get("deps").config.trustProxy && c.req.header("x-forwarded-proto") === "https") return true;
  return new URL(c.req.url).protocol === "https:";
}
