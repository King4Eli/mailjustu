// Applies pending SQL migrations, then bootstraps the first domain and
// super admin. Run by the one-shot `migrate` service before anything else
// starts (compose.yaml), and safe to run any number of times.
import fs from "node:fs/promises";
import path from "node:path";
import mysql from "mysql2/promise";
import { loadConfig, readSecret, type Config } from "./config";
import { all, exec, one, type Db } from "./db";
import { DkimStore } from "./lib/dkim";
import { SettingsStore } from "./lib/settings";
import { hashPassword } from "./lib/passwords";
import { createDomain, syncDkimSelectors } from "./routes/admin/domains";

async function connectWithRetry(config: Config, timeoutMs = 120_000): Promise<Db> {
  const started = Date.now();
  for (;;) {
    try {
      const db = mysql.createPool({
        host: config.db.host,
        port: config.db.port,
        user: config.db.user,
        password: config.db.password(),
        database: config.db.database,
        timezone: "Z",
        multipleStatements: true,
        connectionLimit: 2,
      });
      await db.query("SELECT 1");
      return db;
    } catch (err) {
      if (Date.now() - started > timeoutMs) throw err;
      console.log(`waiting for database (${(err as Error).message})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

export async function applyMigrations(db: Db, dir: string, log = console.log) {
  const conn = await db.getConnection();
  try {
    // Serializes concurrent runs (e.g. two app containers starting at once).
    await conn.query("SELECT GET_LOCK('mailjustu_migrate', 60)");
    await conn.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
         version VARCHAR(255) PRIMARY KEY,
         applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
    );
    const applied = new Set(
      (await all<{ version: string }>(conn, "SELECT version FROM schema_migrations")).map((r) => r.version),
    );
    const files = (await fs.readdir(dir)).filter((f) => /^\d+_.+\.sql$/.test(f)).sort();
    for (const file of files) {
      if (applied.has(file)) continue;
      log(`applying migration ${file}`);
      const sql = await fs.readFile(path.join(dir, file), "utf8");
      // MariaDB DDL auto-commits, so a failed migration can leave partial
      // changes: keep each file small and idempotent where practical.
      await conn.query(sql);
      await conn.query("INSERT INTO schema_migrations (version) VALUES (?)", [file]);
    }
  } finally {
    await conn.query("SELECT RELEASE_LOCK('mailjustu_migrate')").catch(() => {});
    conn.release();
  }
}

async function ensureDomain(db: Db, dkim: DkimStore, name: string) {
  const existing = await one<{ id: number }>(db, "SELECT id FROM domains WHERE name = ?", [name]);
  if (existing) return existing.id;
  console.log(`creating domain ${name}`);
  return (await createDomain({ db, dkim }, name, { maxMailboxes: null, maxAliases: null, quotaMb: null })).id;
}

// Every domain needs a private key file for rspamd. If the dkim volume was
// lost, issue a new key; the DNS record must then be updated.
async function backfillDkim(db: Db, dkim: DkimStore) {
  const domains = await all<{ id: number; name: string; dkim_selector: string | null }>(
    db,
    "SELECT id, name, dkim_selector FROM domains",
  );
  for (const d of domains) {
    if (d.dkim_selector && (await dkim.hasKey(d.name, d.dkim_selector))) continue;
    const key = await dkim.createKey(d.name);
    await exec(db, "UPDATE domains SET dkim_selector = ?, dkim_public_key = ? WHERE id = ?", [
      key.selector,
      key.publicKey,
      d.id,
    ]);
    console.warn(`NOTE: issued a new DKIM key for ${d.name}; update its DKIM DNS record (shown in admin > Domains).`);
  }
  await syncDkimSelectors({ db, dkim });
}

// First start only: postmaster@MAIL_DOMAIN becomes the super admin, with
// the password `init` generated into the secrets volume.
async function ensureSuperAdmin(db: Db, dkim: DkimStore, config: Config) {
  const any = await one(db, "SELECT 1 FROM mailboxes WHERE role = 'super_admin' LIMIT 1");
  if (any) return;
  const email = `postmaster@${config.mailDomain}`;
  const domainId = await ensureDomain(db, dkim, config.mailDomain);
  const password = readSecret("admin_password");
  await exec(
    db,
    `INSERT INTO mailboxes (domain_id, email, password_hash, role) VALUES (?, ?, ?, 'super_admin')
     ON DUPLICATE KEY UPDATE role = 'super_admin'`,
    [domainId, email, await hashPassword(password)],
  );
  console.log("------------------------------------------------------------");
  console.log(` Super admin created: ${email}`);
  console.log(" Password: in the secrets volume, print it with");
  console.log("   docker compose exec app cat /secrets/admin_password");
  console.log(" Change it after first sign-in (admin > My account).");
  console.log("------------------------------------------------------------");
}

async function main() {
  const config = loadConfig();
  const db = await connectWithRetry(config);
  try {
    await applyMigrations(db, path.resolve(process.env.MIGRATIONS_DIR || "migrations"));
    await new SettingsStore(db).seedDefaults();
    const dkim = new DkimStore(config.dkimDir);
    await ensureDomain(db, dkim, config.mailDomain);
    await ensureSuperAdmin(db, dkim, config);
    await backfillDkim(db, dkim);
    console.log("migrations and bootstrap complete");
  } finally {
    await db.end();
  }
}

if (process.argv[1] && /migrate\.(ts|js|mjs)$/.test(process.argv[1])) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
