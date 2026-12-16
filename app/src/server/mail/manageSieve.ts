// Minimal RFC 5804 ManageSieve client (there's no maintained npm package).
import net from "node:net";
import tls from "node:tls";

const RESPONSE_TIMEOUT_MS = 10_000;

export class ManageSieveError extends Error {}

type Socket = net.Socket | tls.TLSSocket;

export interface SieveInstaller {
  install(email: string, scriptName: string, script: string): Promise<void>;
}

function readUntil(socket: Socket, done: (line: string) => boolean): Promise<string> {
  return new Promise((resolve, reject) => {
    let buf = "";
    const timer = setTimeout(() => {
      cleanup();
      reject(new ManageSieveError("Timed out waiting for ManageSieve"));
    }, RESPONSE_TIMEOUT_MS);
    function onData(chunk: Buffer) {
      buf += chunk.toString("utf8");
      if (buf.split("\r\n").some(done)) {
        cleanup();
        resolve(buf);
      }
    }
    function onError(err: Error) {
      cleanup();
      reject(err);
    }
    function cleanup() {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
    }
    socket.on("data", onData);
    socket.on("error", onError);
  });
}

const readFinal = (s: Socket) => readUntil(s, (l) => /^(OK|NO|BYE)\b/i.test(l));

function status(response: string): string {
  const lines = response.split("\r\n").filter(Boolean);
  return lines[lines.length - 1] || "";
}

function assertOk(response: string, context: string) {
  if (!/^OK/i.test(status(response))) throw new ManageSieveError(`${context}: ${status(response)}`);
}

export class ManageSieveClient implements SieveInstaller {
  constructor(
    private opts: { host: string; port: number; masterUser: string; masterPassword: string },
  ) {}

  // Uploads `script` and makes it the account's single active script.
  async install(email: string, scriptName: string, script: string): Promise<void> {
    const raw = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ host: this.opts.host, port: this.opts.port });
      s.once("connect", () => resolve(s));
      s.once("error", reject);
    });
    let socket: Socket = raw;
    try {
      const greeting = await readFinal(socket);
      if (/"STARTTLS"/i.test(greeting)) {
        socket.write("STARTTLS\r\n");
        assertOk(await readFinal(socket), "STARTTLS failed");
        socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
          const t = tls.connect({ socket: raw, rejectUnauthorized: false }, () => resolve(t));
          t.once("error", reject);
        });
        await readFinal(socket); // capabilities re-sent after STARTTLS
      }
      const login = `${email}*${this.opts.masterUser}`;
      const plain = Buffer.from(`\0${login}\0${this.opts.masterPassword}`).toString("base64");
      socket.write(`AUTHENTICATE "PLAIN" "${plain}"\r\n`);
      assertOk(await readFinal(socket), "ManageSieve authentication failed");

      // Non-synchronizing literal ({N+}): no "+" continuation round trip.
      socket.write(`PUTSCRIPT "${scriptName}" {${Buffer.byteLength(script, "utf8")}+}\r\n`);
      socket.write(script);
      socket.write("\r\n");
      assertOk(await readFinal(socket), "Failed to upload filter script");

      socket.write(`SETACTIVE "${scriptName}"\r\n`);
      assertOk(await readFinal(socket), "Failed to activate filter script");
      socket.write("LOGOUT\r\n");
    } finally {
      socket.end();
    }
  }
}
