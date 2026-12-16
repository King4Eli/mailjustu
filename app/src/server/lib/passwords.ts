import bcrypt from "bcryptjs";

// Stored in Dovecot's scheme-prefixed format so Dovecot's SQL passdb
// (IMAP/SMTP clients) and the web login verify the very same column.
const PREFIX = "{BLF-CRYPT}";
const COST = 12;

export const MIN_PASSWORD_LENGTH = 10;

export async function hashPassword(password: string): Promise<string> {
  return PREFIX + (await bcrypt.hash(password, COST));
}

export async function verifyPassword(
  password: string,
  stored: string,
): Promise<boolean> {
  if (!stored.startsWith(PREFIX)) return false;
  // Dovecot itself writes $2y$; bcryptjs only knows $2a$/$2b$ (same algorithm).
  const hash = stored.slice(PREFIX.length).replace(/^\$2y\$/, "$2b$");
  return bcrypt.compare(password, hash);
}

export function passwordProblem(password: unknown): string | null {
  if (typeof password !== "string" || !password)
    return "Password is required";
  if (password.length < MIN_PASSWORD_LENGTH)
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length > 200) return "Password is too long";
  return null;
}
