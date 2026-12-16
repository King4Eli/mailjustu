import { describe, expect, it } from "vitest";
import { SETTING_DEFS, toSettings, validateSetting } from "../../src/server/lib/settings";

describe("settings", () => {
  it("falls back to defaults and maps 0 to unlimited", () => {
    const s = toSettings({ max_mailboxes_per_domain: "0", session_ttl_hours: "2" });
    expect(s.maxMailboxesPerDomain).toBeNull();
    expect(s.sessionTtlMs).toBe(2 * 3600 * 1000);
    expect(s.defaultQuotaMb).toBe(Number(SETTING_DEFS.default_quota_mb.default));
    expect(s.publicIp).toBe("");
  });

  it("validates ranges, integers and IPs", () => {
    expect(validateSetting("max_attachment_size_mb", " 30 ")).toBe("30");
    expect(() => validateSetting("max_attachment_size_mb", "0")).toThrow(/at least 1/);
    expect(() => validateSetting("message_page_size", "5000")).toThrow(/at most/);
    expect(() => validateSetting("default_quota_mb", "1.5")).toThrow(/whole number/);
    expect(validateSetting("public_ip", "")).toBe("");
    expect(validateSetting("public_ip", "198.51.100.1")).toBe("198.51.100.1");
    expect(() => validateSetting("public_ip", "::1")).toThrow(/IPv4/);
    expect(() => validateSetting("unknown", "1")).toThrow(/Unknown/);
  });

  it("every default passes its own validation", () => {
    for (const [name, def] of Object.entries(SETTING_DEFS)) expect(validateSetting(name, def.default)).toBe(def.default);
  });
});
