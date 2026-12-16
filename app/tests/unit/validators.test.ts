import { describe, expect, it } from "vitest";
import {
  isValidFolderName,
  normalizeDomain,
  normalizeEmail,
  optionalPositiveInt,
  splitAddresses,
} from "../../src/server/lib/validators";

describe("normalizeEmail", () => {
  it("lowercases and splits", () => {
    expect(normalizeEmail("  Alice@Example.COM ")).toEqual({
      email: "alice@example.com",
      local: "alice",
      domain: "example.com",
    });
  });
  it.each(["", "no-at", "a@b", "a@@b.com", "a b@c.com", ".a@b.com", "a..b@c.com", "a@-bad.com", 42, null])(
    "rejects %s",
    (v) => expect(normalizeEmail(v)).toBeNull(),
  );
});

describe("normalizeDomain", () => {
  it("accepts and normalizes", () => expect(normalizeDomain("Mail.Example.com.")).toBe("mail.example.com"));
  it.each(["localhost", "exa mple.com", "-a.com", "a..com", ""])("rejects %s", (v) =>
    expect(normalizeDomain(v)).toBeNull(),
  );
});

describe("isValidFolderName", () => {
  it("accepts normal names", () => expect(isValidFolderName("Receipts 2026")).toBe(true));
  it.each(["", "  ", "a/b", "a\\b", "bad\nname", "x".repeat(201), 5])("rejects %j", (v) =>
    expect(isValidFolderName(v)).toBe(false),
  );
});

describe("splitAddresses", () => {
  it("flattens lists", () =>
    expect(splitAddresses("a@x.com, b@x.com", null, " c@x.com ,")).toEqual(["a@x.com", "b@x.com", "c@x.com"]));
});

describe("optionalPositiveInt", () => {
  it("maps empty and 0 to null", () => {
    expect(optionalPositiveInt("")).toBeNull();
    expect(optionalPositiveInt(0)).toBeNull();
    expect(optionalPositiveInt(null)).toBeNull();
  });
  it("parses numbers", () => expect(optionalPositiveInt("25")).toBe(25));
  it("rejects garbage", () => {
    expect(() => optionalPositiveInt("abc")).toThrow();
    expect(() => optionalPositiveInt(-1)).toThrow();
    expect(() => optionalPositiveInt(1.5)).toThrow();
  });
});
