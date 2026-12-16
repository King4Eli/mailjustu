// Pure decision logic for mailctl, separate so it can be unit tested
// (app/tests/unit/mailctl.test.ts) without Docker or a database.

// The ONLY services mailctl may start or stop. Each maps to the compose
// service, its profile, and the rspamd snippet written while it's healthy.
export const SERVICES = {
  redis: {
    composeService: "redis",
    profile: "redis",
    rspamdFile: "redis.conf",
    rspamdConfig: 'servers = "redis:6379";\n',
  },
  clamav: {
    composeService: "clamav",
    profile: "clamav",
    rspamdFile: "antivirus.conf",
    rspamdConfig: [
      "clamav {",
      "  type = \"clamav\";",
      "  servers = \"clamav:3310\";",
      "  symbol = \"CLAM_VIRUS\";",
      "  action = \"reject\";",
      "  scan_mime_parts = true;",
      "  log_clean = false;",
      "  timeout = 15.0;",
      "}",
      "",
    ].join("\n"),
  },
};

// container: undefined (doesn't exist) or { state, health } from
// `docker compose ps --format json`. Returns what to do next and the
// status to report back to the admin UI.
export function decide({ enabled, container }) {
  const exists = Boolean(container);
  const running = container?.state === "running";
  const healthy = running && (!container.health || container.health === "healthy");

  if (enabled) {
    if (!running) return { action: "start", status: "starting", rspamd: "absent" };
    if (!healthy) {
      return {
        action: "none",
        status: container.health === "unhealthy" ? "error" : "starting",
        detail: container.health === "unhealthy" ? "Container is unhealthy; check its logs." : "Waiting for health check",
        rspamd: "absent",
      };
    }
    return { action: "none", status: "running", rspamd: "present" };
  }
  if (exists) return { action: "remove", status: "stopping", rspamd: "absent" };
  return { action: "none", status: "stopped", rspamd: "absent" };
}

// Parses `docker compose ps --all --format json` output (one JSON object
// per line in current compose; a JSON array in older versions).
export function parsePs(stdout) {
  const text = stdout.trim();
  if (!text) return [];
  const rows = text.startsWith("[") ? JSON.parse(text) : text.split("\n").map((l) => JSON.parse(l));
  return rows.map((r) => ({
    service: r.Service,
    state: String(r.State || "").toLowerCase(),
    health: String(r.Health || "").toLowerCase() || undefined,
  }));
}
