import { describe, expect, it } from "vitest";
import { hashPassword, passwordProblem, verifyPassword } from "../../src/server/lib/passwords";

describe("passwords", () => {
  it("hashes in Dovecot BLF-CRYPT format and verifies", async () => {
    const hash = await hashPassword("correct horse battery");
    expect(hash).toMatch(/^\{BLF-CRYPT\}\$2[ab]\$12\$/);
    expect(await verifyPassword("correct horse battery", hash)).toBe(true);
    expect(await verifyPassword("wrong", hash)).toBe(false);
  });

  it("accepts hashes Dovecot itself wrote ($2y$)", async () => {
    const hash = (await hashPassword("s3cret-password")).replace("$2b$", "$2y$");
    expect(await verifyPassword("s3cret-password", hash)).toBe(true);
  });

  it("rejects unknown schemes", async () => {
    expect(await verifyPassword("x", "{PLAIN}x")).toBe(false);
  });

  it("enforces a minimum length", () => {
    expect(passwordProblem("short")).toMatch(/at least/);
    expect(passwordProblem("long enough pw")).toBeNull();
    expect(passwordProblem(undefined)).toMatch(/required/);
  });
});
