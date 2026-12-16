import { describe, expect, it } from "vitest";
import { generateSieveScript, type FilterRule } from "../../src/server/mail/sieve";

const rule = (r: Partial<FilterRule>): FilterRule => ({
  id: 1,
  name: "r",
  field: "from",
  match_type: "contains",
  value: "x",
  action: "delete",
  action_folder: null,
  position: 0,
  enabled: 1,
  ...r,
});

describe("generateSieveScript", () => {
  it("emits only the extensions it uses", () => {
    expect(generateSieveScript([])).toBe('require ["fileinto"];\n');
    const s = generateSieveScript([rule({ action: "move", action_folder: "News" }), rule({ action: "star" })]);
    expect(s).toContain('require ["fileinto", "mailbox", "imap4flags"];');
  });

  it("puts allow rules first so they beat blocks", () => {
    const s = generateSieveScript([
      rule({ id: 1, name: "block", value: "spam.com", match_type: "domain" }),
      rule({ id: 2, name: "allow", value: "boss@spam.com", match_type: "equals", action: "allow" }),
    ]);
    expect(s.indexOf("# allow")).toBeLessThan(s.indexOf("# block"));
  });

  it("matches addresses, not raw headers, for exact and domain rules", () => {
    const s = generateSieveScript([
      rule({ match_type: "equals", value: "a@b.com" }),
      rule({ match_type: "domain", value: "b.com" }),
      rule({ field: "subject", match_type: "equals", value: "Hi" }),
    ]);
    expect(s).toContain('address :is "from" "a@b.com"');
    expect(s).toContain('address :domain :is "from" "b.com"');
    expect(s).toContain('header :is "subject" "Hi"');
  });

  it("skips disabled rules", () => {
    expect(generateSieveScript([rule({ enabled: 0, name: "off" })])).not.toContain("# off");
  });

  it("escapes quotes and backslashes and keeps comments on one line", () => {
    const s = generateSieveScript([rule({ name: 'evil\n} discard; #', value: 'a"b\\c' })]);
    expect(s).toContain('"a\\"b\\\\c"');
    expect(s).toContain("# evil } discard; #");
    expect(s.split("\n").filter((l) => l.trim() === "discard;")).toHaveLength(1);
  });
});
