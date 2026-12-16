import { Hono } from "hono";
import type { Context } from "hono";
import { requireUser, type AppEnv } from "../../auth/middleware";
import { exec, one, all } from "../../db";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { parseFormAttachments, type ParsedAttachment } from "../../lib/attachments";
import { compileMessage, envelopeFor, type OutgoingMail } from "../../mail/smtp";
import { splitAddresses } from "../../lib/validators";
import { formString, intParam } from "../util";
import type { Deps } from "../../deps";
import type { SessionUser } from "../../auth/sessions";

// The From address must be the mailbox itself or one of its aliases.
export async function resolveFromAddress(
  deps: Deps,
  user: SessionUser,
  requested: string | null,
  opts: { strict: boolean },
): Promise<string> {
  const from = requested?.trim().toLowerCase();
  if (!from || from === user.email) return user.email;
  const owned = await one(deps.db, "SELECT 1 FROM aliases WHERE source = ? AND mailbox_id = ?", [
    from,
    user.mailboxId,
  ]);
  if (owned) return from;
  if (opts.strict) throw forbidden("You can only send from your own address or an alias you own");
  return user.email;
}

interface ComposeForm {
  to: string;
  cc: string | null;
  bcc: string | null;
  subject: string;
  body: string;
  html: string | null;
  from: string | null;
  inReplyTo: string | null;
  references: string[];
  attachments: ParsedAttachment[];
  form: FormData;
}

async function readComposeForm(c: Context<AppEnv>, deps: Deps): Promise<ComposeForm> {
  const form = await c.req.formData().catch(() => {
    throw badRequest("Expected multipart form data");
  });
  return {
    to: formString(form, "to") || "",
    cc: formString(form, "cc"),
    bcc: formString(form, "bcc"),
    subject: formString(form, "subject") || "",
    body: formString(form, "body") || "",
    html: formString(form, "html"),
    from: formString(form, "from"),
    inReplyTo: formString(form, "inReplyTo"),
    references: (formString(form, "references") || "").split(/\s+/).filter(Boolean),
    attachments: await parseFormAttachments(form, await deps.settings.get()),
    form,
  };
}

function validateForSending(f: ComposeForm) {
  if (splitAddresses(f.to, f.cc, f.bcc).length === 0) throw badRequest("Add at least one recipient");
  if (!f.subject.trim() && !f.body.trim() && f.attachments.length === 0)
    throw badRequest("Message is empty -- add a subject, body, or attachment before sending");
}

function toOutgoing(f: ComposeForm, from: string): OutgoingMail {
  return {
    from,
    to: f.to,
    cc: f.cc || undefined,
    bcc: f.bcc || undefined,
    subject: f.subject || "(no subject)",
    text: f.body,
    html: f.html || undefined,
    attachments: f.attachments,
    inReplyTo: f.inReplyTo || undefined,
    references: f.references,
  };
}

// Relays a message and files a copy in the sender's Sent folder.
export async function sendAndFile(deps: Deps, mailboxEmail: string, mail: OutgoingMail) {
  const { raw, messageId } = await compileMessage(mail);
  await deps.relay.relay(envelopeFor(mail), raw);
  await deps.mail
    .withImap(mailboxEmail, async (client) => {
      const sent = await deps.mail.resolveFolder(client, mailboxEmail, "Sent");
      await client.append(sent, raw, ["\\Seen"]);
    })
    .catch((err) => console.error("Sent copy failed for", mailboxEmail, err));
  return messageId;
}

