import type { Config } from "./config";
import { createDb } from "./db";
import { ImapPool } from "./mail/imap";
import { ManageSieveClient } from "./mail/manageSieve";
import { SmtpRelay } from "./mail/smtp";
import { DoveadmUsage, RspamdClient } from "./lib/integrations";
import { DkimStore } from "./lib/dkim";
import { Outbox } from "./lib/attachments";
import { RateLimiter } from "./lib/rateLimit";
import { SettingsStore } from "./lib/settings";
import type { Deps } from "./deps";
import path from "node:path";

// Wires the production implementations of Deps from config.
export function createDeps(config: Config): Deps {
  const masterPassword = config.imap.masterPassword();
  const db = createDb(config);
  return {
    config,
    db,
    settings: new SettingsStore(db),
    mail: new ImapPool({
      host: config.imap.host,
      port: config.imap.port,
      masterUser: config.imap.masterUser,
      masterPassword,
      maxPerUser: config.imap.poolMaxPerUser,
      idleMs: config.imap.poolIdleMs,
    }),
    sieve: new ManageSieveClient({
      host: config.sieve.host,
      port: config.sieve.port,
      masterUser: config.imap.masterUser,
      masterPassword,
    }),
    relay: new SmtpRelay({
      host: config.smtp.host,
      port: config.smtp.port,
      user: config.smtp.user,
      password: config.smtp.password(),
    }),
    usage: new DoveadmUsage({ url: config.doveadm.url, password: config.doveadm.password() }),
    spam: new RspamdClient({ url: config.rspamd.url, password: config.rspamd.password() }),
    dkim: new DkimStore(config.dkimDir),
    outbox: new Outbox(path.join(config.dataDir, "outbox")),
    loginLimiter: new RateLimiter(),
  };
}
