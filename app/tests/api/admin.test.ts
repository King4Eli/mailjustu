import fs from "node:fs/promises";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client, seedMailbox, setupTestEnv } from "./harness";
import { one } from "../../src/server/db";

const env = setupTestEnv();
const superAdmin = new Client(env);
const domainAdmin = new Client(env);
const user = new Client(env);

describe("admin", () => {
  beforeAll(async () => {
    await seedMailbox(env().deps, "root@example.test", "root-password-1", "super_admin");
    await seedMailbox(env().deps, "boss@other.test", "boss-password-1", "domain_admin");
    await seedMailbox(env().deps, "pleb@other.test", "pleb-password-1");
    await superAdmin.login("root@example.test", "root-password-1");
    await domainAdmin.login("boss@other.test", "boss-password-1");
    await user.login("pleb@other.test", "pleb-password-1");
  });

  it("keeps plain users out", async () => {
    expect((await user.get("/api/admin/mailboxes")).status).toBe(403);
    expect((await user.get("/api/admin/domains")).status).toBe(403);
    expect((await new Client(env).get("/api/admin/domains")).status).toBe(401);
  });

  describe("domains", () => {
    it("creates a domain with a DKIM key on disk and DNS records", async () => {
      const res = await superAdmin.post("/api/admin/domains", { name: "New.Test", quotaMb: 500 });
      expect(res.status).toBe(201);
      expect(res.body.name).toBe("new.test");
      const dkim = res.body.dnsRecords.find((r: { name: string }) => r.name === "mail._domainkey.new.test");
      expect(dkim.value).toMatch(/v=DKIM1; k=rsa; p=/);

      const dir = path.join(env().tmp, "dkim");
      expect(await fs.readFile(path.join(dir, "new.test.mail.key"), "utf8")).toMatch(/BEGIN PRIVATE KEY/);
      expect(await fs.readFile(path.join(dir, "selectors.map"), "utf8")).toContain("new.test mail");
      const row = await one<{ dkim_public_key: string }>(env().deps.db, "SELECT * FROM domains WHERE name='new.test'");
      expect(JSON.stringify(row)).not.toMatch(/PRIVATE/);
    });

    it("validates and de-duplicates", async () => {
      expect((await superAdmin.post("/api/admin/domains", { name: "not a domain" })).status).toBe(400);
      expect((await superAdmin.post("/api/admin/domains", { name: "new.test" })).status).toBe(409);
      expect((await superAdmin.post("/api/admin/domains", { name: "x.test", quotaMb: "lots" })).status).toBe(400);
    });

    it("lets only super admins create, edit or delete domains", async () => {
      expect((await domainAdmin.post("/api/admin/domains", { name: "mine.test" })).status).toBe(403);
      const list = await domainAdmin.get("/api/admin/domains");
      expect(list.body.domains.map((d: { name: string }) => d.name)).toEqual(["other.test"]);
      const id = list.body.domains[0].id;
      expect((await domainAdmin.patch(`/api/admin/domains/${id}`, { quotaMb: 99999 })).status).toBe(403);
      expect((await domainAdmin.delete(`/api/admin/domains/${id}`)).status).toBe(403);
    });

    it("deleting a domain removes its key and mailboxes", async () => {
      const created = await superAdmin.post("/api/admin/domains", { name: "gone.test" });
      await superAdmin.post("/api/admin/mailboxes", { email: "x@gone.test", password: "long-enough-pw" });
      expect((await superAdmin.delete(`/api/admin/domains/${created.body.id}`)).status).toBe(200);
      expect(await one(env().deps.db, "SELECT 1 FROM mailboxes WHERE email = 'x@gone.test'")).toBeUndefined();
      await expect(fs.access(path.join(env().tmp, "dkim", "gone.test.mail.key"))).rejects.toThrow();
      expect(await fs.readFile(path.join(env().tmp, "dkim", "selectors.map"), "utf8")).not.toContain("gone.test");
    });

    it("refuses to delete the admin's own domain", async () => {
      const list = await superAdmin.get("/api/admin/domains");
      const own = list.body.domains.find((d: { name: string }) => d.name === "example.test");
      expect((await superAdmin.delete(`/api/admin/domains/${own.id}`)).status).toBe(400);
    });
  });

  describe("mailboxes", () => {
    it("requires an existing domain and a strong enough password", async () => {
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "a@nowhere.test", password: "long-enough-pw" })).status).toBe(400);
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "a@new.test", password: "short" })).status).toBe(400);
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "bad", password: "long-enough-pw" })).status).toBe(400);
      const ok = await superAdmin.post("/api/admin/mailboxes", { email: "A@new.test", password: "long-enough-pw" });
      expect(ok.status).toBe(201);
      expect(ok.body.email).toBe("a@new.test");
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "a@new.test", password: "long-enough-pw" })).status).toBe(409);
    });

    it("scopes domain admins to their domain and blocks role escalation", async () => {
      expect((await domainAdmin.post("/api/admin/mailboxes", { email: "z@new.test", password: "long-enough-pw" })).status).toBe(403);
      expect((await domainAdmin.post("/api/admin/mailboxes", { email: "z@other.test", password: "long-enough-pw", role: "super" })).status).toBe(403);
      const ok = await domainAdmin.post("/api/admin/mailboxes", { email: "z@other.test", password: "long-enough-pw" });
      expect(ok.status).toBe(201);
      expect((await domainAdmin.patch(`/api/admin/mailboxes/${ok.body.id}`, { role: "domain" })).status).toBe(403);
      const list = await domainAdmin.get("/api/admin/mailboxes");
      expect(list.body.mailboxes.every((m: { domain: string }) => m.domain === "other.test")).toBe(true);
      expect(list.body.mailboxes[0].storageUsedBytes).toBe(1234);
    });

    it("enforces the domain mailbox limit", async () => {
      const d = await superAdmin.post("/api/admin/domains", { name: "tiny.test", maxMailboxes: 1 });
      expect(d.status).toBe(201);
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "one@tiny.test", password: "long-enough-pw" })).status).toBe(201);
      expect((await superAdmin.post("/api/admin/mailboxes", { email: "two@tiny.test", password: "long-enough-pw" })).status).toBe(409);
    });

    it("password reset and disabling sign the mailbox out", async () => {
      const victim = new Client(env);
      await victim.login("pleb@other.test", "pleb-password-1");
      const id = (await one<{ id: number }>(env().deps.db, "SELECT id FROM mailboxes WHERE email='pleb@other.test'"))!.id;
      expect((await domainAdmin.patch(`/api/admin/mailboxes/${id}`, { password: "fresh-password-1" })).status).toBe(200);
      expect((await victim.get("/api/auth/me")).status).toBe(401);

      await victim.login("pleb@other.test", "fresh-password-1");
      expect((await domainAdmin.patch(`/api/admin/mailboxes/${id}`, { active: false })).status).toBe(200);
      expect((await victim.get("/api/auth/me")).status).toBe(401);
      expect((await victim.post("/api/auth/login", { email: "pleb@other.test", password: "fresh-password-1" })).status).toBe(401);
      await domainAdmin.patch(`/api/admin/mailboxes/${id}`, { active: true });
    });

    it("protects admins from locking themselves out", async () => {
      const me = (await one<{ id: number }>(env().deps.db, "SELECT id FROM mailboxes WHERE email='root@example.test'"))!.id;
      expect((await superAdmin.delete(`/api/admin/mailboxes/${me}`)).status).toBe(403);
      expect((await superAdmin.patch(`/api/admin/mailboxes/${me}`, { role: "user" })).status).toBe(400);
      expect((await superAdmin.patch(`/api/admin/mailboxes/${me}`, { active: false })).status).toBe(400);
    });

    it("domain admins can't touch super admins", async () => {
      await seedMailbox(env().deps, "sneaky@other.test", "sneaky-password", "super_admin");
      const id = (await one<{ id: number }>(env().deps.db, "SELECT id FROM mailboxes WHERE email='sneaky@other.test'"))!.id;
      expect((await domainAdmin.delete(`/api/admin/mailboxes/${id}`)).status).toBe(403);
      expect((await domainAdmin.patch(`/api/admin/mailboxes/${id}`, { password: "takeover-pass" })).status).toBe(403);
    });
  });

  describe("optional services", () => {
    it("lists services and records the desired state (super admin only)", async () => {
      const list = await superAdmin.get("/api/admin/services");
      expect(list.body.services.map((s: { name: string }) => s.name).sort()).toEqual(["clamav", "redis"]);
      expect(list.body.controllerOnline).toBe(false);

      expect((await domainAdmin.put("/api/admin/services/redis", { enabled: true })).status).toBe(403);
      expect((await superAdmin.put("/api/admin/services/docker", { enabled: true })).status).toBe(404);
      expect((await superAdmin.put("/api/admin/services/redis", { enabled: true })).status).toBe(200);
      const row = await one<{ enabled: number; status: string }>(env().deps.db, "SELECT * FROM optional_services WHERE name='redis'");
      expect(row).toMatchObject({ enabled: 1, status: "starting" });
    });

    it("reports a fresh controller heartbeat as online", async () => {
      await env().deps.db.query("INSERT INTO heartbeats (name) VALUES ('mailctl')");
      expect((await superAdmin.get("/api/admin/services")).body.controllerOnline).toBe(true);
    });
  });

  describe("settings", () => {
    it("lists every setting with its value (super admin only)", async () => {
      expect((await domainAdmin.get("/api/admin/settings")).status).toBe(403);
      const res = await superAdmin.get("/api/admin/settings");
      const quota = res.body.settings.find((s: { name: string }) => s.name === "default_quota_mb");
      expect(quota).toMatchObject({ value: "1024", group: "Limits", unit: "MB" });
    });

    it("validates all values before saving any", async () => {
      const bad = await superAdmin.put("/api/admin/settings", {
        values: { default_quota_mb: 2048, session_ttl_hours: 0 },
      });
      expect(bad.status).toBe(400);
      expect(bad.body.error).toMatch(/Sign-in lasts/);
      const after = await superAdmin.get("/api/admin/settings");
      expect(after.body.settings.find((s: { name: string }) => s.name === "default_quota_mb").value).toBe("1024");
      expect((await superAdmin.put("/api/admin/settings", { values: { nope: 1 } })).status).toBe(400);
      expect((await superAdmin.put("/api/admin/settings", { values: { public_ip: "not-an-ip" } })).status).toBe(400);
    });

    it("applies saved settings right away", async () => {
      const ok = await superAdmin.put("/api/admin/settings", {
        values: { max_mailboxes_per_domain: 0, public_ip: "203.0.113.7", default_quota_mb: "2048" },
      });
      expect(ok.status).toBe(200);
      const domains = await superAdmin.get("/api/admin/domains");
      expect(domains.body.defaults).toMatchObject({ maxMailboxesPerDomain: null, quotaMb: 2048 });
      const a = domains.body.domains[0].dnsRecords.find((r: { type: string }) => r.type === "A");
      expect(a.value).toBe("203.0.113.7");
    });
  });

  it("stats count domains and mailboxes", async () => {
    const res = await superAdmin.get("/api/admin/stats");
    expect(res.body.domainCount).toBeGreaterThan(2);
    expect(res.body.rspamdAvailable).toBe(false);
  });
});
