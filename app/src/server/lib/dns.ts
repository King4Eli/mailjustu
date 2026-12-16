// TXT values over 255 bytes must be split into quoted segments.
export function quotedTxt(value: string): string {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += 255) chunks.push(value.slice(i, i + 255));
  return chunks.map((c) => `"${c}"`).join(" ");
}

export interface DnsRecord {
  purpose: string;
  type: "MX" | "A" | "TXT";
  name: string;
  value: string;
}

// Copy-pasteable records an operator adds at their DNS host.
export function buildDnsRecords(opts: {
  domain: string;
  hostname: string;
  publicIp: string;
  dkim: { selector: string; publicKey: string } | null;
}): DnsRecord[] {
  const { domain, hostname, dkim } = opts;
  const records: DnsRecord[] = [
    {
      purpose: "Mail exchanger: where other servers deliver mail for this domain",
      type: "MX",
      name: domain,
      value: `10 ${hostname}.`,
    },
    {
      purpose: `Points ${hostname} at this server (skip if it already resolves)`,
      type: "A",
      name: hostname,
      value: opts.publicIp || "YOUR_SERVER_PUBLIC_IP",
    },
    {
      purpose: "SPF: authorizes this server to send mail for the domain",
      type: "TXT",
      name: domain,
      value: quotedTxt(`v=spf1 mx a:${hostname} ~all`),
    },
    {
      purpose: "DMARC: what receivers do with mail failing SPF/DKIM",
      type: "TXT",
      name: `_dmarc.${domain}`,
      value: quotedTxt(`v=DMARC1; p=quarantine; rua=mailto:postmaster@${domain}`),
    },
  ];
  if (dkim) {
    records.push({
      purpose: "DKIM: proves mail from this domain was signed by this server",
      type: "TXT",
      name: `${dkim.selector}._domainkey.${domain}`,
      value: quotedTxt(`v=DKIM1; k=rsa; p=${dkim.publicKey}`),
    });
  }
  return records;
}
