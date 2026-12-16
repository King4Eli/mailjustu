import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../../auth/middleware";
import { all, exec, one, transaction, isDuplicateKey } from "../../db";
import { badRequest, conflict, forbidden, HttpError, notFound } from "../../lib/errors";
import { normalizeEmail, DOMAIN_RE } from "../../lib/validators";
import { generateSieveScript, SIEVE_SCRIPT_NAME, type FilterRule } from "../../mail/sieve";
import { intParam, parseBody } from "../util";
import type { Deps } from "../../deps";
import type { SessionUser } from "../../auth/sessions";

// --- Aliases ---------------------------------------------------------------

export const aliasRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const { db } = c.get("deps");
    const user = c.get("user");
    const aliases = await all(db, "SELECT id, source FROM aliases WHERE mailbox_id = ? ORDER BY id DESC", [
      user.mailboxId,
    ]);
    return c.json({ aliases });
  })
  .post("/", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const { alias } = await parseBody(c, z.object({ alias: z.string() }));
    const parsed = normalizeEmail(alias);
    if (!parsed) throw badRequest("Alias must look like user@domain");
    if (parsed.email === user.email) throw badRequest("That is already your primary address");
    if (parsed.domain !== user.domain) throw forbidden(`Aliases must be on your own domain (${user.domain})`);

    try {
      const id = await transaction(deps.db, async (conn) => {
        if (await one(conn, "SELECT 1 FROM mailboxes WHERE email = ?", [parsed.email]))
          throw conflict("That address is already a mailbox, not available as an alias");
        const domain = await one<{ max_aliases_per_mailbox: number | null }>(
          conn,
          "SELECT max_aliases_per_mailbox FROM domains WHERE id = ? FOR UPDATE",
          [user.domainId],
        );
        const max = domain?.max_aliases_per_mailbox ?? (await deps.settings.get()).maxAliasesPerMailbox;
        if (max) {
          const row = await one<{ n: number }>(conn, "SELECT COUNT(*) AS n FROM aliases WHERE mailbox_id = ?", [
            user.mailboxId,
          ]);
          if (Number(row?.n) >= max) throw conflict(`You're at your alias limit (${max})`);
        }
        const res = await exec(
          conn,
          "INSERT INTO aliases (domain_id, mailbox_id, source, destination) VALUES (?, ?, ?, ?)",
          [user.domainId, user.mailboxId, parsed.email, user.email],
        );
        return res.insertId;
      });
      return c.json({ id, source: parsed.email }, 201);
    } catch (err) {
      if (isDuplicateKey(err)) throw conflict("That alias already exists");
      throw err;
    }
  })
  .delete("/:id", async (c) => {
    const { db } = c.get("deps");
    const user = c.get("user");
    await exec(db, "DELETE FROM aliases WHERE id = ? AND mailbox_id = ?", [intParam(c, "id"), user.mailboxId]);
    return c.json({ ok: true });
  });

// --- Filters (Sieve) -------------------------------------------------------

const filterInput = z
  .object({
    name: z.string().trim().min(1, "name is required").max(255),
    field: z.enum(["from", "to", "subject"], { message: "field must be from/to/subject" }),
    matchType: z.enum(["contains", "equals", "domain"], { message: "matchType must be contains/equals/domain" }),
    value: z.string().trim().min(1, "value is required").max(255),
    action: z.enum(["move", "delete", "mark_read", "star", "allow"], {
      message: "action must be move/delete/mark_read/star/allow",
    }),
    actionFolder: z.string().trim().max(255).optional().nullable(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.matchType === "domain" && !DOMAIN_RE.test(v.value.toLowerCase()))
      ctx.addIssue({ code: "custom", message: "value must be a bare domain, e.g. spammer.com" });
    if (v.action === "move" && !v.actionFolder)
      ctx.addIssue({ code: "custom", message: "actionFolder is required for a move action" });
  });

async function installFilters(deps: Deps, user: SessionUser) {
  const rules = await all<FilterRule>(
    deps.db,
    `SELECT id, name, field, match_type, value, action, action_folder, position, enabled
     FROM mail_filters WHERE mailbox_id = ? ORDER BY position, id`,
    [user.mailboxId],
  );
  try {
    await deps.sieve.install(user.email, SIEVE_SCRIPT_NAME, generateSieveScript(rules));
  } catch (err) {
    throw new HttpError(502, err instanceof Error ? err.message : "Failed to install filters");
  }
}

