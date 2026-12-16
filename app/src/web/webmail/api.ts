// Webmail API calls. Transport, errors and auth live in shared/http.ts.
import { ApiError, errorFrom, json, rawRequest, request } from "../shared/http";

export { getMe, getVersion, login, logout, onUnauthorized, type Me, type Role } from "../shared/http";

const apiFetch = request;

export interface ApiFolder {
  path: string;
  name: string;
  specialUse: string | null;
  unseen: number;
  messages: number;
}

export function getUsage(): Promise<{
  usedBytes: number | null;
  quotaMb: number | null;
}> {
  return apiFetch("/mail/usage");
}

export function getFolders(): Promise<{ folders: ApiFolder[] }> {
  return apiFetch("/mail/folders");
}

export function createFolder(name: string) {
  return apiFetch("/mail/folders", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function deleteFolder(path: string) {
  return apiFetch("/mail/folders", {
    method: "DELETE",
    body: JSON.stringify({ path }),
  });
}

export interface ApiMessage {
  uid: number;
  subject: string;
  from: { name: string; email: string };
  to: string[];
  cc?: string[];
  date: string;
  read: boolean;
  starred: boolean;
  preview?: string;
  body?: string;
  html?: string;
  remoteContentBlocked?: boolean;
  attachments?: { index: number; name: string; size: string }[];
  messageId?: string;
  inReplyTo?: string;
  references?: string[];
  threadId?: string;
}

export function getMessages(
  folder: string,
  before?: number | null,
): Promise<{
  folder: string;
  messages: ApiMessage[];
  nextBefore: number | null;
}> {
  const beforeParam = before != null ? `&before=${before}` : "";
  return apiFetch(
    `/mail/messages?folder=${encodeURIComponent(folder)}${beforeParam}`,
  );
}

// Real IMAP SEARCH (subject/from/body) across the whole folder.
export function searchMessages(
  folder: string,
  q: string,
): Promise<{ folder: string; messages: ApiMessage[] }> {
  return apiFetch(
    `/mail/messages?folder=${encodeURIComponent(folder)}&q=${encodeURIComponent(q)}`,
  );
}

export function emptyFolder(folder: string) {
  return apiFetch(`/mail/messages?folder=${encodeURIComponent(folder)}`, {
    method: "DELETE",
  });
}

// images: also load remote images (tracking pixels are blocked by default).
export function getMessage(
  uid: number,
  folder: string,
  opts: { images?: boolean } = {},
): Promise<{ message: ApiMessage }> {
  return apiFetch(
    `/mail/messages/${uid}?folder=${encodeURIComponent(folder)}${opts.images ? "&images=1" : ""}`,
  );
}

export function setFlag(
  uid: number,
  folder: string,
  flag: "starred" | "read",
  value: boolean,
) {
  return apiFetch(
    `/mail/messages/${uid}?folder=${encodeURIComponent(folder)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ flag, value }),
    },
  );
}

export function moveMessage(uid: number, folder: string, to: string) {
  return apiFetch(
    `/mail/messages/${uid}/move?folder=${encodeURIComponent(folder)}`,
    {
      method: "POST",
      body: JSON.stringify({ to }),
    },
  );
}

export function markAsSpam(uid: number, folder: string) {
  return moveMessage(uid, folder, "Junk");
}

export function markAsNotSpam(uid: number, folder: string) {
  return moveMessage(uid, folder, "Inbox");
}

async function fetchAttachment(uid: number, folder: string, index: number): Promise<Blob> {
  const res = await rawRequest(
    `/mail/messages/${uid}/attachments/${index}?folder=${encodeURIComponent(folder)}`,
  );
  if (!res.ok) throw await errorFrom(res);
  return res.blob();
}

export async function downloadAttachment(
  uid: number,
  folder: string,
  index: number,
  filename: string,
) {
  const url = URL.createObjectURL(await fetchAttachment(uid, folder, index));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export async function fetchAttachmentAsFile(
  uid: number,
  folder: string,
  index: number,
  filename: string,
): Promise<File> {
  const blob = await fetchAttachment(uid, folder, index);
  return new File([blob], filename, { type: blob.type });
}

export function deleteMessage(uid: number, folder: string) {
  return apiFetch(
    `/mail/messages/${uid}?folder=${encodeURIComponent(folder)}`,
    { method: "DELETE" },
  );
}

export interface SendMailOpts {
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  html?: string;
  from?: string;
  attachments?: File[];
  inReplyTo?: string;
  references?: string[];
}

function buildMailForm(opts: SendMailOpts): FormData {
  const form = new FormData();
  form.set("to", opts.to);
  if (opts.cc) form.set("cc", opts.cc);
  if (opts.bcc) form.set("bcc", opts.bcc);
  form.set("subject", opts.subject);
  form.set("body", opts.body);
  if (opts.html) form.set("html", opts.html);
  if (opts.from) form.set("from", opts.from);
  if (opts.inReplyTo) form.set("inReplyTo", opts.inReplyTo);
  if (opts.references && opts.references.length > 0)
    form.set("references", opts.references.join(" "));
  for (const file of opts.attachments || []) form.append("attachments", file);
  return form;
}

export function sendMail(opts: SendMailOpts) {
  return apiFetch("/mail/send", { method: "POST", body: buildMailForm(opts) });
}

// Queues instead of sending immediately -- backs both Undo Send and Send
// later. Undo Send passes a relative delay so the server computes send_at
// from its own clock; Send later passes an absolute Date since that's an
// actual wall-clock choice the user made.
export function scheduleSend(
  opts: SendMailOpts,
  when: Date | { delaySeconds: number },
): Promise<{ ok: boolean; id: number; sendAt: string }> {
  const form = buildMailForm(opts);
  if (when instanceof Date) {
    form.set("sendAt", when.toISOString());
  } else {
    form.set("delaySeconds", String(when.delaySeconds));
  }
  return apiFetch("/mail/scheduled-sends", { method: "POST", body: form });
}

export function cancelScheduledSend(id: number) {
  return apiFetch(`/mail/scheduled-sends/${id}`, { method: "DELETE" });
}

export interface ScheduledSendSummary {
  id: number;
  to_addresses: string;
  subject: string;
  send_at: string;
}

export function listScheduledSends(): Promise<{
  scheduled: ScheduledSendSummary[];
}> {
  return apiFetch("/mail/scheduled-sends");
}

export function saveDraft(opts: {
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  from?: string;
  draftUid?: number;
  draftFolder?: string;
  attachments?: File[];
}): Promise<{ ok: boolean; uid: number; folder: string }> {
  const form = new FormData();
  if (opts.to) form.set("to", opts.to);
  if (opts.cc) form.set("cc", opts.cc);
  if (opts.bcc) form.set("bcc", opts.bcc);
  form.set("subject", opts.subject || "");
  form.set("body", opts.body || "");
  if (opts.from) form.set("from", opts.from);
  if (opts.draftUid != null) form.set("draftUid", String(opts.draftUid));
  if (opts.draftFolder) form.set("draftFolder", opts.draftFolder);
  for (const file of opts.attachments || []) form.append("attachments", file);
  return apiFetch("/mail/drafts", { method: "POST", body: form });
}

export function discardDraft(uid: number, folder: string) {
  return apiFetch(`/mail/drafts/${uid}?folder=${encodeURIComponent(folder)}`, {
    method: "DELETE",
  });
}

export interface ApiAlias {
  id: number;
  source: string;
}

export function getAliases(): Promise<{ aliases: ApiAlias[] }> {
  return apiFetch("/mail/aliases");
}

export function createAlias(alias: string) {
  return apiFetch("/mail/aliases", {
    method: "POST",
    body: JSON.stringify({ alias }),
  });
}

export function deleteAlias(id: number) {
  return apiFetch(`/mail/aliases/${id}`, { method: "DELETE" });
}

export interface MailFilter {
  id: number;
  name: string;
  field: "from" | "to" | "subject";
  match_type: "contains" | "equals" | "domain";
  value: string;
  action: "move" | "delete" | "mark_read" | "star" | "allow";
  action_folder: string | null;
  position: number;
  enabled: boolean;
}

export interface MailFilterInput {
  name: string;
  field: MailFilter["field"];
  matchType: MailFilter["match_type"];
  value: string;
  action: MailFilter["action"];
  actionFolder?: string;
  enabled?: boolean;
}

// Real server-side filters, installed as a Sieve script over ManageSieve.
export function getFilters(): Promise<{ filters: MailFilter[] }> {
  return apiFetch("/mail/filters");
}

export function createFilter(
  input: MailFilterInput,
): Promise<{ ok: boolean; id: number }> {
  return apiFetch("/mail/filters", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateFilter(id: number, input: Partial<MailFilterInput>) {
  return apiFetch(`/mail/filters/${id}`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export function deleteFilter(id: number) {
  return apiFetch(`/mail/filters/${id}`, { method: "DELETE" });
}

// Signature lives on the server now, so it follows the user across devices.
export function getSettings(): Promise<{ signature: string }> {
  return apiFetch("/mail/settings");
}

export function saveSettings(settings: { signature: string }) {
  return apiFetch("/mail/settings", json("PUT", settings));
}

export { ApiError };
