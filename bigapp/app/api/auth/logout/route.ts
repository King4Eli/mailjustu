import { NextRequest } from "next/server";
import { destroySession, requireSession } from "@/lib/api/auth";
import { closeImapConnections } from "@/lib/api/imap";
import { withApiErrors } from "@/lib/api/handler";

export async function POST(req: NextRequest) {
  return withApiErrors(async () => {
    const [, token] = (req.headers.get("authorization") || "").split(" ");
    if (!token) return Response.json({ ok: true });
    const session = await requireSession(req).catch(() => null);
    await destroySession(token);
    if (session) closeImapConnections(session.email);
    return Response.json({ ok: true });
  });
}
