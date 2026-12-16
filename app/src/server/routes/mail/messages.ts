import { Hono } from "hono";
import { simpleParser } from "mailparser";
import { z } from "zod";
import { requireUser, type AppEnv } from "../../auth/middleware";
import { badRequest, notFound } from "../../lib/errors";
import { htmlToText, renderSafeHtml } from "../../mail/html";
import { parseMessageDetail, parseMessageSummary, SUMMARY_FETCH_QUERY } from "../../mail/parsing";
import { folderParam, intParam, parseBody } from "../util";

export const messageRoutes = new Hono<AppEnv>()
  .use(requireUser)

  // A page of a folder (newest first, sequence-number cursor `before`), or
  // with ?q= a server-side IMAP SEARCH across the whole folder.
  .get("/", async (c) => {
    const { mail, settings } = c.get("deps");
    const limits = await settings.get();
    const { email } = c.get("user");
    const folder = folderParam(c);
    const q = c.req.query("q")?.trim() || null;
    const beforeRaw = c.req.query("before");
    const before = beforeRaw ? Number(beforeRaw) : null;

    const result = await mail.withImap(email, async (client) => {
      const box = await client.mailboxOpen(folder);
      if (box.exists === 0) return { messages: [], nextBefore: null };

      let range: string | number[];
      let byUid = false;
      let nextBefore: number | null = null;
      if (q) {
        const uids = await client.search({ or: [{ subject: q }, { from: q }, { body: q }] }, { uid: true });
        if (!uids || uids.length === 0) return { messages: [], nextBefore: null };
        range = uids.slice(-limits.searchResults);
        byUid = true;
      } else {
        const to = before != null ? before - 1 : box.exists;
        if (to < 1) return { messages: [], nextBefore: null };
        const from = Math.max(1, to - limits.messagePageSize + 1);
        nextBefore = from > 1 ? from : null;
        range = `${from}:${to}`;
      }
      const out = [];
      for await (const msg of client.fetch(range, SUMMARY_FETCH_QUERY, byUid ? { uid: true } : undefined)) {
        out.push(await parseMessageSummary(msg));
      }
      return { messages: out.reverse(), nextBefore };
    });
    return c.json({ folder, ...result });
  })

  // Permanently empties Trash or Spam (only those).
  .delete("/", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folder = c.req.query("folder");
    if (!folder) throw badRequest("folder is required");
    await mail.withImap(email, async (client) => {
      const trash = await mail.resolveFolder(client, email, "Trash");
      const junk = await mail.resolveFolder(client, email, "Junk");
      if (folder !== trash && folder !== junk) throw badRequest("Only Trash or Spam can be emptied");
      await client.mailboxOpen(folder);
      await client.messageDelete("1:*");
    });
    return c.json({ ok: true });
  })

  .get("/:uid", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folder = folderParam(c);
    const uid = intParam(c, "uid");
    const allowRemote = c.req.query("images") === "1";
    const message = await mail.withImap(email, async (client) => {
      await client.mailboxOpen(folder);
      const msg = await client.fetchOne(String(uid), { envelope: true, flags: true, source: true, uid: true }, { uid: true });
      if (!msg) return null;
      await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true }).catch(() => {});
      return parseMessageDetail(
        msg,
        (html, parsed) => renderSafeHtml(html, parsed.attachments || [], { allowRemote }),
        htmlToText,
      );
    });
    if (!message) throw notFound("Message not found");
    return c.json({ message });
  })

  .patch("/:uid", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folder = folderParam(c);
    const uid = intParam(c, "uid");
    const { flag, value } = await parseBody(
      c,
      z.object({ flag: z.enum(["starred", "read"], { message: 'flag must be "starred" or "read"' }), value: z.boolean() }),
    );
    const imapFlag = flag === "starred" ? "\\Flagged" : "\\Seen";
    await mail.withImap(email, async (client) => {
      await client.mailboxOpen(folder);
      if (value) await client.messageFlagsAdd(String(uid), [imapFlag], { uid: true });
      else await client.messageFlagsRemove(String(uid), [imapFlag], { uid: true });
    });
    return c.json({ ok: true });
  })

  // Moves to Trash; deletes for good if already in Trash.
  .delete("/:uid", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folder = folderParam(c);
    const uid = intParam(c, "uid");
    await mail.withImap(email, async (client) => {
      const trash = await mail.resolveFolder(client, email, "Trash");
      await client.mailboxOpen(folder);
      if (folder === trash) await client.messageDelete(String(uid), { uid: true });
      else await client.messageMove(String(uid), trash, { uid: true });
    });
    return c.json({ ok: true });
  })

  // `to` is a SPECIAL-USE name (Archive, Trash, Junk, Inbox) or a folder path.
  // Moving into or out of Junk trains the spam filter.
  .post("/:uid/move", async (c) => {
    const { mail, spam } = c.get("deps");
    const { email } = c.get("user");
    const folder = folderParam(c);
    const uid = intParam(c, "uid");
    const { to } = await parseBody(c, z.object({ to: z.string().min(1, "to is required") }));
    await mail.withImap(email, async (client) => {
      await client.mailboxOpen(folder);
      const target = await mail.resolveFolder(client, email, to);
      const junk = await mail.resolveFolder(client, email, "Junk");
      const isSpam = target === junk;
      const isHam = !isSpam && folder === junk;
      if (isSpam || isHam) {
        const msg = await client.fetchOne(String(uid), { source: true }, { uid: true }).catch(() => null);
        if (msg && msg.source) void spam.learn(msg.source, isSpam);
      }
      await client.messageMove(String(uid), target, { uid: true });
    });
    return c.json({ ok: true });
  })

  .get("/:uid/attachments/:index", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folder = folderParam(c);
    const uid = intParam(c, "uid");
    const index = Number(c.req.param("index"));
    if (!Number.isInteger(index) || index < 0) throw badRequest("Invalid index");
    const attachment = await mail.withImap(email, async (client) => {
      await client.mailboxOpen(folder);
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) return null;
      const parsed = await simpleParser(msg.source);
      return parsed.attachments?.[index] ?? null;
    });
    if (!attachment) throw notFound("Attachment not found");
    const filename = (attachment.filename || "attachment").replace(/["\r\n\\]/g, "");
    return new Response(new Uint8Array(attachment.content), {
      headers: {
        // Never let an attachment render as a page on our origin.
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
