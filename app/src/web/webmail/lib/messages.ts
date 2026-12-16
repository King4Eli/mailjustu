// Pure helpers for the webmail: API <-> view-model mapping and compose
// body assembly. No React, so they're easy to test and reuse.
import type { ApiFolder, ApiMessage } from "../api";
import type { ComposeDraft } from "../components/ComposeModal";
import type { EmailMessage, FolderInfo } from "../types";

export function toEmailMessage(m: ApiMessage, sourceFolder?: string): EmailMessage {
  return {
    id: String(m.uid),
    from: m.from,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    preview: m.preview || "",
    body: m.body || "",
    html: m.html,
    remoteContentBlocked: m.remoteContentBlocked,
    date: m.date,
    read: m.read,
    starred: m.starred,
    attachments: m.attachments,
    sourceFolder,
    messageId: m.messageId,
    inReplyTo: m.inReplyTo,
    references: m.references,
    threadId: m.threadId,
  };
}

// Folds a fresh page into what's on screen -- fresh entries win, older stay.
export function mergeById(
  prev: EmailMessage[],
  fresh: EmailMessage[],
): EmailMessage[] {
  const freshIds = new Set(fresh.map((m) => m.id));
  const keep = prev.filter((m) => !freshIds.has(m.id));
  return [...fresh, ...keep].sort(
    (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
  );
}

export function toFolderInfo(f: ApiFolder): FolderInfo {
  const name = f.specialUse === "\\Junk" ? "Spam" : f.name;
  return {
    id: f.path,
    name,
    icon: f.specialUse || "inbox",
    unseen: f.unseen,
    messages: f.messages,
  };
}

// Folds the quoted block back into `body` for IMAP/SMTP.
export function combinedBody(draft: ComposeDraft): string {
  return draft.quoteBody
    ? `${draft.body.trim()}\n\n${draft.quoteHeading ? `${draft.quoteHeading}\n` : ""}${draft.quoteBody}`
    : draft.body;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// HTML counterpart to combinedBody. Undefined if there's nothing to add.
export function combinedHtml(draft: ComposeDraft): string | undefined {
  const hasRichContent = Boolean(draft.html?.trim());
  if (!hasRichContent && !draft.quoteBody) return undefined;
  const bodyHtml = hasRichContent
    ? draft.html
    : `<div>${escapeHtml(draft.body).replace(/\n/g, "<br>")}</div>`;
  const quoteHtml = draft.quoteBody
    ? `<blockquote style="border-left:2px solid #ccc;margin:1em 0 0;padding-left:1em;color:#666;">${
        draft.quoteHeading ? `<p>${escapeHtml(draft.quoteHeading)}</p>` : ""
      }<div>${escapeHtml(draft.quoteBody).replace(/\n/g, "<br>")}</div></blockquote>`
    : "";
  return `${bodyHtml}${quoteHtml}`;
}

// Appended to a fresh draft's body, if configured.
export function withSignature(body: string, sig: string): string {
  if (!sig) return body;
  return body ? `${body}\n\n${sig}` : sig;
}

