import { describe, expect, it } from "vitest";
import { combinedBody, combinedHtml, mergeById, toFolderInfo, withSignature } from "../../src/web/webmail/lib/messages";
import { buildInboxThreads } from "../../src/web/webmail/utils";
import type { EmailMessage } from "../../src/web/webmail/types";

const msg = (id: string, date: string, extra: Partial<EmailMessage> = {}): EmailMessage => ({
  id,
  from: { name: "A", email: "a@x.test" },
  to: [],
  subject: id,
  preview: "",
  body: "",
  date,
  read: false,
  starred: false,
  ...extra,
});

describe("compose helpers", () => {
  it("appends the signature only when set", () => {
    expect(withSignature("", "")).toBe("");
    expect(withSignature("", "-- me")).toBe("-- me");
    expect(withSignature("Hi", "-- me")).toBe("Hi\n\n-- me");
  });

  it("folds the quote into plain text and escaped HTML", () => {
    const draft = { to: "", subject: "", body: "Thanks <b>", quoteHeading: "On Mon, A wrote:", quoteBody: "> hi & bye" };
    expect(combinedBody(draft)).toBe("Thanks <b>\n\nOn Mon, A wrote:\n> hi & bye");
    const html = combinedHtml(draft)!;
    expect(html).toContain("Thanks &lt;b&gt;");
    expect(html).toContain("&gt; hi &amp; bye");
    expect(combinedHtml({ to: "", subject: "", body: "plain" })).toBeUndefined();
  });
});

describe("list helpers", () => {
  it("mergeById prefers fresh entries and sorts newest first", () => {
    const prev = [msg("1", "2026-01-01"), msg("2", "2026-01-02", { read: false })];
    const fresh = [msg("2", "2026-01-02", { read: true }), msg("3", "2026-01-03")];
    const merged = mergeById(prev, fresh);
    expect(merged.map((m) => m.id)).toEqual(["3", "2", "1"]);
    expect(merged[1].read).toBe(true);
  });

  it("labels the Junk folder as Spam", () => {
    expect(toFolderInfo({ path: "Junk", name: "Junk", specialUse: "\\Junk", unseen: 1, messages: 2 }).name).toBe("Spam");
  });

  it("threads Inbox with Sent replies, but only threads that touch the Inbox", () => {
    const inbox = [msg("i1", "2026-01-01", { threadId: "t1" }), msg("i2", "2026-01-05")];
    const sent = [msg("s1", "2026-01-02", { threadId: "t1" }), msg("s2", "2026-01-03", { threadId: "t-only-sent" })];
    const threads = buildInboxThreads(inbox, sent);
    expect(threads.map((t) => t.id)).toEqual(["i2", "s1"]);
    expect(threads[1].threadMessages?.map((m) => m.id)).toEqual(["i1", "s1"]);
  });
});
