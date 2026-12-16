import { isIP } from "node:net";
import { all, exec, type Db } from "../db";
import { badRequest } from "./errors";

// Every server-wide setting: stored in the `settings` table, seeded with
// `default` by migrate, edited by the super admin (admin > Settings).
// Adding one here is enough: the next migrate seeds it, the admin page
// lists it.
export interface SettingDef {
  label: string;
  description: string;
  group: "Limits" | "Mail" | "Security" | "Server";
  type: "int" | "ip";
  default: string;
  min?: number;
  max?: number;
  // "0 means unlimited" for limits.
  zeroIsUnlimited?: boolean;
  unit?: string;
}

export const SETTING_DEFS = {
  default_quota_mb: {
    label: "Default mailbox quota",
    description: "Storage per mailbox when neither the mailbox nor its domain sets one.",
    group: "Limits", type: "int", default: "1024", min: 0, max: 10_000_000, zeroIsUnlimited: true, unit: "MB",
  },
  max_mailboxes_per_domain: {
    label: "Mailboxes per domain",
    description: "Default for domains without their own limit.",
    group: "Limits", type: "int", default: "50", min: 0, max: 1_000_000, zeroIsUnlimited: true,
  },
  max_aliases_per_mailbox: {
    label: "Aliases per mailbox",
    description: "Default for domains without their own limit.",
    group: "Limits", type: "int", default: "5", min: 0, max: 10_000, zeroIsUnlimited: true,
  },
  max_folders_per_mailbox: {
    label: "Custom folders per mailbox",
    description: "System folders (Inbox, Sent, ...) don't count.",
    group: "Limits", type: "int", default: "30", min: 0, max: 10_000, zeroIsUnlimited: true,
  },
  max_attachments_per_message: {
    label: "Attachments per message",
    description: "When sending from webmail.",
    group: "Mail", type: "int", default: "10", min: 1, max: 100,
  },
  max_attachment_size_mb: {
    label: "Attachment size",
    description: "Per file, when sending from webmail. Keep the total under the server's message size limit (MESSAGE_SIZE_LIMIT, 50 MB by default).",
    group: "Mail", type: "int", default: "25", min: 1, max: 1024, unit: "MB",
  },
  message_page_size: {
    label: "Messages per page",
    description: "How many messages webmail loads at a time.",
    group: "Mail", type: "int", default: "30", min: 10, max: 200,
  },
  search_result_limit: {
    label: "Search results",
    description: "Maximum results for one webmail search.",
    group: "Mail", type: "int", default: "100", min: 10, max: 1000,
  },
  session_ttl_hours: {
    label: "Sign-in lasts",
    description: "Inactive web sessions end after this long. Each visit extends it.",
    group: "Security", type: "int", default: "168", min: 1, max: 8760, unit: "hours",
  },
  login_limit_per_email: {
    label: "Failed logins per mailbox",
    description: "Then that mailbox is locked out of web sign-in for the window below.",
    group: "Security", type: "int", default: "5", min: 1, max: 1000,
  },
  login_limit_per_ip: {
    label: "Failed logins per IP",
    description: "Looser than per mailbox, since many people can share one IP.",
    group: "Security", type: "int", default: "20", min: 1, max: 10_000,
  },
  login_limit_window_minutes: {
    label: "Lockout window",
    description: "How long failed logins are counted.",
    group: "Security", type: "int", default: "15", min: 1, max: 1440, unit: "minutes",
  },
  public_ip: {
    label: "Public IPv4",
    description: "Only used to show the A record on the Domains page.",
    group: "Server", type: "ip", default: "",
  },
} satisfies Record<string, SettingDef>;

export type SettingName = keyof typeof SETTING_DEFS;
const DEFS: Record<string, SettingDef> = SETTING_DEFS;