export const filterRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const { db } = c.get("deps");
    const filters = await all<FilterRule>(
      db,
      `SELECT id, name, field, match_type, value, action, action_folder, position, enabled
       FROM mail_filters WHERE mailbox_id = ? ORDER BY position, id`,
      [c.get("user").mailboxId],
    );
    return c.json({ filters: filters.map((f) => ({ ...f, enabled: Boolean(f.enabled) })) });
  })
  .post("/", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const input = await parseBody(c, filterInput);
    const pos = await one<{ p: number }>(
      deps.db,
      "SELECT COALESCE(MAX(position), -1) AS p FROM mail_filters WHERE mailbox_id = ?",
      [user.mailboxId],
    );
    const { insertId: id } = await exec(
      deps.db,
      `INSERT INTO mail_filters (mailbox_id, name, field, match_type, value, action, action_folder, position, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        user.mailboxId,
        input.name,
        input.field,
        input.matchType,
        input.value,
        input.action,
        input.action === "move" ? input.actionFolder : null,
        Number(pos?.p ?? -1) + 1,
        input.enabled ?? true,
      ],
    );
    try {
      await installFilters(deps, user);
    } catch (err) {
      // Never leave a rule in the DB that isn't active in Sieve.
      await exec(deps.db, "DELETE FROM mail_filters WHERE id = ?", [id]);
      throw err;
    }
    return c.json({ ok: true, id }, 201);
  })
  .patch("/:id", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const id = intParam(c, "id");
    const existing = await one<FilterRule>(deps.db, "SELECT * FROM mail_filters WHERE id = ? AND mailbox_id = ?", [
      id,
      user.mailboxId,
    ]);
    if (!existing) throw notFound("Filter not found");
    const patch = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const merged = filterInput.safeParse({
      name: existing.name,
      field: existing.field,
      matchType: existing.match_type,
      value: existing.value,
      action: existing.action,
      actionFolder: existing.action_folder,
      enabled: Boolean(existing.enabled),
      ...patch,
    });
    if (!merged.success) throw badRequest(merged.error.issues[0]?.message || "Invalid filter");
    const v = merged.data;
    await exec(
      deps.db,
      `UPDATE mail_filters SET name = ?, field = ?, match_type = ?, value = ?, action = ?, action_folder = ?, enabled = ?
       WHERE id = ?`,
      [v.name, v.field, v.matchType, v.value, v.action, v.action === "move" ? v.actionFolder : null, v.enabled ?? true, id],
    );
    await installFilters(deps, user);
    return c.json({ ok: true });
  })
  .delete("/:id", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const { affectedRows } = await exec(deps.db, "DELETE FROM mail_filters WHERE id = ? AND mailbox_id = ?", [
      intParam(c, "id"),
      user.mailboxId,
    ]);
    if (affectedRows === 0) throw notFound("Filter not found");
    await installFilters(deps, user);
    return c.json({ ok: true });
  });

// --- Settings & usage --------------------------------------------------------

export const settingsRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/settings", async (c) => {
    const { db } = c.get("deps");
    const row = await one<{ signature: string | null }>(
      db,
      "SELECT signature FROM user_settings WHERE mailbox_id = ?",
      [c.get("user").mailboxId],
    );
    return c.json({ signature: row?.signature ?? "" });
  })
  .put("/settings", async (c) => {
    const { db } = c.get("deps");
    const { signature } = await parseBody(c, z.object({ signature: z.string().max(10_000) }));
    await exec(
      db,
      `INSERT INTO user_settings (mailbox_id, signature) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE signature = VALUES(signature)`,
      [c.get("user").mailboxId, signature],
    );
    return c.json({ ok: true });
  })
  .get("/usage", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const row = await one<{ quota_mb: number | null }>(
      deps.db,
      `SELECT COALESCE(m.quota_mb, d.quota_mb, ?) AS quota_mb
       FROM mailboxes m JOIN domains d ON d.id = m.domain_id WHERE m.id = ?`,
      [(await deps.settings.get()).defaultQuotaMb, user.mailboxId],
    );
    return c.json({ usedBytes: await deps.usage.usageBytes(user.email), quotaMb: row?.quota_mb ?? null });
  });
