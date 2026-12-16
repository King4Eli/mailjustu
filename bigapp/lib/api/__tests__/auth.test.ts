import { test } from "node:test";
import assert from "node:assert/strict";
import {
  isSuperAdminEmail,
  createSession,
  destroySession,
  requireSession,
  requireDomainAdmin,
  requireSuperAdmin,
  ApiAuthError,
} from "../auth.ts";

function mockReq(token?: string): Request {
  return new Request(
    "http://localhost/",
    token ? { headers: { authorization: `Bearer ${token}` } } : {},
  );
}

test("isSuperAdminEmail matches case-insensitively against a comma-separated list", () => {
  process.env.SUPER_ADMIN_EMAILS =
    "Admin@Mail.Example.com, other@mail.example.com";
  assert.equal(isSuperAdminEmail("admin@mail.example.com"), true);
  assert.equal(isSuperAdminEmail("OTHER@MAIL.EXAMPLE.COM"), true);
  assert.equal(isSuperAdminEmail("nobody@mail.example.com"), false);
});

test("isSuperAdminEmail is false when the env var is unset", () => {
  delete process.env.SUPER_ADMIN_EMAILS;
  assert.equal(isSuperAdminEmail("admin@mail.example.com"), false);
});

test("requireSession rejects a missing/unknown token and accepts a valid one", async () => {
  await assert.rejects(requireSession(mockReq()), ApiAuthError);

  const token = await createSession(
    "user@mail.example.com",
    "pw",
    "user",
    "mail.example.com",
  );
  const session = await requireSession(mockReq(token));
  assert.equal(session.email, "user@mail.example.com");
  assert.equal(session.role, "user");

  await destroySession(token);
  await assert.rejects(requireSession(mockReq(token)), ApiAuthError);
});

test("requireDomainAdmin admits domain/super roles and rejects plain users, scoping domain admins to their own domain", async () => {
  const domainToken = await createSession(
    "dadmin@mail.example.com",
    "pw",
    "domain",
    "mail.example.com",
  );
  const { adminScope: scope1 } = await requireDomainAdmin(mockReq(domainToken));
  assert.deepEqual(scope1, { role: "domain", domain: "mail.example.com" });

  const superToken = await createSession(
    "root@mail.example.com",
    "pw",
    "super",
    "mail.example.com",
  );
  const { adminScope: scope2 } = await requireDomainAdmin(mockReq(superToken));
  assert.deepEqual(scope2, { role: "super", domain: null });

  const userToken = await createSession(
    "plain@mail.example.com",
    "pw",
    "user",
    "mail.example.com",
  );
  await assert.rejects(requireDomainAdmin(mockReq(userToken)), ApiAuthError);
});

test("requireSuperAdmin rejects domain admins, only admits super", async () => {
  const domainToken = await createSession(
    "dadmin@mail.example.com",
    "pw",
    "domain",
    "mail.example.com",
  );
  await assert.rejects(requireSuperAdmin(mockReq(domainToken)), ApiAuthError);

  const superToken = await createSession(
    "root@mail.example.com",
    "pw",
    "super",
    "mail.example.com",
  );
  const session = await requireSuperAdmin(mockReq(superToken));
  assert.equal(session.role, "super");
});
