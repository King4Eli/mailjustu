import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { exec, one } from "../db";
import { HttpError, badRequest } from "../lib/errors";
import { hashPassword, passwordProblem, verifyPassword } from "../lib/passwords";
import {
  createSession,
  destroyMailboxSessions,
  destroySession,
  hashToken,
  toRole,
} from "../auth/sessions";
import { SESSION_COOKIE, clientIp, isHttps, requireUser, type AppEnv } from "../auth/middleware";
import { parseBody } from "./util";

// Compared against when the mailbox doesn't exist, so a wrong email takes
// as long as a wrong password and doesn't reveal which mailboxes exist.
const DUMMY_HASH = "{BLF-CRYPT}$2b$12$ujABRGBwu63oWgsZqcfs4eaguIc0KbdzKHoKPgOmxaOsBBVsIAk1m";

const loginSchema = z.object({
  email: z.string().trim().min(1, "Please enter your email address"),
  password: z.string().min(1, "Please enter your password"),
});

export const authRoutes = new Hono<AppEnv>()
  .post("/login", async (c) => {
    const deps = c.get("deps");
    const { email, password } = await parseBody(c, loginSchema);
    const normalized = email.toLowerCase();
    const settings = await deps.settings.get();
    const { loginPerEmail: perEmail, loginPerIp: perIp, loginWindowMs: windowMs } = settings;
    const emailKey = `email:${normalized}`;
    const ipKey = `ip:${clientIp(c)}`;

    const wait = Math.max(
      deps.loginLimiter.retryAfterSeconds(emailKey, perEmail),
      deps.loginLimiter.retryAfterSeconds(ipKey, perIp),
    );
    if (wait > 0)
      throw new HttpError(
        429,
        `Too many login attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`,
      );

    const row = await one<{
      id: number;
      password_hash: string;
      role: string;
      domain: string;
    }>(
      deps.db,
      `SELECT m.id, m.password_hash, m.role, d.name AS domain
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id
       WHERE m.email = ? AND m.active = 1`,
      [normalized],
    );
    const ok = await verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok) {
      deps.loginLimiter.fail(emailKey, windowMs);
      deps.loginLimiter.fail(ipKey, windowMs);
      throw new HttpError(401, "Incorrect email or password");
    }
    deps.loginLimiter.clear(emailKey);
    deps.loginLimiter.clear(ipKey);

    const token = await createSession(deps.db, row.id, settings.sessionTtlMs, {
      ip: clientIp(c),
      userAgent: c.req.header("user-agent"),
    });
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      secure: isHttps(c),
      sameSite: "Lax",
      path: "/",
      maxAge: Math.floor(settings.sessionTtlMs / 1000),
    });
    return c.json({ email: normalized, role: toRole(row.role), domain: row.domain });
  })

  .post("/logout", async (c) => {
    const deps = c.get("deps");
    const token = getCookie(c, SESSION_COOKIE);
    if (token) {
      const tokenHash = hashToken(token);
      const row = await one<{ email: string }>(
        deps.db,
        "SELECT m.email FROM sessions s JOIN mailboxes m ON m.id = s.mailbox_id WHERE s.token_hash = ?",
        [tokenHash],
      );
      await destroySession(deps.db, tokenHash);
      if (row) deps.mail.closeAll(row.email);
    }
    deleteCookie(c, SESSION_COOKIE, { path: "/" });
    return c.json({ ok: true });
  })

  .get("/me", requireUser, (c) => {
    const { email, role, domain } = c.get("user");
    return c.json({ email, role, domain });
  })

  // Self-service password change. Signs out every other session.
  .post("/password", requireUser, async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const { currentPassword, newPassword } = await parseBody(
      c,
      z.object({ currentPassword: z.string(), newPassword: z.string() }),
    );
    const row = await one<{ password_hash: string }>(
      deps.db,
      "SELECT password_hash FROM mailboxes WHERE id = ?",
      [user.mailboxId],
    );
    if (!row || !(await verifyPassword(currentPassword, row.password_hash)))
      throw badRequest("Current password is incorrect");
    const problem = passwordProblem(newPassword);
    if (problem) throw badRequest(problem);
    await exec(deps.db, "UPDATE mailboxes SET password_hash = ? WHERE id = ?", [
      await hashPassword(newPassword),
      user.mailboxId,
    ]);
    await destroyMailboxSessions(deps.db, user.mailboxId, user.tokenHash);
    return c.json({ ok: true });
  });
