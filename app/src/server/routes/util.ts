import type { Context } from "hono";
import type { z } from "zod";
import { badRequest } from "../lib/errors";

// Parses a JSON body against a schema; the first issue becomes a 400.
export async function parseBody<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  const raw = await c.req.json().catch(() => ({}));
  const result = schema.safeParse(raw ?? {});
  if (!result.success) throw badRequest(result.error.issues[0]?.message || "Invalid request");
  return result.data;
}

export function intParam(c: Context, name: string): number {
  const n = Number(c.req.param(name));
  if (!Number.isInteger(n) || n <= 0) throw badRequest(`Invalid ${name}`);
  return n;
}

export function folderParam(c: Context, fallback = "INBOX"): string {
  return c.req.query("folder") || fallback;
}

export function formString(form: FormData, key: string): string | null {
  const v = form.get(key);
  return typeof v === "string" ? v : null;
}
