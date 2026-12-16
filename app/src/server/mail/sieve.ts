export interface FilterRule {
  id: number;
  name: string;
  field: "from" | "to" | "subject";
  match_type: "contains" | "equals" | "domain";
  value: string;
  action: "move" | "delete" | "mark_read" | "star" | "allow";
  action_folder: string | null;
  position: number;
  enabled: boolean | number;
}

export const SIEVE_SCRIPT_NAME = "mailjustu-filters";

function quote(s: string): string {
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

// Comments must not be able to break out onto a new line.
function comment(s: string): string {
  return `# ${s.replace(/[\r\n]+/g, " ")}`;
}

// One script per mailbox, regenerated in full from the DB rows each time.
export function generateSieveScript(rules: FilterRule[]): string {
  const active = rules.filter((r) => Boolean(r.enabled));
  // "allow" rules always run first, so they beat a block/move rule.
  const ordered = [
    ...active.filter((r) => r.action === "allow"),
    ...active.filter((r) => r.action !== "allow"),
  ];

  const requires = new Set<string>(["fileinto"]);
  if (active.some((r) => r.action === "move")) requires.add("mailbox");
  if (active.some((r) => r.action === "mark_read" || r.action === "star"))
    requires.add("imap4flags");

  const lines = [`require [${[...requires].map(quote).join(", ")}];`, ""];
  for (const rule of ordered) {
    const field = quote(rule.field);
    // From/To hold "Name <addr>", so exact and domain matches compare the
    // parsed address, not the raw header (which would never equal it).
    const isAddress = rule.field !== "subject";
    const test =
      rule.match_type === "equals"
        ? `${isAddress ? "address" : "header"} :is ${field} ${quote(rule.value)}`
        : rule.match_type === "domain" && isAddress
          ? `address :domain :is ${field} ${quote(rule.value)}`
          : `header :contains ${field} ${quote(rule.value)}`;
    lines.push(comment(rule.name), `if ${test} {`);
    switch (rule.action) {
      case "move":
        lines.push(`  fileinto :create ${quote(rule.action_folder || "INBOX")};`);
        break;
      case "delete":
        lines.push("  discard;");
        break;
      case "mark_read":
        lines.push('  setflag "\\\\Seen";', "  keep;");
        break;
      case "star":
        lines.push('  setflag "\\\\Flagged";', "  keep;");
        break;
      case "allow":
        lines.push("  keep;");
        break;
    }
    // First matching rule wins.
    lines.push("  stop;", "}", "");
  }
  return lines.join("\n");
}
