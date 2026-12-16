// API test harness: a real MariaDB (TEST_DB_URL, e.g. the `mariadb`
// service in CI or `docker run mariadb`), a fresh database per test file
// with all migrations applied, and fakes for IMAP/Sieve/SMTP.
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { afterAll, beforeAll } from "vitest";
import { createApp } from "../../src/server/app";
import { loadConfig } from "../../src/server/config";
import { applyMigrations } from "../../src/server/migrate";
import { DkimStore } from "../../src/server/lib/dkim";
import { Outbox } from "../../src/server/lib/attachments";
import { RateLimiter } from "../../src/server/lib/rateLimit";
import { SettingsStore } from "../../src/server/lib/settings";
import { hashPassword } from "../../src/server/lib/passwords";
import { exec } from "../../src/server/db";
import type { Deps } from "../../src/server/deps";

export const TEST_DB_URL = process.env.TEST_DB_URL || "mysql://root:test@127.0.0.1:33306";

export class FakeSieve {
  installs: { email: string; script: string }[] = [];
  fail = false;
  async install(email: string, _name: string, script: string) {
    if (this.fail) throw new Error("sieve down");
    this.installs.push({ email, script });
  }
}

export class FakeRelay {
  sent: { envelope: { from: string; to: string[] }; raw: string }[] = [];
  fail = false;
  async relay(envelope: { from: string; to: string[] }, raw: Buffer) {
    if (this.fail) throw new Error("relay down");
    this.sent.push({ envelope, raw: raw.toString() });
  }
}

// Minimal stand-in for an IMAP session: records appends, enough for the
// send/worker paths. IMAP-heavy routes are covered by the e2e suite.
export class FakeMail {
  appended: { email: string; folder: string; raw: string }[] = [];
  closed: string[] = [];
  async withImap<T>(email: string, fn: (client: never) => Promise<T>): Promise<T> {
    const client = {
      append: async (folder: string, raw: Buffer) => {
        this.appended.push({ email, folder, raw: raw.toString() });
        return { uid: this.appended.length };
      },
    };
    return fn(client as never);
  }
  closeAll(email: string) {
    this.closed.push(email);
  }
  async resolveFolder(_c: unknown, _e: string, use: string) {
    return use;
  }
}

export interface TestEnv {
  deps: Deps;
  app: ReturnType<typeof createApp>;
  sieve: FakeSieve;
  relay: FakeRelay;
  mail: FakeMail;
  tmp: string;
}

export function setupTestEnv(): () => TestEnv {
  let env: TestEnv | undefined;
  let admin: mysql.Connection | undefined;
  const dbName = `mj_test_${crypto.randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    admin = await mysql.createConnection(TEST_DB_URL);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const db = mysql.createPool({ uri: `${TEST_DB_URL}/${dbName}`, timezone: "Z", multipleStatements: true });
    await applyMigrations(db, path.resolve("migrations"), () => {});
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "mj-test-"));
    const config = loadConfig();
    config.mailHostname = "mail.example.test";
    const settings = new SettingsStore(db);
    await settings.seedDefaults();
    await settings.update({ max_aliases_per_mailbox: 2, login_limit_per_email: 3 });
    const sieve = new FakeSieve();
    const relay = new FakeRelay();
    const mail = new FakeMail();
    const deps: Deps = {
      config,
      db,
      mail,
      sieve,
      relay,
      usage: { usageBytes: async () => 1234 },
      spam: { learn: async () => {}, stats: async () => null },
      dkim: new DkimStore(path.join(tmp, "dkim")),
      outbox: new Outbox(path.join(tmp, "outbox")),
      loginLimiter: new RateLimiter(),
      settings,
    };
    env = { deps, app: createApp(deps), sieve, relay, mail, tmp };
  });

  afterAll(async () => {
    await env?.deps.db.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
    if (env) await fs.rm(env.tmp, { recursive: true, force: true });
  });

  return () => {
    if (!env) throw new Error("test env not ready");
    return env;
  };
}

// Inserts a domain + mailbox directly (bypassing the API).
export async function seedMailbox(
  deps: Deps,
  email: string,
  password: string,
  role: "user" | "domain_admin" | "super_admin" = "user",
) {
  const domain = email.split("@")[1];
  await exec(deps.db, "INSERT IGNORE INTO domains (name, dkim_selector) VALUES (?, NULL)", [domain]);
  const res = await exec(
    deps.db,
    `INSERT INTO mailboxes (domain_id, email, password_hash, role)
     SELECT id, ?, ?, ? FROM domains WHERE name = ?`,
    [email, await hashPassword(password), role, domain],
  );
  return res.insertId;
}

// Tiny client that carries the session cookie and the CSRF header.
export class Client {
  cookie = "";
  constructor(private env: () => TestEnv) {}

  async request(method: string, url: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { "x-requested-with": "mailjustu", ...extraHeaders };
    if (this.cookie) headers.cookie = this.cookie;
    let payload: BodyInit | undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await this.env().app.request(url, { method, headers, body: payload });
    const setCookie = res.headers.get("set-cookie");
    if (setCookie) {
      const pair = setCookie.split(";")[0];
      this.cookie = pair.endsWith("=") ? "" : pair;
    }
    const text = await res.text();
    let json: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }

  get = (url: string) => this.request("GET", url);
  post = (url: string, body?: unknown) => this.request("POST", url, body);
  patch = (url: string, body?: unknown) => this.request("PATCH", url, body);
  put = (url: string, body?: unknown) => this.request("PUT", url, body);
  delete = (url: string, body?: unknown) => this.request("DELETE", url, body);

  async login(email: string, password: string) {
    const res = await this.post("/api/auth/login", { email, password });
    if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res;
  }
}
