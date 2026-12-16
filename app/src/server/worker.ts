// Background process (its own container, same image): delivers queued
// sends and purges expired sessions. Runs separately from the web server
// so a slow SMTP relay never blocks requests, and restarts independently.
import { loadConfig } from "./config";
import { createDeps } from "./services";
import { all, exec } from "./db";
import { purgeExpiredSessions } from "./auth/sessions";
import { sendAndFile } from "./routes/mail/compose";
import type { Deps } from "./deps";

interface DueRow {
  id: number;
  email: string;
  from_address: string;
  to_addresses: string;
  cc_addresses: string | null;
  bcc_addresses: string | null;
  subject: string;
  body: string;
  html: string | null;
  in_reply_to: string | null;
  message_references: string | null;
  attempts: number;
}

// A send stuck in 'sending' this long means a worker died mid-send. It
// goes back to pending: at-least-once delivery, since a duplicate beats
// silently losing the mail.
const STALE_SENDING_MINUTES = 10;

export async function processDueSends(deps: Deps, now = new Date()) {
  const { db } = deps;
  await exec(
    db,
    `UPDATE scheduled_sends SET status = 'pending', locked_at = NULL
     WHERE status = 'sending' AND locked_at < NOW() - INTERVAL ${STALE_SENDING_MINUTES} MINUTE`,
  );
  const due = await all<DueRow>(
    db,
    `SELECT s.id, m.email, s.from_address, s.to_addresses, s.cc_addresses, s.bcc_addresses,
            s.subject, s.body, s.html, s.in_reply_to, s.message_references, s.attempts
     FROM scheduled_sends s JOIN mailboxes m ON m.id = s.mailbox_id
     WHERE s.status = 'pending' AND s.send_at <= ?
     ORDER BY s.send_at LIMIT 20`,
    [now],
  );
  let sent = 0;
  for (const row of due) {
    // Atomic claim: a second worker (or overlapping tick) skips this row.
    const claim = await exec(
      db,
      "UPDATE scheduled_sends SET status = 'sending', locked_at = NOW() WHERE id = ? AND status = 'pending'",
      [row.id],
    );
    if (claim.affectedRows === 0) continue;
    const files = await all<{ filename: string; content_type: string; storage_key: string }>(
      db,
      "SELECT filename, content_type, storage_key FROM scheduled_send_attachments WHERE scheduled_send_id = ?",
      [row.id],
    );
    try {
      const attachments = await Promise.all(
        files.map(async (f) => ({
          filename: f.filename,
          contentType: f.content_type,
          content: await deps.outbox.get(f.storage_key),
        })),
      );
      await sendAndFile(deps, row.email, {
        from: row.from_address,
        to: row.to_addresses,
        cc: row.cc_addresses || undefined,
        bcc: row.bcc_addresses || undefined,
        subject: row.subject,
        text: row.body,
        html: row.html || undefined,
        attachments,
        inReplyTo: row.in_reply_to || undefined,
        references: row.message_references?.split(/\s+/).filter(Boolean),
      });
      await exec(
        db,
        "UPDATE scheduled_sends SET status = 'sent', sent_at = NOW(), locked_at = NULL, last_error = NULL WHERE id = ?",
        [row.id],
      );
      await deps.outbox.remove(files.map((f) => f.storage_key));
      await exec(db, "DELETE FROM scheduled_send_attachments WHERE scheduled_send_id = ?", [row.id]);
      sent++;
    } catch (err) {
      const attempts = row.attempts + 1;
      const final = attempts >= deps.config.worker.maxAttempts;
      // Backoff: 1, 2, 4, 8... minutes.
      const retryAt = new Date(Date.now() + 60_000 * 2 ** (attempts - 1));
      await exec(
        db,
        `UPDATE scheduled_sends SET status = ?, attempts = ?, send_at = ?, locked_at = NULL, last_error = ?
         WHERE id = ?`,
        [final ? "failed" : "pending", attempts, final ? now : retryAt, String((err as Error)?.message ?? err).slice(0, 2000), row.id],
      );
      console.error(`scheduled send ${row.id} failed (attempt ${attempts})`, err);
    }
  }
  return sent;
}

async function main() {
  const config = loadConfig();
  const deps = createDeps(config);
  let stopping = false;
  let lastCleanup = 0;
  console.log("worker started");
  for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => (stopping = true));

  while (!stopping) {
    try {
      await processDueSends(deps);
      if (Date.now() - lastCleanup > 10 * 60_000) {
        await purgeExpiredSessions(deps.db);
        lastCleanup = Date.now();
      }
      await exec(
        deps.db,
        "INSERT INTO heartbeats (name, seen_at) VALUES ('worker', NOW()) ON DUPLICATE KEY UPDATE seen_at = NOW()",
      );
    } catch (err) {
      console.error("worker tick failed", err);
    }
    await new Promise((r) => setTimeout(r, config.worker.pollMs));
  }
  await deps.db.end();
  process.exit(0);
}

if (process.argv[1] && /worker\.(ts|js|mjs)$/.test(process.argv[1])) {
  void main();
}
