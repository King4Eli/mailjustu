import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

// DKIM private keys live only in the dkim volume, shared with rspamd,
// which signs outgoing mail (services/rspamd/local.d/dkim_signing.conf):
//   <dir>/<domain>.<selector>.key   private key, PEM
//   <dir>/selectors.map             "<domain> <selector>" per line
// rspamd re-reads the map on change, so new domains sign without a reload.

export const DEFAULT_SELECTOR = "mail";

export function generateDkimKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  return { privateKeyPem: privateKey, publicKeyBase64: publicKey.toString("base64") };
}

async function writeAtomic(file: string, data: string, mode: number) {
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, data, { mode });
  await fs.rename(tmp, file);
}

export class DkimStore {
  constructor(private dir: string) {}

  keyPath(domain: string, selector: string) {
    return path.join(this.dir, `${domain}.${selector}.key`);
  }

  async hasKey(domain: string, selector: string): Promise<boolean> {
    return fs.access(this.keyPath(domain, selector)).then(
      () => true,
      () => false,
    );
  }

  // Creates and stores a new key; returns the public half for DNS.
  async createKey(domain: string, selector = DEFAULT_SELECTOR) {
    const pair = generateDkimKeyPair();
    await fs.mkdir(this.dir, { recursive: true });
    // 0644: rspamd runs as a different uid. Only app + rspamd mount this volume.
    await writeAtomic(this.keyPath(domain, selector), pair.privateKeyPem, 0o644);
    return { selector, publicKey: pair.publicKeyBase64 };
  }

  async removeKey(domain: string, selector: string) {
    await fs.rm(this.keyPath(domain, selector), { force: true });
  }

  async writeSelectorMap(entries: { domain: string; selector: string }[]) {
    await fs.mkdir(this.dir, { recursive: true });
    const body = entries.map((e) => `${e.domain} ${e.selector}`).join("\n") + "\n";
    await writeAtomic(path.join(this.dir, "selectors.map"), body, 0o644);
  }
}
