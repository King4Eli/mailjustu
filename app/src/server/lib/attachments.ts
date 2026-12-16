import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { badRequest } from "./errors";

export interface ParsedAttachment {
  filename: string;
  content: Buffer;
  contentType: string;
}

export async function parseFormAttachments(
  form: FormData,
  limits: { maxAttachments: number; maxAttachmentMb: number },
): Promise<ParsedAttachment[]> {
  const files = form.getAll("attachments").filter((f): f is File => f instanceof File);
  if (files.length > limits.maxAttachments)
    throw badRequest(`Too many attachments (max ${limits.maxAttachments}).`);
  const maxBytes = limits.maxAttachmentMb * 1024 * 1024;
  if (files.some((f) => f.size > maxBytes))
    throw badRequest(`Attachment too large (max ${limits.maxAttachmentMb} MB per file).`);
  return Promise.all(
    files.map(async (f) => ({
      filename: f.name || "attachment",
      content: Buffer.from(await f.arrayBuffer()),
      contentType: f.type || "application/octet-stream",
    })),
  );
}

// Attachments of queued sends, on disk (DATA_DIR/outbox) instead of BLOBs.
export class Outbox {
  constructor(private dir: string) {}

  async put(content: Buffer): Promise<string> {
    const key = crypto.randomUUID();
    await fs.mkdir(this.dir, { recursive: true });
    await fs.writeFile(path.join(this.dir, key), content, { mode: 0o600 });
    return key;
  }

  async get(key: string): Promise<Buffer> {
    if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error("bad storage key");
    return fs.readFile(path.join(this.dir, key));
  }

  async remove(keys: string[]) {
    await Promise.all(
      keys.filter((k) => /^[0-9a-f-]{36}$/.test(k)).map((k) => fs.rm(path.join(this.dir, k), { force: true })),
    );
  }
}
