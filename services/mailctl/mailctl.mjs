// mailctl: the only container with access to the Docker socket. It turns
// the super admin's on/off choices (table optional_services, written by
// the app) into running or removed containers, using the project's own
// compose.yaml, and reports status back. It can only act on the services
// listed in reconcile.mjs.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import mysql from "mysql2/promise";
import { SERVICES, decide, parsePs } from "./reconcile.mjs";

const run = promisify(execFile);
const PROJECT_DIR = process.env.PROJECT_DIR || "/project";
const PROJECT = process.env.COMPOSE_PROJECT_NAME || "mailjustu";
const DYNAMIC_DIR = process.env.RSPAMD_DYNAMIC_DIR || "/rspamd-dynamic";
const INTERVAL_MS = Number(process.env.MAILCTL_INTERVAL_SECONDS || 5) * 1000;

const db = mysql.createPool({
  host: process.env.DB_HOST || "db",
  user: process.env.DB_USER || "mailjustu",
  database: process.env.DB_NAME || "mailjustu",
  password: (await fs.readFile("/secrets/db_password", "utf8")).trim(),
  connectionLimit: 2,
});

function compose(args, extraProfiles = []) {
  const base = ["compose", "--project-directory", PROJECT_DIR, "-p", PROJECT];
  for (const p of extraProfiles) base.push("--profile", p);
  return run("docker", [...base, ...args], { maxBuffer: 10 * 1024 * 1024, timeout: 15 * 60_000 });
}

async function setStatus(name, status, detail = null) {
  await db.query("UPDATE optional_services SET status = ?, detail = ? WHERE name = ?", [status, detail, name]);
}

// Writes or removes the rspamd snippet; returns true if anything changed.
async function syncRspamdConfig(def, wanted) {
  const file = path.join(DYNAMIC_DIR, def.rspamdFile);
  const current = await fs.readFile(file, "utf8").catch(() => null);
  if (wanted === "present" && current !== def.rspamdConfig) {
    await fs.writeFile(file, def.rspamdConfig, { mode: 0o644 });
    return true;
  }
  if (wanted === "absent" && current !== null) {
    await fs.rm(file, { force: true });
    return true;
  }
  return false;
}

const busy = new Set(); // services with a start/stop in flight

async function act(name, def, decision) {
  busy.add(name);
  try {
    if (decision.action === "start") {
      await setStatus(name, "pulling", "Downloading the image if needed…");
      await compose(["pull", "--quiet", def.composeService], [def.profile]).catch(() => {});
      await setStatus(name, "starting", "Starting container…");
      await compose(["up", "-d", "--no-deps", def.composeService], [def.profile]);
      console.log(`started ${name}`);
    } else if (decision.action === "remove") {
      await compose(["rm", "--stop", "--force", def.composeService], [def.profile]);
      console.log(`removed ${name}`);
      await setStatus(name, "stopped");
    }
  } catch (err) {
    const msg = String(err.stderr || err.message || err).trim().split("\n").slice(-3).join(" ");
    console.error(`${decision.action} ${name} failed:`, msg);
    await setStatus(name, "error", msg.slice(0, 480));
  } finally {
    busy.delete(name);
  }
}

async function tick() {
  await db.query(
    "INSERT INTO heartbeats (name, seen_at) VALUES ('mailctl', NOW()) ON DUPLICATE KEY UPDATE seen_at = NOW()",
  );
  const [rows] = await db.query("SELECT name, enabled, status FROM optional_services");
  const profiles = Object.values(SERVICES).map((s) => s.profile);
  const { stdout } = await compose(["ps", "--all", "--format", "json"], profiles);
  const containers = new Map(parsePs(stdout).map((c) => [c.service, c]));

  let rspamdChanged = false;
  for (const row of rows) {
    const def = SERVICES[row.name];
    if (!def || busy.has(row.name)) continue;
    const decision = decide({ enabled: Boolean(row.enabled), container: containers.get(def.composeService) });
    if (await syncRspamdConfig(def, decision.rspamd)) rspamdChanged = true;
    if (decision.action === "none") {
      if (row.status !== decision.status || decision.detail) await setStatus(row.name, decision.status, decision.detail ?? null);
    } else {
      void act(row.name, def, decision);
    }
  }
  if (rspamdChanged) {
    // SIGHUP: rspamd reloads its configuration without dropping mail.
    await compose(["kill", "-s", "HUP", "rspamd"]).catch((err) => console.error("rspamd reload failed", err.message));
    console.log("reloaded rspamd configuration");
  }
}

console.log(`mailctl watching optional services: ${Object.keys(SERVICES).join(", ")}`);
for (;;) {
  try {
    await tick();
  } catch (err) {
    console.error("tick failed:", err.message);
  }
  await new Promise((r) => setTimeout(r, INTERVAL_MS));
}
