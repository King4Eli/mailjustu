// End-to-end against a running stack (`docker compose up -d`). CI runs it
// after bringing the stack up; locally:
//   E2E_ADMIN_PASSWORD=$(docker compose exec -T app cat /secrets/admin_password) npm run test:e2e
// It talks to the web API over HTTP and to Postfix/Dovecot on their
// published ports, exactly like real clients.
import crypto from "node:crypto";
import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";

const BASE = process.env.E2E_BASE_URL || "http://127.0.0.1:8080";
const HOST = process.env.E2E_MAIL_HOST || "127.0.0.1";
const DOMAIN = process.env.E2E_DOMAIN || "mailjustu.test";
const ADMIN = process.env.E2E_ADMIN_EMAIL || `postmaster@${DOMAIN}`;
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || "";
const port = (name: string, d: number) => Number(process.env[name] || d);

const run = crypto.randomBytes(3).toString("hex");
const alice = { email: `alice-${run}@${DOMAIN}`, password: `alice-${run}-password` };
const bob = { email: `bob-${run}@${DOMAIN}`, password: `bob-${run}-password` };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Web {
  cookie = "";
  async req(method: string, path: string, body?: unknown) {
    const headers: Record<string, string> = { "x-requested-with": "mailjustu" };
    if (this.cookie) headers.cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(BASE + path, { method, headers, body: payload, redirect: "manual" });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let json: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }
  async login(email: string, password: string) {
    const r = await this.req("POST", "/api/auth/login", { email, password });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  }
  send(fields: Record<string, string>) {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return this.req("POST", "/api/mail/send", f);
  }
  // Polls a folder until a message with this subject shows up.
  async waitFor(subject: string, folder = "INBOX", timeoutMs = 45_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const r = await this.req("GET", `/api/mail/messages?folder=${encodeURIComponent(folder)}`);
      const hit = r.body?.messages?.find((m: { subject: string }) => m.subject === subject);
      if (hit) return hit;
      await sleep(1000);
    }
    throw new Error(`"${subject}" never arrived in ${folder}`);
  }
}

async function rawSource(user: { email: string; password: string }, subject: string) {
  const client = new ImapFlow({
    host: HOST,
    port: port("E2E_IMAPS_PORT", 993),
    secure: true,
    tls: { rejectUnauthorized: false },
    auth: { user: user.email, pass: user.password },
    logger: false,
  });
  await client.connect();
  try {
    await client.mailboxOpen("INBOX");
    const uids = await client.search({ subject }, { uid: true });
    if (!uids || !uids.length) throw new Error("not found over IMAP");
    const msg = await client.fetchOne(String(uids.at(-1)), { source: true }, { uid: true });
    return msg ? msg.source!.toString() : "";
  } finally {
    await client.logout();
  }
}

function smtp(portNumber: number, opts: Record<string, unknown> = {}) {
  return nodemailer.createTransport({
    host: HOST,
    port: portNumber,
    tls: { rejectUnauthorized: false },
    connectionTimeout: 10_000,
    ...opts,
  });
}

const admin = new Web();
const aliceWeb = new Web();
const bobWeb = new Web();

