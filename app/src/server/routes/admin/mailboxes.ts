import { Hono } from "hono";
import { z } from "zod";
import { adminDomainScope, requireDomainAdmin, type AppEnv } from "../../auth/middleware";
import { all, exec, one, transaction, isDuplicateKey } from "../../db";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { hashPassword, passwordProblem } from "../../lib/passwords";
import { normalizeEmail, optionalPositiveInt } from "../../lib/validators";
import { destroyMailboxSessions, toRole, type SessionUser } from "../../auth/sessions";
import { intParam, parseBody } from "../util";
import type { Deps } from "../../deps";

const ROLE_TO_DB = { user: "user", domain: "domain_admin", super: "super_admin" } as const;
type ApiRole = keyof typeof ROLE_TO_DB;

// Loads a mailbox the caller is allowed to manage, or throws.
async function loadManaged(deps: Deps, user: SessionUser, id: number) {
  const row = await one<{ id: number; email: string; domain: string; role: string }>(
    deps.db,
    `SELECT m.id, m.email, m.role, d.name AS domain
     FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?`,
    [id],
  );
  if (!row) throw notFound("Mailbox not found");
  const scope = adminDomainScope(user);
  if (scope && row.domain !== scope) throw forbidden("That mailbox is not on your domain");
  // Domain admins can't touch super admins, even on their own domain.
  if (user.role !== "super" && row.role === "super_admin") throw forbidden();
  return row;
}

export const mailboxRoutes = new Hono<AppEnv>()
  .use(requireDomainAdmin)

  .get("/", async (c) => {
    const deps = c.get("deps");
    const { defaultQuotaMb } = await deps.settings.get();
    const scope = adminDomainScope(c.get("user"));
    const rows = await all<{
      id: number;
      email: string;
      domain: string;
      role: string;
      active: number;
      created_at: Date;
      quota_mb: number | null;
    }>(
      deps.db,
      `SELECT m.id, m.email, d.name AS domain, m.role, m.active, m.created_at,
              COALESCE(m.quota_mb, d.quota_mb, ?) AS quota_mb
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id
       ${scope ? "WHERE d.name = ?" : ""} ORDER BY m.email`,
      scope ? [defaultQuotaMb, scope] : [defaultQuotaMb],
    );
    const mailboxes = await Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        email: r.email,
        domain: r.domain,
        role: toRole(r.role),
        active: Boolean(r.active),
        created_at: r.created_at,
        quota_mb: r.quota_mb,
        storageUsedBytes: await deps.usage.usageBytes(r.email),
      })),
    );
    return c.json({ mailboxes });
  })

  .post("/", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const body = await parseBody(
      c,
      z.object({
        email: z.string(),
        password: z.string(),
        role: z.enum(["user", "domain", "super"]).default("user"),
      }),
    );
    const parsed = normalizeEmail(body.email);
    if (!parsed) throw badRequest("Email must look like user@domain");
    const problem = passwordProblem(body.password);
    if (problem) throw badRequest(problem);
    const scope = adminDomainScope(user);
    if (scope && parsed.domain !== scope)
      throw forbidden(`As a domain admin you can only create mailboxes on ${scope}`);
    if (body.role !== "user" && user.role !== "super") throw forbidden("Only a super admin can create admins");

    const hash = await hashPassword(body.password);
    try {
      const id = await transaction(deps.db, async (conn) => {
        const domain = await one<{ id: number; max_mailboxes: number | null }>(
          conn,
          "SELECT id, max_mailboxes FROM domains WHERE name = ? FOR UPDATE",
          [parsed.domain],
        );
        if (!domain) throw badRequest(`${parsed.domain} isn't a hosted domain. Add it under Domains first.`);
        if (await one(conn, "SELECT 1 FROM aliases WHERE source = ?", [parsed.email]))
          throw conflict("That address is already an alias, not available as a mailbox");
        const max = domain.max_mailboxes ?? (await deps.settings.get()).maxMailboxesPerDomain;
        if (max) {
          const n = await one<{ n: number }>(conn, "SELECT COUNT(*) AS n FROM mailboxes WHERE domain_id = ?", [
            domain.id,
          ]);
          if (Number(n?.n) >= max) throw conflict(`${parsed.domain} is at its mailbox limit (${max})`);
        }
        const res = await exec(
          conn,
          "INSERT INTO mailboxes (domain_id, email, password_hash, role) VALUES (?, ?, ?, ?)",
          [domain.id, parsed.email, hash, ROLE_TO_DB[body.role as ApiRole]],
        );
        return res.insertId;
      });
      return c.json({ id, email: parsed.email, domain: parsed.domain, role: body.role }, 201);
    } catch (err) {
      if (isDuplicateKey(err)) throw conflict("That mailbox already exists");
      throw err;
    }
  })

  .patch("/:id", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const target = await loadManaged(deps, user, intParam(c, "id"));
    const body = await parseBody(
      c,
      z.object({
        password: z.string().optional(),
        role: z.enum(["user", "domain", "super"]).optional(),
        active: z.boolean().optional(),
        quotaMb: z.unknown().optional(),
      }),
    );
    const isSelf = target.email === user.email;

    if (body.role !== undefined) {
      if (user.role !== "super") throw forbidden("Only a super admin can change roles");
      if (isSelf && body.role !== "super") throw badRequest("You can't remove your own super admin role");
      await exec(deps.db, "UPDATE mailboxes SET role = ? WHERE id = ?", [ROLE_TO_DB[body.role], target.id]);
    }
    if (body.active !== undefined) {
      if (isSelf && !body.active) throw badRequest("You can't disable your own mailbox");
      await exec(deps.db, "UPDATE mailboxes SET active = ? WHERE id = ?", [body.active, target.id]);
      if (!body.active) await destroyMailboxSessions(deps.db, target.id);
    }
    if (body.quotaMb !== undefined) {
      if (user.role !== "super") throw forbidden("Only a super admin can change quotas");
      let quota: number | null;
      try {
        quota = optionalPositiveInt(body.quotaMb);
      } catch {
        throw badRequest("quotaMb must be a whole number");
      }
      await exec(deps.db, "UPDATE mailboxes SET quota_mb = ? WHERE id = ?", [quota, target.id]);
    }
    if (body.password !== undefined) {
      const problem = passwordProblem(body.password);
      if (problem) throw badRequest(problem);
      await exec(deps.db, "UPDATE mailboxes SET password_hash = ? WHERE id = ?", [
        await hashPassword(body.password),
        target.id,
      ]);
      // A reset signs the mailbox out everywhere (except the admin's own session).
      await destroyMailboxSessions(deps.db, target.id, isSelf ? user.tokenHash : undefined);
    }
    return c.json({ ok: true });
  })

  .delete("/:id", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const target = await loadManaged(deps, user, intParam(c, "id"));
    if (target.email === user.email)
      throw forbidden("You can't delete your own mailbox -- sign in as another admin to do that");
    // Sessions, aliases, filters, settings and queued sends cascade.
    await exec(deps.db, "DELETE FROM mailboxes WHERE id = ?", [target.id]);
    deps.mail.closeAll(target.email);
    return c.json({ ok: true });
  });
