import { Hono } from "hono";
import net from "node:net";
import { z } from "zod";
import { requireSuperAdmin, type AppEnv } from "../../auth/middleware";
import { all, exec, one } from "../../db";
import { notFound } from "../../lib/errors";
import { parseBody } from "../util";

function ping(host: string, port: number, timeoutMs = 1500): Promise<number | null> {
  return new Promise((resolve) => {
    const start = Date.now();
    const socket = net.connect({ host, port });
    const done = (up: boolean) => {
      socket.destroy();
      resolve(up ? Date.now() - start : null);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

// Optional containers the super admin can switch on/off. The keys must
// match mailctl's allowlist (services/mailctl/mailctl.mjs).
export const OPTIONAL_SERVICES: Record<string, { label: string; detail: string; host: string; port: number }> = {
  redis: {
    label: "Redis",
    detail: "Spam learning (Bayes), greylisting and rate limits for rspamd. ~50 MB RAM.",
    host: "redis",
    port: 6379,
  },
  clamav: {
    label: "ClamAV",
    detail: "Virus scanning of incoming mail. Needs ~1.5 GB RAM; first start downloads signatures (several minutes).",
    host: "clamav",
    port: 3310,
  },
};

const HEARTBEAT_STALE_SECONDS = 60;

export const systemRoutes = new Hono<AppEnv>()
  .use(requireSuperAdmin)

  .get("/stats", async (c) => {
    const deps = c.get("deps");
    const counts = await one<{ mailboxCount: number; domainCount: number }>(
      deps.db,
      "SELECT (SELECT COUNT(*) FROM mailboxes) AS mailboxCount, (SELECT COUNT(*) FROM domains) AS domainCount",
    );
    const rspamd = await deps.spam.stats();
    return c.json({
      mailboxCount: Number(counts?.mailboxCount ?? 0),
      domainCount: Number(counts?.domainCount ?? 0),
      rspamd,
      rspamdAvailable: rspamd !== null,
    });
  })

  .get("/health", async (c) => {
    const deps = c.get("deps");
    const { config } = deps;
    const core = [
      { name: "Postfix", detail: "SMTP · 25, 465, 587", host: config.smtp.host, port: 25 },
      { name: "Dovecot", detail: "IMAP · 143, 993", host: config.imap.host, port: config.imap.port },
      { name: "Rspamd", detail: "Spam filter + DKIM signing", host: new URL(config.rspamd.url).hostname, port: 11334 },
      { name: "MariaDB", detail: "Accounts and settings", host: config.db.host, port: config.db.port },
    ];
    const optional = await all<{ name: string; enabled: number }>(deps.db, "SELECT name, enabled FROM optional_services");
    const beats = await all<{ name: string; age: number }>(
      deps.db,
      "SELECT name, TIMESTAMPDIFF(SECOND, seen_at, NOW()) AS age FROM heartbeats",
    );
    const beat = (n: string) => {
      const b = beats.find((x) => x.name === n);
      return b ? Number(b.age) < HEARTBEAT_STALE_SECONDS : false;
    };

    const services = await Promise.all([
      ...core.map(async (s) => {
        const latency = await ping(s.host, s.port);
        return {
          name: s.name,
          detail: s.detail,
          optional: false,
          status: latency != null ? "healthy" : "down",
          latencyMs: latency,
        };
      }),
      ...[
        { name: "Worker", detail: "Scheduled sends, cleanup", key: "worker" },
        { name: "Controller", detail: "Starts/stops optional services", key: "mailctl" },
      ].map(async (p) => ({
        name: p.name,
        detail: p.detail,
        optional: false,
        status: beat(p.key) ? "healthy" : "down",
        latencyMs: null,
      })),
      ...optional
        .filter((o) => OPTIONAL_SERVICES[o.name])
        .map(async (o) => {
          const def = OPTIONAL_SERVICES[o.name];
          const latency = o.enabled ? await ping(def.host, def.port) : null;
          return {
            name: def.label,
            detail: def.detail,
            optional: true,
            status: !o.enabled ? "disabled" : latency != null ? "healthy" : "starting",
            latencyMs: latency,
          };
        }),
    ]);
    const required = services.filter((s) => !s.optional);
    return c.json({
      services,
      summary: {
        healthy: services.filter((s) => s.status === "healthy").length,
        total: services.length,
        requiredHealthy: required.filter((s) => s.status === "healthy").length,
        requiredTotal: required.length,
      },
    });
  })

  .get("/services", async (c) => {
    const deps = c.get("deps");
    const rows = await all<{ name: string; enabled: number; status: string; detail: string | null; updated_at: Date }>(
      deps.db,
      "SELECT name, enabled, status, detail, updated_at FROM optional_services ORDER BY name",
    );
    const controller = await one<{ age: number }>(
      deps.db,
      "SELECT TIMESTAMPDIFF(SECOND, seen_at, NOW()) AS age FROM heartbeats WHERE name = 'mailctl'",
    );
    return c.json({
      controllerOnline: controller ? Number(controller.age) < HEARTBEAT_STALE_SECONDS : false,
      services: rows
        .filter((r) => OPTIONAL_SERVICES[r.name])
        .map((r) => ({
          name: r.name,
          label: OPTIONAL_SERVICES[r.name].label,
          description: OPTIONAL_SERVICES[r.name].detail,
          enabled: Boolean(r.enabled),
          status: r.status,
          statusDetail: r.detail,
          updatedAt: r.updated_at,
        })),
    });
  })

  .get("/settings", async (c) => c.json({ settings: await c.get("deps").settings.list() }))

  // Body: { values: { name: value, ... } }. All-or-nothing.
  .put("/settings", async (c) => {
    const { values } = await parseBody(c, z.object({ values: z.record(z.unknown()) }));
    await c.get("deps").settings.update(values);
    return c.json({ settings: await c.get("deps").settings.list() });
  })

  // Records the desired state; mailctl starts/stops the container within seconds.
  .put("/services/:name", async (c) => {
    const deps = c.get("deps");
    const name = c.req.param("name");
    if (!OPTIONAL_SERVICES[name]) throw notFound("Unknown service");
    const { enabled } = await parseBody(c, z.object({ enabled: z.boolean() }));
    await exec(deps.db, "UPDATE optional_services SET enabled = ?, status = ?, detail = NULL WHERE name = ?", [
      enabled,
      enabled ? "starting" : "stopping",
      name,
    ]);
    return c.json({ ok: true });
  });
