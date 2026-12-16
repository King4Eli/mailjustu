// Thrown anywhere in a request; the app's onError turns it into
// `{ error: message }` with this status. Anything else is a 500 (or a 503
// for a backend-down error, see isServiceUnavailable).
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string) => new HttpError(400, msg);
export const forbidden = (msg = "You don't have permission to do that.") =>
  new HttpError(403, msg);
export const notFound = (msg = "Not found") => new HttpError(404, msg);
export const conflict = (msg: string) => new HttpError(409, msg);

// Low-level socket / driver errors (DB, IMAP, SMTP host down). Their raw
// text ("connect ECONNREFUSED 172.18.0.4:993") means nothing to users.
const UNAVAILABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEOUT",
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "NoConnection",
  "ESOCKET",
  "ECONNECTION",
  "PROTOCOL_CONNECTION_LOST",
  "ER_CON_COUNT_ERROR",
]);

export function isServiceUnavailable(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code;
  return !!code && UNAVAILABLE_CODES.has(code);
}
