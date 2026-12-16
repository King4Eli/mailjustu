import { json, request, type Role } from "../shared/http";

export interface DnsRecord {
  purpose: string;
  type: string;
  name: string;
  value: string;
}

export interface Domain {
  id: number;
  name: string;
  max_mailboxes: number | null;
  max_aliases_per_mailbox: number | null;
  quota_mb: number | null;
  mailboxCount: number;
  aliasCount: number;
  dnsRecords: DnsRecord[];
}

export interface DomainDefaults {
  maxMailboxesPerDomain: number | null;
  maxAliasesPerMailbox: number | null;
  quotaMb: number | null;
}

export interface Mailbox {
  id: number;
  email: string;
  domain: string;
  role: Role;
  active: boolean;
  created_at: string;
  quota_mb: number | null;
  storageUsedBytes: number | null;
}

export interface ServiceHealth {
  name: string;
  detail: string;
  optional: boolean;
  status: "healthy" | "down" | "starting" | "disabled";
  latencyMs: number | null;
}

export interface Health {
  services: ServiceHealth[];
  summary: { healthy: number; total: number; requiredHealthy: number; requiredTotal: number };
}

export interface Stats {
  mailboxCount: number;
  domainCount: number;
  rspamd: { scanned: number; learned: number; actions: Record<string, number>; uptime: number } | null;
  rspamdAvailable: boolean;
}

export interface OptionalService {
  name: string;
  label: string;
  description: string;
  enabled: boolean;
  status: string;
  statusDetail: string | null;
  updatedAt: string;
}

export interface Setting {
  name: string;
  label: string;
  description: string;
  group: string;
  type: "int" | "ip";
  default: string;
  min?: number;
  max?: number;
  zeroIsUnlimited?: boolean;
  unit?: string;
  value: string;
}

export interface Limits {
  maxMailboxes?: number | string | null;
  maxAliasesPerMailbox?: number | string | null;
  quotaMb?: number | string | null;
}

export const adminApi = {
  ping: () => request<{ version: string; hostname: string }>("/ping"),
  domains: () => request<{ domains: Domain[]; defaults: DomainDefaults }>("/admin/domains"),
  createDomain: (name: string, limits: Limits) => request("/admin/domains", json("POST", { name, ...limits })),
  updateDomain: (id: number, limits: Limits) => request(`/admin/domains/${id}`, json("PATCH", limits)),
  deleteDomain: (id: number) => request(`/admin/domains/${id}`, json("DELETE")),

  mailboxes: () => request<{ mailboxes: Mailbox[] }>("/admin/mailboxes"),
  createMailbox: (email: string, password: string, role: Role) =>
    request("/admin/mailboxes", json("POST", { email, password, role })),
  updateMailbox: (
    id: number,
    patch: { password?: string; role?: Role; active?: boolean; quotaMb?: number | string | null },
  ) => request(`/admin/mailboxes/${id}`, json("PATCH", patch)),
  deleteMailbox: (id: number) => request(`/admin/mailboxes/${id}`, json("DELETE")),

  health: () => request<Health>("/admin/health"),
  stats: () => request<Stats>("/admin/stats"),
  services: () => request<{ controllerOnline: boolean; services: OptionalService[] }>("/admin/services"),
  setService: (name: string, enabled: boolean) => request(`/admin/services/${name}`, json("PUT", { enabled })),
  settings: () => request<{ settings: Setting[] }>("/admin/settings"),
  saveSettings: (values: Record<string, string>) =>
    request<{ settings: Setting[] }>("/admin/settings", json("PUT", { values })),
};
