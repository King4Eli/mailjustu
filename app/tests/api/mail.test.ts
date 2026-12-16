import { beforeAll, describe, expect, it } from "vitest";
import { Client, seedMailbox, setupTestEnv } from "./harness";
import { all, one } from "../../src/server/db";
import { processDueSends } from "../../src/server/worker";

const env = setupTestEnv();
const alice = new Client(env);

function form(fields: Record<string, string>, files: File[] = []) {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  for (const file of files) f.append("attachments", file);
  return f;
}

describe("mail account features", () => {
  beforeAll(async () => {
    await seedMailbox(env().deps, "alice@example.test", "alice-password-1");
    await seedMailbox(env().deps, "taken@example.test", "taken-password-1");
    await seedMailbox(env().deps, "eve@evil.test", "eve-password-123");
    await alice.login("alice@example.test", "alice-password-1");
  });

  describe("aliases", () => {
    it("creates aliases on the own domain only, up to the limit", async () => {
      expect((await alice.post("/api/mail/aliases", { alias: "sales@evil.test" })).status).toBe(403);
      expect((await alice.post("/api/mail/aliases", { alias: "taken@example.test" })).status).toBe(409);
      expect((await alice.post("/api/mail/aliases", { alias: "alice@example.test" })).status).toBe(400);
      expect((await alice.post("/api/mail/aliases", { alias: "Sales@example.test" })).status).toBe(201);
      expect((await alice.post("/api/mail/aliases", { alias: "sales@example.test" })).status).toBe(409);
      expect((await alice.post("/api/mail/aliases", { alias: "help@example.test" })).status).toBe(201);
      expect((await alice.post("/api/mail/aliases", { alias: "third@example.test" })).status).toBe(409);
      const list = await alice.get("/api/mail/aliases");
      expect(list.body.aliases.map((a: { source: string }) => a.source).sort()).toEqual([
        "help@example.test",
        "sales@example.test",
      ]);
    });

    it("can't delete someone else's alias", async () => {
      const eve = new Client(env);
      await eve.login("eve@evil.test", "eve-password-123");
      const [{ id }] = (await alice.get("/api/mail/aliases")).body.aliases;
      await eve.delete(`/api/mail/aliases/${id}`);
      expect((await alice.get("/api/mail/aliases")).body.aliases).toHaveLength(2);
    });
  });

  describe("filters", () => {
    it("validates input", async () => {
      const bad = [
        { name: "", field: "from", matchType: "contains", value: "x", action: "delete" },
        { name: "n", field: "body", matchType: "contains", value: "x", action: "delete" },
        { name: "n", field: "from", matchType: "domain", value: "not a domain", action: "delete" },
        { name: "n", field: "from", matchType: "contains", value: "x", action: "move" },
      ];
      for (const b of bad) expect((await alice.post("/api/mail/filters", b)).status).toBe(400);
    });

    it("installs the regenerated Sieve script on every change", async () => {
      const created = await alice.post("/api/mail/filters", {
        name: "Block spammer",
        field: "from",
        matchType: "domain",
        value: "spam.test",
        action: "delete",
      });
      expect(created.status).toBe(201);
      const last = env().sieve.installs.at(-1)!;
      expect(last.email).toBe("alice@example.test");
      expect(last.script).toContain('address :domain :is "from" "spam.test"');

      expect((await alice.patch(`/api/mail/filters/${created.body.id}`, { enabled: false })).status).toBe(200);
      expect(env().sieve.installs.at(-1)!.script).not.toContain("spam.test");
      const list = await alice.get("/api/mail/filters");
      expect(list.body.filters[0].enabled).toBe(false);

      expect((await alice.delete(`/api/mail/filters/${created.body.id}`)).status).toBe(200);
      expect((await alice.get("/api/mail/filters")).body.filters).toHaveLength(0);
    });

    it("rolls back a new rule if Sieve installation fails", async () => {
      env().sieve.fail = true;
      const res = await alice.post("/api/mail/filters", {
        name: "x", field: "subject", matchType: "contains", value: "win", action: "delete",
      });
      env().sieve.fail = false;
      expect(res.status).toBe(502);
      expect((await alice.get("/api/mail/filters")).body.filters).toHaveLength(0);
    });
  });

  it("stores the signature server-side", async () => {
    expect((await alice.get("/api/mail/settings")).body.signature).toBe("");
    await alice.put("/api/mail/settings", { signature: "-- \nAlice" });
    expect((await alice.get("/api/mail/settings")).body.signature).toBe("-- \nAlice");
  });

  it("reports usage against the quota", async () => {
    const res = await alice.get("/api/mail/usage");
    expect(res.body).toEqual({ usedBytes: 1234, quotaMb: 1024 });
  });

  describe("sending", () => {
    it("relays, keeps Bcc private and files a Sent copy", async () => {
      const res = await alice.post(
        "/api/mail/send",
        form({ to: "bob@far.test", bcc: "hidden@far.test", subject: "Hello", body: "Hi Bob" }),
      );
      expect(res.status).toBe(200);
      const sent = env().relay.sent.at(-1)!;
      expect(sent.envelope).toEqual({ from: "alice@example.test", to: ["bob@far.test", "hidden@far.test"] });
      expect(sent.raw).not.toContain("hidden@far.test");
      expect(env().mail.appended.at(-1)).toMatchObject({ email: "alice@example.test", folder: "Sent" });
    });

    it("sends from an owned alias but never from someone else's address", async () => {
      expect((await alice.post("/api/mail/send", form({ to: "b@far.test", subject: "s", from: "sales@example.test" }))).status).toBe(200);
      expect(env().relay.sent.at(-1)!.envelope.from).toBe("sales@example.test");
      expect((await alice.post("/api/mail/send", form({ to: "b@far.test", subject: "s", from: "taken@example.test" }))).status).toBe(403);
    });

    it("rejects empty messages, missing recipients and oversized attachment sets", async () => {
      expect((await alice.post("/api/mail/send", form({ to: "b@far.test" }))).status).toBe(400);
      expect((await alice.post("/api/mail/send", form({ subject: "no one" }))).status).toBe(400);
      const many = Array.from({ length: 11 }, (_, i) => new File(["x"], `f${i}.txt`));
      expect((await alice.post("/api/mail/send", form({ to: "b@far.test", subject: "s" }, many))).status).toBe(400);
    });
  });

  describe("scheduled sends + worker", () => {
    it("queues with attachments on disk and the worker delivers them", async () => {
      const res = await alice.post(
        "/api/mail/scheduled-sends",
        form({ to: "later@far.test", subject: "Later", body: "b", delaySeconds: "0" }, [new File(["hello"], "a.txt", { type: "text/plain" })]),
      );
      expect(res.status).toBe(201);
      const att = await one<{ storage_key: string }>(env().deps.db, "SELECT storage_key FROM scheduled_send_attachments");
      expect(att?.storage_key).toMatch(/^[0-9a-f-]{36}$/);
      expect((await alice.get("/api/mail/scheduled-sends")).body.scheduled).toHaveLength(1);

      const before = env().relay.sent.length;
      expect(await processDueSends(env().deps, new Date(Date.now() + 1000))).toBe(1);
      expect(env().relay.sent.length).toBe(before + 1);
      expect(env().relay.sent.at(-1)!.raw).toContain('filename=a.txt');
      const row = await one<{ status: string }>(env().deps.db, "SELECT status FROM scheduled_sends WHERE id = ?", [res.body.id]);
      expect(row?.status).toBe("sent");
      expect(await all(env().deps.db, "SELECT * FROM scheduled_send_attachments")).toHaveLength(0);
    });

    it("retries with backoff, then gives up", async () => {
      env().deps.config.worker.maxAttempts = 2;
      const res = await alice.post("/api/mail/scheduled-sends", form({ to: "x@far.test", subject: "Retry", delaySeconds: "0" }));
      env().relay.fail = true;
      await processDueSends(env().deps, new Date(Date.now() + 1000));
      let row = await one<{ status: string; attempts: number; send_at: Date }>(env().deps.db, "SELECT * FROM scheduled_sends WHERE id = ?", [res.body.id]);
      expect(row).toMatchObject({ status: "pending", attempts: 1 });
      expect(new Date(row!.send_at).getTime()).toBeGreaterThan(Date.now() + 30_000);

      await processDueSends(env().deps, new Date(Date.now() + 10 * 60_000));
      row = await one(env().deps.db, "SELECT * FROM scheduled_sends WHERE id = ?", [res.body.id]);
      expect(row).toMatchObject({ status: "failed", attempts: 2 });
      env().relay.fail = false;
    });

    it("can cancel a pending send, once", async () => {
      const res = await alice.post("/api/mail/scheduled-sends", form({ to: "x@far.test", subject: "Oops", sendAt: new Date(Date.now() + 3600_000).toISOString() }));
      expect((await alice.delete(`/api/mail/scheduled-sends/${res.body.id}`)).status).toBe(200);
      expect((await alice.delete(`/api/mail/scheduled-sends/${res.body.id}`)).status).toBe(404);
      expect((await alice.post("/api/mail/scheduled-sends", form({ to: "x@far.test", subject: "s", delaySeconds: "999" }))).status).toBe(400);
    });
  });

  it("deleting a mailbox cascades to everything it owns", async () => {
    const id = (await one<{ id: number }>(env().deps.db, "SELECT id FROM mailboxes WHERE email='alice@example.test'"))!.id;
    await env().deps.db.query("DELETE FROM mailboxes WHERE id = ?", [id]);
    for (const table of ["aliases", "sessions", "mail_filters", "user_settings", "scheduled_sends"]) {
      expect(await all(env().deps.db, `SELECT 1 FROM ${table} WHERE mailbox_id = ?`, [id])).toHaveLength(0);
    }
    expect((await alice.get("/api/auth/me")).status).toBe(401);
  });
});