describe("mail server end to end", () => {
  beforeAll(async () => {
    expect(ADMIN_PASSWORD, "set E2E_ADMIN_PASSWORD").not.toBe("");
    await admin.login(ADMIN, ADMIN_PASSWORD);
    for (const u of [alice, bob]) {
      const r = await admin.req("POST", "/api/admin/mailboxes", u);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
    }
    await aliceWeb.login(alice.email, alice.password);
    await bobWeb.login(bob.email, bob.password);
  });

  afterAll(async () => {
    const list = await admin.req("GET", "/api/admin/mailboxes");
    for (const m of list.body?.mailboxes ?? []) {
      if (m.email.includes(`-${run}@`)) await admin.req("DELETE", `/api/admin/mailboxes/${m.id}`);
    }
  });

  it("serves the SPA and health", async () => {
    const page = await fetch(`${BASE}/webmail`);
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(await page.text()).toContain('<div id="root">');
    const health = await admin.req("GET", "/api/admin/health");
    const down = health.body.services.filter((s: { optional: boolean; status: string }) => !s.optional && s.status !== "healthy");
    expect(down, JSON.stringify(down)).toEqual([]);
  });

  it("delivers webmail mail with a DKIM signature and files a Sent copy", async () => {
    const subject = `hello ${run}`;
    const r = await aliceWeb.send({ to: bob.email, subject, body: "Hi Bob" });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const msg = await bobWeb.waitFor(subject);
    expect(msg.from.email).toBe(alice.email);

    const raw = await rawSource(bob, subject);
    expect(raw).toMatch(new RegExp(`DKIM-Signature:[\\s\\S]*d=${DOMAIN.replace(".", "\\.")}`));

    // Storage usage comes from Dovecot's doveadm API.
    expect((await bobWeb.req("GET", "/api/mail/usage")).body.usedBytes).toBeGreaterThan(0);

    const sent = (await aliceWeb.req("GET", "/api/mail/folders")).body.folders.find((f: { specialUse: string }) => f.specialUse === "\\Sent");
    await aliceWeb.waitFor(subject, sent.path);
  });

  it("reads, flags, moves and deletes over the web API", async () => {
    const subject = `ops ${run}`;
    await aliceWeb.send({ to: bob.email, subject, body: "<script>x</script>", html: `<p>hi</p><img src="https://tracker.example/p.gif"><script>alert(1)</script>` });
    const summary = await bobWeb.waitFor(subject);
    const detail = await bobWeb.req("GET", `/api/mail/messages/${summary.uid}?folder=INBOX`);
    expect(detail.body.message.html).not.toContain("<script");
    expect(detail.body.message.html).not.toContain("tracker.example");
    expect(detail.body.message.remoteContentBlocked).toBe(true);
    const withImages = await bobWeb.req("GET", `/api/mail/messages/${summary.uid}?folder=INBOX&images=1`);
    expect(withImages.body.message.html).toContain("tracker.example");

    expect((await bobWeb.req("PATCH", `/api/mail/messages/${summary.uid}?folder=INBOX`, { flag: "starred", value: true })).status).toBe(200);
    expect((await bobWeb.req("POST", `/api/mail/messages/${summary.uid}/move?folder=INBOX`, { to: "Archive" })).status).toBe(200);
    const archived = await bobWeb.waitFor(subject, "Archive", 5000);
    expect(archived.starred).toBe(true);
    expect((await bobWeb.req("DELETE", `/api/mail/messages/${archived.uid}?folder=Archive`)).status).toBe(200);
    await bobWeb.waitFor(subject, "Trash", 5000);
    expect((await bobWeb.req("DELETE", "/api/mail/messages?folder=Trash")).status).toBe(200);
  });

  it("applies Sieve filters installed through the master user", async () => {
    const r = await bobWeb.req("POST", "/api/mail/filters", {
      name: "news", field: "subject", matchType: "contains", value: `[news-${run}]`, action: "move", actionFolder: "News",
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const subject = `[news-${run}] weekly`;
    await aliceWeb.send({ to: bob.email, subject, body: "x" });
    await bobWeb.waitFor(subject, "News");
  });

  it("routes aliases and lets the owner send from them", async () => {
    const alias = `sales-${run}@${DOMAIN}`;
    expect((await aliceWeb.req("POST", "/api/mail/aliases", { alias })).status).toBe(201);
    const inbound = `to alias ${run}`;
    await bobWeb.send({ to: alias, subject: inbound, body: "x" });
    await aliceWeb.waitFor(inbound);

    const outbound = `from alias ${run}`;
    expect((await aliceWeb.send({ to: bob.email, subject: outbound, body: "x", from: alias })).status).toBe(200);
    expect((await bobWeb.waitFor(outbound)).from.email).toBe(alias);
    expect((await bobWeb.send({ to: alice.email, subject: "spoof", body: "x", from: alias })).status).toBe(403);
  });

  it("delivers scheduled sends through the worker", async () => {
    const subject = `scheduled ${run}`;
    const f = new FormData();
    for (const [k, v] of Object.entries({ to: bob.email, subject, body: "later", delaySeconds: "1" })) f.set(k, v);
    expect((await aliceWeb.req("POST", "/api/mail/scheduled-sends", f)).status).toBe(201);
    await bobWeb.waitFor(subject);
  });

  it("accepts authenticated submission and enforces sender ownership", async () => {
    const auth = { user: alice.email, pass: alice.password };
    const subject = `submission ${run}`;
    await smtp(port("E2E_SUBMISSION_PORT", 587), { auth, requireTLS: true }).sendMail({
      from: alice.email, to: bob.email, subject, text: "via 587",
    });
    await bobWeb.waitFor(subject);
    await expect(
      smtp(port("E2E_SUBMISSION_PORT", 587), { auth, requireTLS: true }).sendMail({ from: bob.email, to: bob.email, subject: "spoof", text: "x" }),
    ).rejects.toThrow(/not owned|5\d\d/i);
    await expect(
      smtp(port("E2E_SUBMISSION_PORT", 587), { auth: { user: alice.email, pass: "wrong-password" }, requireTLS: true }).sendMail({ from: alice.email, to: bob.email, subject: "x", text: "x" }),
    ).rejects.toThrow(/auth|535/i);
  });

  it("is not an open relay and rejects spoofed local senders on port 25", async () => {
    const mx = smtp(port("E2E_SMTP_PORT", 25), { ignoreTLS: true });
    await expect(mx.sendMail({ from: "someone@elsewhere.example", to: "victim@gmail.com", subject: "relay", text: "x" })).rejects.toThrow(/relay|554|5\d\d/i);
    await expect(mx.sendMail({ from: alice.email, to: bob.email, subject: "forged", text: "x" })).rejects.toThrow(/not owned|5\d\d/i);
  });

  it("rejects spam (GTUBE) arriving from outside", async () => {
    const gtube = "XJS*C4JDBQADN1.NSBN3*2IDNEN*GTUBE-STANDARD-ANTI-UBE-TEST-EMAIL*C.34X";
    await expect(
      smtp(port("E2E_SMTP_PORT", 25), { ignoreTLS: true }).sendMail({ from: "spammer@elsewhere.example", to: bob.email, subject: "buy now", text: gtube }),
    ).rejects.toThrow(/5\d\d|spam|reject/i);
  });

  // Only when the super admin has ClamAV switched on (admin > Services).
  it("rejects viruses (EICAR) when ClamAV is on", async (ctx) => {
    const services = await admin.req("GET", "/api/admin/services");
    const clamav = services.body.services.find((s: { name: string }) => s.name === "clamav");
    if (clamav?.status !== "running") ctx.skip();
    const eicar = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";
    await expect(
      smtp(port("E2E_SMTP_PORT", 25), { ignoreTLS: true }).sendMail({
        from: "sender@elsewhere.example",
        to: bob.email,
        subject: "invoice",
        text: "see attached",
        attachments: [{ filename: "invoice.com", content: eicar }],
      }),
    ).rejects.toThrow(/5\d\d|virus|reject/i);
  });

  it("does not expose internal ports", async () => {
    const open = (p: number) =>
      new Promise<boolean>((resolve) => {
        const s = net.connect({ host: HOST, port: p });
        s.setTimeout(2000);
        s.once("connect", () => (s.destroy(), resolve(true)));
        s.once("error", () => resolve(false));
        s.once("timeout", () => (s.destroy(), resolve(false)));
      });
    // Internal submission, MariaDB, LMTP, Dovecot SASL, rspamd controller, ManageSieve.
    for (const p of [10587, 3306, 24, 12345, 11334, 4190]) {
      expect(await open(p), `port ${p} should be closed`).toBe(false);
    }
  });
});