export interface Settings {
  defaultQuotaMb: number | null;
  maxMailboxesPerDomain: number | null;
  maxAliasesPerMailbox: number | null;
  maxFoldersPerMailbox: number | null;
  maxAttachments: number;
  maxAttachmentMb: number;
  messagePageSize: number;
  searchResults: number;
  sessionTtlMs: number;
  loginPerEmail: number;
  loginPerIp: number;
  loginWindowMs: number;
  publicIp: string;
}

// Throws a 400 naming the setting if the value is invalid.
export function validateSetting(name: string, raw: unknown): string {
  const def = DEFS[name];
  if (!def) throw badRequest(`Unknown setting: ${name}`);
  const value = String(raw ?? "").trim();
  if (def.type === "ip") {
    if (value && isIP(value) !== 4) throw badRequest(`${def.label}: must be an IPv4 address or empty`);
    return value;
  }
  const n = Number(value);
  if (value === "" || !Number.isInteger(n)) throw badRequest(`${def.label}: must be a whole number`);
  if (def.min !== undefined && n < def.min) throw badRequest(`${def.label}: must be at least ${def.min}`);
  if (def.max !== undefined && n > def.max) throw badRequest(`${def.label}: must be at most ${def.max}`);
  return String(n);
}

export function toSettings(values: Record<string, string>): Settings {
  const int = (name: SettingName) => {
    const n = Number(values[name] ?? DEFS[name].default);
    return Number.isFinite(n) ? n : Number(DEFS[name].default);
  };
  const limit = (name: SettingName) => int(name) || null;
  return {
    defaultQuotaMb: limit("default_quota_mb"),
    maxMailboxesPerDomain: limit("max_mailboxes_per_domain"),
    maxAliasesPerMailbox: limit("max_aliases_per_mailbox"),
    maxFoldersPerMailbox: limit("max_folders_per_mailbox"),
    maxAttachments: int("max_attachments_per_message"),
    maxAttachmentMb: int("max_attachment_size_mb"),
    messagePageSize: int("message_page_size"),
    searchResults: int("search_result_limit"),
    sessionTtlMs: int("session_ttl_hours") * 3600 * 1000,
    loginPerEmail: int("login_limit_per_email"),
    loginPerIp: int("login_limit_per_ip"),
    loginWindowMs: int("login_limit_window_minutes") * 60 * 1000,
    publicIp: values.public_ip ?? "",
  };
}

const CACHE_MS = 5_000;

// Reads settings with a short cache, so edits apply within seconds on
// every process (app, worker) without restarts.
export class SettingsStore {
  private cache: { at: number; values: Record<string, string> } | null = null;

  constructor(private db: Db) {}

  private async values(): Promise<Record<string, string>> {
    if (this.cache && Date.now() - this.cache.at < CACHE_MS) return this.cache.values;
    const rows = await all<{ name: string; value: string }>(this.db, "SELECT name, value FROM settings");
    const values = Object.fromEntries(rows.map((r) => [r.name, r.value]));
    this.cache = { at: Date.now(), values };
    return values;
  }

  async get(): Promise<Settings> {
    return toSettings(await this.values());
  }

  async list() {
    const values = await this.values();
    return Object.entries(DEFS).map(([name, def]) => ({
      name,
      ...def,
      value: values[name] ?? def.default,
    }));
  }

  // Validates everything first, so a bad value changes nothing.
  async update(changes: Record<string, unknown>) {
    const clean = Object.entries(changes).map(([name, raw]) => [name, validateSetting(name, raw)] as const);
    for (const [name, value] of clean) {
      await exec(this.db, "INSERT INTO settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [
        name,
        value,
      ]);
    }
    this.cache = null;
  }

  // Inserts defaults for settings that have no row yet; never overwrites.
  async seedDefaults() {
    for (const [name, def] of Object.entries(DEFS)) {
      await exec(this.db, "INSERT IGNORE INTO settings (name, value) VALUES (?, ?)", [name, def.default]);
    }
    this.cache = null;
  }
}
