// Types for reconcile.mjs (used by app/tests/unit/mailctl.test.ts).
export interface ServiceDef {
  composeService: string;
  profile: string;
  rspamdFile: string;
  rspamdConfig: string;
}
export const SERVICES: Record<string, ServiceDef>;
export interface ContainerState {
  state: string;
  health?: string;
}
export interface Decision {
  action: "start" | "remove" | "none";
  status: string;
  detail?: string;
  rspamd: "present" | "absent";
}
export function decide(input: { enabled: boolean; container?: ContainerState }): Decision;
export function parsePs(stdout: string): (ContainerState & { service: string })[];
