import { simpleParser, type ParsedMail, type Attachment } from "mailparser";
import type { FetchMessageObject } from "imapflow";
import { computeThreadId, normalizeReferences } from "../lib/threading";

export function cleanPreview(text: string | undefined): string {
  if (!text) return "";
  return text.replace(/\s+/g, " ").trim().slice(0, 160);
}

// Index must match the position in the raw parsed.attachments array: the
// download endpoint re-parses and indexes into that same array, so filter
// out inline images after numbering, not before.
export function listAttachments(attachments: Attachment[] = []) {
  return attachments
    .map((a, index) => ({
      index,
      name: a.filename || "attachment",
      size: `${Math.ceil(a.size / 1024)} KB`,
      inline: Boolean(a.cid && a.related),
    }))
    .filter((a) => !a.inline)
    .map(({ index, name, size }) => ({ index, name, size }));
}

function sender(msg: FetchMessageObject) {
  const from = msg.envelope?.from?.[0];
  return from
    ? { name: from.name || from.address || "", email: from.address || "" }
    : { name: "Unknown", email: "" };
}

function threadFields(parsed: ParsedMail) {
  const messageId = parsed.messageId;
  const inReplyTo = parsed.inReplyTo;
  const references = normalizeReferences(parsed.references);
  return {
    messageId,
    inReplyTo,
    references,
    threadId: computeThreadId({ messageId, inReplyTo, references }),
  };
}

export async function parseMessageSummary(msg: FetchMessageObject) {
  const parsed = await simpleParser(msg.source!);
  const envelope = msg.envelope!;
  return {
    uid: msg.uid,
    subject: envelope.subject || "(no subject)",
    from: sender(msg),
    to: (envelope.to || []).map((t) => t.address || ""),
    cc: (envelope.cc || []).map((t) => t.address || ""),
    date: new Date(msg.internalDate || envelope.date || Date.now()).toISOString(),
    read: msg.flags!.has("\\Seen"),
    starred: msg.flags!.has("\\Flagged"),
    preview: cleanPreview(parsed.text),
    ...threadFields(parsed),
    attachments: listAttachments(parsed.attachments),
  };
}

export async function parseMessageDetail(
  msg: FetchMessageObject,
  renderHtml: (html: string, parsed: ParsedMail) => { html: string; remoteContentBlocked: boolean },
  toText: (html: string) => string,
) {
  const parsed = await simpleParser(msg.source!);
  const envelope = msg.envelope!;
  const rendered = parsed.html ? renderHtml(parsed.html, parsed) : null;
  return {
    uid: msg.uid,
    subject: envelope.subject || "(no subject)",
    from: sender(msg),
    to: (envelope.to || []).map((t) => t.address || ""),
    cc: (envelope.cc || []).map((t) => t.address || ""),
    date: new Date(envelope.date || msg.internalDate || Date.now()).toISOString(),
    read: true,
    starred: msg.flags!.has("\\Flagged"),
    body: parsed.text || (parsed.html ? toText(parsed.html) : ""),
    html: rendered?.html,
    remoteContentBlocked: rendered?.remoteContentBlocked ?? false,
    ...threadFields(parsed),
    attachments: listAttachments(parsed.attachments),
  };
}

export const SUMMARY_FETCH_QUERY = {
  envelope: true,
  flags: true,
  uid: true,
  internalDate: true,
  source: true,
} as const;
