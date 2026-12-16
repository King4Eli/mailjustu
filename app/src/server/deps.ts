import type { Config } from "./config";
import type { Db } from "./db";
import type { MailAccess } from "./mail/imap";
import type { SieveInstaller } from "./mail/manageSieve";
import type { Relay } from "./mail/smtp";
import type { UsageProvider, SpamService } from "./lib/integrations";
import type { DkimStore } from "./lib/dkim";
import type { Outbox } from "./lib/attachments";
import type { RateLimiter } from "./lib/rateLimit";
import type { SettingsStore } from "./lib/settings";
import type { ImapFlow } from "imapflow";

// Everything a route touches outside its own request. main.ts wires the
// real implementations; the API tests swap mail/sieve/relay for fakes and
// keep a real database.
export interface Deps {
  config: Config;
  db: Db;
  mail: MailAccess & {
    resolveFolder(client: ImapFlow, email: string, use: string): Promise<string>;
  };
  sieve: SieveInstaller;
  relay: Relay;
  usage: UsageProvider;
  spam: SpamService;
  dkim: DkimStore;
  outbox: Outbox;
  loginLimiter: RateLimiter;
  settings: SettingsStore;
}
