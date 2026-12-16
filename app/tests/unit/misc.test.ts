import { describe, expect, it } from "vitest";
import { buildDnsRecords, quotedTxt } from "../../src/server/lib/dns";
import { RateLimiter } from "../../src/server/lib/rateLimit";
import { computeThreadId, normalizeReferences } from "../../src/server/lib/threading";
import { compileMessage, envelopeFor } from "../../src/server/mail/smtp";

describe("dns", () => {
  it("splits long TXT values into 255-byte chunks", () => {
    const parts = quotedTxt("a".repeat(600)).split(" ");
    expect(parts.map((p) => p.length - 2)).toEqual([255, 255, 90]);
  });

  it("includes DKIM only when a key exists", () => {
    const base = { domain: "example.com", hostname: "mail.example.com", publicIp: "1.2.3.4" };
    expect(buildDnsRecords({ ...base, dkim: null }).map((r) => r.type)).toEqual(["MX", "A", "TXT", "TXT"]);
    const withKey = buildDnsRecords({ ...base, dkim: { selector: "mail", publicKey: "KEY" } });
    expect(withKey.at(-1)).toMatchObject({ name: "mail._domainkey.example.com", value: '"v=DKIM1; k=rsa; p=KEY"' });
  });
});

describe("RateLimiter", () => {
  it("limits after max failures within the window, then resets", () => {
    let now = 0;
    const rl = new RateLimiter(() => now);
    for (let i = 0; i < 3; i++) rl.fail("k", 1000);
    expect(rl.retryAfterSeconds("k", 3)).toBe(1);
    expect(rl.retryAfterSeconds("k", 4)).toBe(0);
    now = 1001;
    expect(rl.retryAfterSeconds("k", 3)).toBe(0);
    rl.fail("k", 1000);
    rl.clear("k");
    expect(rl.retryAfterSeconds("k", 1)).toBe(0);
  });
});

describe("threading", () => {
  it("uses the root reference, then in-reply-to, then own id", () => {
    expect(computeThreadId({ messageId: "<c>", inReplyTo: "<b>", references: ["<a>", "<b>"] })).toBe("<a>");
    expect(computeThreadId({ messageId: "<c>", inReplyTo: "<b>" })).toBe("<b>");
    expect(computeThreadId({ messageId: "<c>" })).toBe("<c>");
    expect(normalizeReferences("<a> <b>")).toEqual(["<a>", "<b>"]);
  });
});

describe("compileMessage", () => {
  it("keeps Bcc out of the headers but in the envelope", async () => {
    const mail = { from: "me@example.com", to: "a@x.com", bcc: "secret@x.com", subject: "Hi", text: "Body" };
    const { raw, messageId } = await compileMessage(mail);
    const text = raw.toString();
    expect(text).toContain("To: a@x.com");
    expect(text).not.toMatch(/secret@x\.com/);
    expect(messageId).toMatch(/@example\.com>$/);
    expect(envelopeFor(mail).to).toEqual(["a@x.com", "secret@x.com"]);
  });
});
