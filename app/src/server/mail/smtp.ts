import crypto from "node:crypto";
import nodemailer from "nodemailer";
import { splitAddresses } from "../lib/validators";

export interface OutgoingMail {
  from: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; content: Buffer; contentType: string }[];
  inReplyTo?: string;
  references?: string[];
}

// Builds the MIME source once, so the very same bytes are relayed and
// appended to Sent. No network. Bcc is deliberately not passed: the stream
// compiler would write a Bcc: header every recipient can read. Bcc
// recipients only go in the SMTP envelope (envelopeFor).
export async function compileMessage(mail: OutgoingMail): Promise<{ raw: Buffer; messageId: string }> {
  const compiler = nodemailer.createTransport({ streamTransport: true, buffer: true });
  const info = (await compiler.sendMail({
    from: mail.from,
    to: mail.to || undefined,
    cc: mail.cc || undefined,
    subject: mail.subject || "(no subject)",
    text: mail.text || "",
    html: mail.html || undefined,
    attachments: (mail.attachments || []).map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
    })),
    messageId: `<${crypto.randomUUID()}@${mail.from.split("@")[1]}>`,
    inReplyTo: mail.inReplyTo,
    references: mail.references?.length ? mail.references : undefined,
  })) as unknown as { message: Buffer; messageId: string };
  return { raw: info.message, messageId: info.messageId };
}

export interface Relay {
  relay(envelope: { from: string; to: string[] }, raw: Buffer): Promise<void>;
}

// Postfix's internal submission port (services/postfix/master.cf, 10587):
// not published to the host, and requires SASL auth as the relay account.
// Sender ownership is enforced by the app before calling this.
export class SmtpRelay implements Relay {
  private transport;

  constructor(opts: { host: string; port: number; user: string; password: string }) {
    this.transport = nodemailer.createTransport({
      host: opts.host,
      port: opts.port,
      secure: false,
      requireTLS: false,
      auth: { user: opts.user, pass: opts.password },
      tls: { rejectUnauthorized: false },
    });
  }

  async relay(envelope: { from: string; to: string[] }, raw: Buffer) {
    await this.transport.sendMail({ envelope, raw });
  }
}

export function envelopeFor(mail: Pick<OutgoingMail, "from" | "to" | "cc" | "bcc">) {
  return { from: mail.from, to: splitAddresses(mail.to, mail.cc, mail.bcc) };
}
