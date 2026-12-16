import { Hono } from "hono";
import { z } from "zod";
import { requireUser, type AppEnv } from "../../auth/middleware";
import { badRequest, conflict } from "../../lib/errors";
import { isValidFolderName } from "../../lib/validators";
import { parseBody } from "../util";

export const folderRoutes = new Hono<AppEnv>()
  .use(requireUser)

  .get("/", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const folders = await mail.withImap(email, async (client) => {
      const list = await client.list({ statusQuery: { unseen: true, messages: true } });
      return list
        .filter((box) => !box.flags?.has("\\Noselect"))
        .map((box) => ({
          path: box.path,
          name: box.name,
          specialUse: box.specialUse || null,
          unseen: box.status?.unseen ?? 0,
          messages: box.status?.messages ?? 0,
        }));
    });
    return c.json({ folders });
  })

  .post("/", async (c) => {
    const { mail, settings } = c.get("deps");
    const { email } = c.get("user");
    const { name } = await parseBody(c, z.object({ name: z.unknown() }));
    if (!isValidFolderName(name)) throw badRequest("Folder name is required and cannot contain / or \\");
    const max = (await settings.get()).maxFoldersPerMailbox;
    await mail.withImap(email, async (client) => {
      if (max) {
        const custom = (await client.list()).filter((box) => !box.specialUse && box.path !== "INBOX");
        if (custom.length >= max)
          throw conflict(`You're at the limit of ${max} custom folders. Delete one before creating another.`);
      }
      await client.mailboxCreate(name);
    });
    return c.json({ ok: true, path: name }, 201);
  })

  .delete("/", async (c) => {
    const { mail } = c.get("deps");
    const { email } = c.get("user");
    const { path } = await parseBody(c, z.object({ path: z.string().min(1, "path is required") }));
    await mail.withImap(email, async (client) => {
      const box = (await client.list()).find((b) => b.path === path);
      if (!box) throw badRequest("No such folder");
      if (box.specialUse || path === "INBOX") throw badRequest("System folders can't be deleted");
      const status = await client.status(path, { messages: true });
      if (status.messages && status.messages > 0)
        throw conflict(
          `"${path}" isn't empty (${status.messages} message${status.messages === 1 ? "" : "s"}). Move or delete its messages first.`,
        );
      await client.mailboxDelete(path);
    });
    return c.json({ ok: true });
  });
