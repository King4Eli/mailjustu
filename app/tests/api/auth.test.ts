import { beforeAll, describe, expect, it } from "vitest";
import { Client, seedMailbox, setupTestEnv } from "./harness";
import { one } from "../../src/server/db";

const env = setupTestEnv();

describe("auth", () => {
  beforeAll(async () => {
    await seedMailbox(env().deps, "alice@example.test", "alice-password-1");
    await seedMailbox(env().deps, "bob@example.test", "bob-password-12");
  });

  it("rejects bad credentials without revealing which part was wrong", async () => {
    const c = new Client(env);
    const wrongPw = await c.post("/api/auth/login", { email: "alice@example.test", password: "nope-nope-nope" });
    const noUser = await c.post("/api/auth/login", { email: "ghost@example.test", password: "nope-nope-nope" });
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.body.error).toBe(noUser.body.error);
  });

  it("logs in with an HttpOnly, SameSite cookie and stores only the token hash", async () => {
    const c = new Client(env);
    const res = await c.login("Alice@Example.test", "alice-password-1");
    expect(res.body).toEqual({ email: "alice@example.test", role: "user", domain: "example.test" });
    const cookie = res.headers.get("set-cookie")!;
    expect(cookie).toMatch(/mj_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.body.token).toBeUndefined();

    const token = c.cookie.split("=")[1];
    const stored = await one(env().deps.db, "SELECT 1 FROM sessions WHERE token_hash = ?", [token]);
    expect(stored).toBeUndefined();

    expect((await c.get("/api/auth/me")).body.email).toBe("alice@example.test");
  });

  it("logout ends the session server-side", async () => {
    const c = new Client(env);
    await c.login("alice@example.test", "alice-password-1");
    const cookie = c.cookie;
    await c.post("/api/auth/logout");
    c.cookie = cookie; // replaying the old cookie must not work
    expect((await c.get("/api/auth/me")).status).toBe(401);
  });

  it("requires the CSRF header on state-changing requests", async () => {
    const res = await env().app.request("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "alice@example.test", password: "alice-password-1" }),
    });
    expect(res.status).toBe(403);
  });

  it("refuses cross-origin requests", async () => {
    const c = new Client(env);
    const res = await c.request(
      "POST",
      "/api/auth/login",
      { email: "alice@example.test", password: "alice-password-1" },
      { origin: "https://evil.example", host: "mail.example.test" },
    );
    expect(res.status).toBe(403);
  });

  it("rate-limits repeated failures per mailbox", async () => {
    const c = new Client(env);
    for (let i = 0; i < 3; i++) await c.post("/api/auth/login", { email: "bob@example.test", password: "wrong-wrong-1" });
    const res = await c.post("/api/auth/login", { email: "bob@example.test", password: "bob-password-12" });
    expect(res.status).toBe(429);
    env().deps.loginLimiter.clear("email:bob@example.test");
  });

  it("password change keeps this session and ends the others", async () => {
    const a = new Client(env);
    const b = new Client(env);
    await a.login("bob@example.test", "bob-password-12");
    await b.login("bob@example.test", "bob-password-12");
    expect(
      (await a.post("/api/auth/password", { currentPassword: "wrong", newPassword: "new-bob-password" })).status,
    ).toBe(400);
    expect(
      (await a.post("/api/auth/password", { currentPassword: "bob-password-12", newPassword: "short" })).status,
    ).toBe(400);
    const ok = await a.post("/api/auth/password", { currentPassword: "bob-password-12", newPassword: "new-bob-password" });
    expect(ok.status).toBe(200);
    expect((await a.get("/api/auth/me")).status).toBe(200);
    expect((await b.get("/api/auth/me")).status).toBe(401);
    await new Client(env).login("bob@example.test", "new-bob-password");
  });

  it("unknown API paths are JSON 404s", async () => {
    const res = await new Client(env).get("/api/nope");
    expect(res.status).toBe(404);
    expect(res.body.error).toBeTruthy();
  });

  it("sets security headers", async () => {
    const res = await new Client(env).get("/api/ping");
    expect(res.headers.get("content-security-policy")).toContain("script-src 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});
