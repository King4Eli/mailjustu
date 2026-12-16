import { Hono } from "hono";
import { z } from "zod";
import { adminDomainScope, requireDomainAdmin, requireSuperAdmin, type AppEnv } from "../../auth/middleware";
import { all, exec, one, isDuplicateKey } from "../../db";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { buildDnsRecords } from "../../lib/dns";
import { normalizeDomain, optionalPositiveInt } from "../../lib/validators";
import { intParam, parseBody } from "../util";
import type { Deps } from "../../deps";

interface DomainRow {
  id: number;
  name: string;
  max_mailboxes: number | null;
  max_aliases_per_mailbox: number | null;
  quota_mb: number | null;
  dkim_selector: string | null;
  dkim_public_key: string | null;
  mailboxCount: number;
  aliasCount: number;
}

const limitsSchema = z.object({
  maxMailboxes: z.unknown().optional(),
  maxAliasesPerMailbox: z.unknown().optional(),
  quotaMb: z.unknown().optional(),
});

function parseLimits(body: z.infer<typeof limitsSchema>) {
  try {
    return {
      maxMailboxes: optionalPositiveInt(body.maxMailboxes),
      maxAliases: optionalPositiveInt(body.maxAliasesPerMailbox),
      quotaMb: optionalPositiveInt(body.quotaMb),
    };
  } catch {
    throw badRequest("Limits must be whole numbers (0 or empty = default)");
  }
}

// Rewrites rspamd's selector map from the DB: the source of truth for
// which domains sign, and with which selector.
export async function syncDkimSelectors(deps: Pick<Deps, "db" | "dkim">) {
  const rows = await all<{ name: string; dkim_selector: string }>(
    deps.db,
    "SELECT name, dkim_selector FROM domains WHERE dkim_selector IS NOT NULL ORDER BY name",
  );
  await deps.dkim.writeSelectorMap(rows.map((r) => ({ domain: r.name, selector: r.dkim_selector })));
}

// Creates a domain with a fresh DKIM key. Also used by migrate.ts bootstrap.
export async function createDomain(
  deps: Pick<Deps, "db" | "dkim">,
  name: string,
  limits: { maxMailboxes: number | null; maxAliases: number | null; quotaMb: number | null },
) {
  const dkim = await deps.dkim.createKey(name);
  try {
    const { insertId } = await exec(
      deps.db,
      `INSERT INTO domains (name, max_mailboxes, max_aliases_per_mailbox, quota_mb, dkim_selector, dkim_public_key)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [name, limits.maxMailboxes, limits.maxAliases, limits.quotaMb, dkim.selector, dkim.publicKey],
    );
    await syncDkimSelectors(deps);
    return { id: insertId, dkim };
  } catch (err) {
    await deps.dkim.removeKey(name, dkim.selector);
    if (isDuplicateKey(err)) throw conflict("That domain already exists");
    throw err;
  }
}

export const domainRoutes = new Hono<AppEnv>()
  .get("/", requireDomainAdmin, async (c) => {
    const deps = c.get("deps");
    const settings = await deps.settings.get();
    const scope = adminDomainScope(c.get("user"));
    const rows = await all<DomainRow>(
      deps.db,
      `SELECT d.id, d.name, d.max_mailboxes, d.max_aliases_per_mailbox, d.quota_mb,
              d.dkim_selector, d.dkim_public_key,
              (SELECT COUNT(*) FROM mailboxes m WHERE m.domain_id = d.id) AS mailboxCount,
              (SELECT COUNT(*) FROM aliases a WHERE a.domain_id = d.id) AS aliasCount
       FROM domains d ${scope ? "WHERE d.name = ?" : ""} ORDER BY d.name`,
      scope ? [scope] : [],
    );
    return c.json({
      domains: rows.map(({ dkim_selector, dkim_public_key, ...row }) => ({
        ...row,
        mailboxCount: Number(row.mailboxCount),
        aliasCount: Number(row.aliasCount),
        dnsRecords: buildDnsRecords({
          domain: row.name,
          hostname: deps.config.mailHostname,
          publicIp: settings.publicIp,
          dkim: dkim_selector && dkim_public_key ? { selector: dkim_selector, publicKey: dkim_public_key } : null,
        }),
      })),
      defaults: {
        maxMailboxesPerDomain: settings.maxMailboxesPerDomain,
        maxAliasesPerMailbox: settings.maxAliasesPerMailbox,
        quotaMb: settings.defaultQuotaMb,
      },
    });
  })

  .post("/", requireSuperAdmin, async (c) => {
    const deps = c.get("deps");
    const body = await parseBody(c, limitsSchema.extend({ name: z.string() }));
    const name = normalizeDomain(body.name);
    if (!name) throw badRequest("Name must look like a domain, e.g. example.com");
    const { id, dkim } = await createDomain(deps, name, parseLimits(body));
    return c.json(
      {
        id,
        name,
        dnsRecords: buildDnsRecords({
          domain: name,
          hostname: deps.config.mailHostname,
          publicIp: (await deps.settings.get()).publicIp,
          dkim,
        }),
      },
      201,
    );
  })

  .patch("/:id", requireSuperAdmin, async (c) => {
    const deps = c.get("deps");
    const limits = parseLimits(await parseBody(c, limitsSchema));
    const { affectedRows } = await exec(
      deps.db,
      "UPDATE domains SET max_mailboxes = ?, max_aliases_per_mailbox = ?, quota_mb = ? WHERE id = ?",
      [limits.maxMailboxes, limits.maxAliases, limits.quotaMb, intParam(c, "id")],
    );
    if (affectedRows === 0) throw notFound("Domain not found");
    return c.json({ ok: true });
  })

  .delete("/:id", requireSuperAdmin, async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const id = intParam(c, "id");
    const row = await one<{ name: string; dkim_selector: string | null }>(
      deps.db,
      "SELECT name, dkim_selector FROM domains WHERE id = ?",
      [id],
    );
    if (!row) throw notFound("Domain not found");
    if (row.name === user.domain) throw badRequest("You can't delete the domain your own mailbox is on");
    await exec(deps.db, "DELETE FROM domains WHERE id = ?", [id]);
    if (row.dkim_selector) await deps.dkim.removeKey(row.name, row.dkim_selector);
    await syncDkimSelectors(deps);
    return c.json({ ok: true });
  });
