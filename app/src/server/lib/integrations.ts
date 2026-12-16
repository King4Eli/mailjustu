// Small clients for Dovecot's doveadm HTTP API and rspamd's controller.
// Both are best-effort: failures return null instead of breaking a page.

export interface UsageProvider {
  usageBytes(email: string): Promise<number | null>;
}

export class DoveadmUsage implements UsageProvider {
  constructor(private opts: { url: string; password: string }) {}

  async usageBytes(email: string): Promise<number | null> {
    if (!this.opts.password) return null;
    try {
      const res = await fetch(this.opts.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Basic ${Buffer.from(`doveadm:${this.opts.password}`).toString("base64")}`,
        },
        body: JSON.stringify([
          ["mailboxStatus", { user: email, field: ["vsize"], mailboxMask: ["*"] }, "u"],
        ]),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return null;
      const [[kind, rows]] = (await res.json()) as [[string, { vsize?: string }[]]];
      if (kind !== "doveadmResponse" || !Array.isArray(rows)) return null;
      return rows.reduce((sum, r) => sum + (Number(r.vsize) || 0), 0);
    } catch {
      return null;
    }
  }
}

export interface SpamService {
  learn(raw: Buffer, isSpam: boolean): Promise<void>;
  stats(): Promise<{
    scanned: number;
    learned: number;
    actions: Record<string, number>;
    uptime: number;
  } | null>;
}

export class RspamdClient implements SpamService {
  constructor(private opts: { url: string; password: string }) {}

  async learn(raw: Buffer, isSpam: boolean) {
    try {
      await fetch(`${this.opts.url}/${isSpam ? "learnspam" : "learnham"}`, {
        method: "POST",
        headers: { Password: this.opts.password, "Content-Type": "application/octet-stream" },
        body: new Uint8Array(raw),
        signal: AbortSignal.timeout(5000),
      });
    } catch {
      // Learning needs the optional Redis service; without it this is a no-op.
    }
  }

  async stats() {
    try {
      const res = await fetch(`${this.opts.url}/stat`, {
        headers: { Password: this.opts.password },
        signal: AbortSignal.timeout(2000),
      });
      if (!res.ok) return null;
      const d = (await res.json()) as {
        scanned: number;
        learned: number;
        actions: Record<string, number>;
        uptime: number;
      };
      return { scanned: d.scanned, learned: d.learned, actions: d.actions, uptime: d.uptime };
    } catch {
      return null;
    }
  }
}
