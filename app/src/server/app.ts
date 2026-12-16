import { Hono } from "hono";
import { csrf, type AppEnv } from "./auth/middleware";
import { HttpError, isServiceUnavailable } from "./lib/errors";
import { authRoutes } from "./routes/auth";
import { messageRoutes } from "./routes/mail/messages";
import { folderRoutes } from "./routes/mail/folders";
import { composeRoutes } from "./routes/mail/compose";
import { aliasRoutes, filterRoutes, settingsRoutes } from "./routes/mail/account";
import { domainRoutes } from "./routes/admin/domains";
import { mailboxRoutes } from "./routes/admin/mailboxes";
import { systemRoutes } from "./routes/admin/system";
import type { Deps } from "./deps";

// Content-Security-Policy for every response. Mail HTML is rendered in a
// srcdoc iframe, which inherits this policy: no scripts can run in it, and
// remote images load only after the user clicks "Show images" (the server
// strips them otherwise, see mail/html.ts).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "base-uri 'none'",
  "object-src 'none'",
].join("; ");

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    await next();
    c.header("Content-Security-Policy", CSP);
    c.header("X-Content-Type-Options", "nosniff");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    c.header("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  });

  app.use("/api/*", csrf);
  app.use("/api/*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
  });

  // Public: what the sign-in pages show before anyone is authenticated.
  app.get("/api/ping", (c) =>
    c.json({ ok: true, version: deps.config.version, hostname: deps.config.mailHostname }),
  );
  app.get("/healthz", (c) => c.text("ok"));

  app.route("/api/auth", authRoutes);
  app.route("/api/mail/messages", messageRoutes);
  app.route("/api/mail/folders", folderRoutes);
  app.route("/api/mail", composeRoutes);
  app.route("/api/mail/aliases", aliasRoutes);
  app.route("/api/mail/filters", filterRoutes);
  app.route("/api/mail", settingsRoutes);
  app.route("/api/admin/domains", domainRoutes);
  app.route("/api/admin/mailboxes", mailboxRoutes);
  app.route("/api/admin", systemRoutes);

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  app.onError((err, c) => {
    if (err instanceof HttpError) return c.json({ error: err.message }, err.status as 400);
    console.error(`${c.req.method} ${c.req.path}`, err);
    if (isServiceUnavailable(err))
      return c.json({ error: "A backend service is temporarily unavailable. Please try again shortly." }, 503);
    return c.json({ error: "Something went wrong on the server." }, 500);
  });

  return app;
}
