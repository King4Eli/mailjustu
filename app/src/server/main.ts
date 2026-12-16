import fs from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { loadConfig } from "./config";
import { createApp } from "./app";
import { createDeps } from "./services";

const config = loadConfig();
const deps = createDeps(config);
const app = createApp(deps);

// The SPA: hashed assets cached forever, index.html never cached.
const webDir = path.relative(process.cwd(), config.webDir) || ".";
app.use(
  "/assets/*",
  serveStatic({
    root: webDir,
    onFound: (_p, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }),
);
app.use("/webmail/favicon.svg", serveStatic({ root: webDir }));
const indexHtml = (() => {
  try {
    return fs.readFileSync(path.join(config.webDir, "index.html"), "utf8");
  } catch {
    return "<!doctype html><p>Web UI not built. Run <code>npm run build:web</code>.</p>";
  }
})();
app.get("/", (c) => c.redirect("/webmail"));
app.get("*", (c) => {
  c.header("Cache-Control", "no-cache");
  return c.html(indexHtml);
});

setInterval(() => deps.loginLimiter.sweep(), 60_000).unref();

const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`mailjustu ${config.version} listening on :${info.port}`);
});

for (const sig of ["SIGTERM", "SIGINT"] as const) {
  process.on(sig, () => {
    server.close();
    void deps.db.end().finally(() => process.exit(0));
  });
}
