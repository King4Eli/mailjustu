// Pure functions only, so they're unit-testable without DB or IMAP.

export const DOMAIN_RE =
  /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

const LOCAL_PART_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~.-]{1,64}$/;

export function normalizeDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const d = value.trim().toLowerCase().replace(/\.$/, "");
  return d.length <= 253 && DOMAIN_RE.test(d) ? d : null;
}

export function normalizeEmail(
  value: unknown,
): { email: string; local: string; domain: string } | null {
  if (typeof value !== "string") return null;
  const m = /^([^@\s]+)@([^@\s]+)$/.exec(value.trim().toLowerCase());
  if (!m) return null;
  const [, local, rawDomain] = m;
  const domain = normalizeDomain(rawDomain);
  if (!domain || !LOCAL_PART_RE.test(local) || local.startsWith(".") || local.endsWith(".") || local.includes(".."))
    return null;
  return { email: `${local}@${domain}`, local, domain };
}

// IMAP folder names: no hierarchy separators, no control chars, sane length.
export function isValidFolderName(name: unknown): name is string {
  return (
    typeof name === "string" &&
    name.trim().length > 0 &&
    name.length <= 200 &&
    !/[/\\]/.test(name) &&
    // eslint-disable-next-line no-control-regex
    !/[\x00-\x1f\x7f]/.test(name)
  );
}

// Splits a comma-separated recipient list into bare trimmed entries.
export function splitAddresses(...lists: (string | null | undefined)[]): string[] {
  return lists
    .filter(Boolean)
    .join(",")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function optionalPositiveInt(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0) throw new Error("must be a whole number");
  return n === 0 ? null : n;
}