export const composeRoutes = new Hono<AppEnv>()
  .use(requireUser)

  .post("/send", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const f = await readComposeForm(c, deps);
    validateForSending(f);
    const from = await resolveFromAddress(deps, user, f.from, { strict: true });
    const messageId = await sendAndFile(deps, user.email, toOutgoing(f, from));
    return c.json({ ok: true, messageId });
  })

  // Saves (or replaces) a draft in the Drafts folder.
  .post("/drafts", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const f = await readComposeForm(c, deps);
    const from = await resolveFromAddress(deps, user, f.from, { strict: false });
    const draftUid = Number(formString(f.form, "draftUid")) || null;
    const draftFolder = formString(f.form, "draftFolder");
    const { raw } = await compileMessage(toOutgoing(f, from));
    const result = await deps.mail.withImap(user.email, async (client) => {
      const drafts = await deps.mail.resolveFolder(client, user.email, "Drafts");
      const appended = await client.append(drafts, raw, ["\\Draft", "\\Seen"]);
      if (!appended) throw new Error("Failed to save draft");
      if (draftUid && draftFolder) {
        await client.mailboxOpen(draftFolder);
        await client.messageDelete(String(draftUid), { uid: true }).catch(() => {});
      }
      return { uid: appended.uid, folder: drafts };
    });
    return c.json({ ok: true, ...result });
  })

  .delete("/drafts/:uid", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const uid = intParam(c, "uid");
    await deps.mail.withImap(user.email, async (client) => {
      const drafts = await deps.mail.resolveFolder(client, user.email, "Drafts");
      const folder = c.req.query("folder") || drafts;
      if (folder !== drafts) throw badRequest("Not a draft");
      await client.mailboxOpen(folder);
      await client.messageDelete(String(uid), { uid: true });
    });
    return c.json({ ok: true });
  })

  .get("/scheduled-sends", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const scheduled = await all(
      deps.db,
      `SELECT id, to_addresses, subject, send_at, status FROM scheduled_sends
       WHERE mailbox_id = ? AND status IN ('pending', 'sending') ORDER BY send_at`,
      [user.mailboxId],
    );
    return c.json({ scheduled });
  })

  // Same form as /send plus either delaySeconds (Undo Send, computed on the
  // server's clock) or sendAt (Send later, an absolute time).
  .post("/scheduled-sends", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const f = await readComposeForm(c, deps);
    validateForSending(f);
    const from = await resolveFromAddress(deps, user, f.from, { strict: true });

    let sendAt: Date;
    const delayRaw = formString(f.form, "delaySeconds");
    if (delayRaw != null) {
      const delay = Number(delayRaw);
      if (!Number.isFinite(delay) || delay < 0 || delay > 300) throw badRequest("delaySeconds is invalid");
      sendAt = new Date(Date.now() + delay * 1000);
    } else {
      sendAt = new Date(formString(f.form, "sendAt") || "");
      if (Number.isNaN(sendAt.getTime())) throw badRequest("sendAt is not a valid date");
      if (sendAt.getTime() > Date.now() + 366 * 24 * 3600 * 1000)
        throw badRequest("sendAt is too far in the future");
    }

    const { insertId: id } = await exec(
      deps.db,
      `INSERT INTO scheduled_sends
        (mailbox_id, from_address, to_addresses, cc_addresses, bcc_addresses,
         subject, body, html, in_reply_to, message_references, send_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        user.mailboxId,
        from,
        f.to,
        f.cc || null,
        f.bcc || null,
        f.subject || "(no subject)",
        f.body,
        f.html || null,
        f.inReplyTo || null,
        f.references.join(" ") || null,
        sendAt,
      ],
    );
    for (const a of f.attachments) {
      const key = await deps.outbox.put(a.content);
      await exec(
        deps.db,
        `INSERT INTO scheduled_send_attachments (scheduled_send_id, filename, content_type, size_bytes, storage_key)
         VALUES (?, ?, ?, ?, ?)`,
        [id, a.filename, a.contentType, a.content.length, key],
      );
    }
    return c.json({ ok: true, id, sendAt: sendAt.toISOString() }, 201);
  })

  // Cancels a send that hasn't started. Scoped to 'pending' so it can't race the worker.
  .delete("/scheduled-sends/:id", async (c) => {
    const deps = c.get("deps");
    const user = c.get("user");
    const id = intParam(c, "id");
    const { affectedRows } = await exec(
      deps.db,
      "UPDATE scheduled_sends SET status = 'canceled' WHERE id = ? AND mailbox_id = ? AND status = 'pending'",
      [id, user.mailboxId],
    );
    if (affectedRows === 0) throw notFound("Not found, already sent, or already canceled");
    const files = await all<{ storage_key: string }>(
      deps.db,
      "SELECT storage_key FROM scheduled_send_attachments WHERE scheduled_send_id = ?",
      [id],
    );
    await deps.outbox.remove(files.map((f) => f.storage_key));
    await exec(deps.db, "DELETE FROM scheduled_send_attachments WHERE scheduled_send_id = ?", [id]);
    return c.json({ ok: true });
  });
