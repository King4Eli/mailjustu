import { describe, expect, it } from "vitest";
import { SERVICES, decide, parsePs } from "../../../services/mailctl/reconcile.mjs";

describe("mailctl reconcile", () => {
  it("only knows the allowlisted services", () => {
    expect(Object.keys(SERVICES).sort()).toEqual(["clamav", "redis"]);
  });

  it("starts an enabled service that isn't running", () => {
    expect(decide({ enabled: true })).toMatchObject({ action: "start", rspamd: "absent" });
    expect(decide({ enabled: true, container: { state: "exited" } }).action).toBe("start");
  });

  it("only wires rspamd to a service once it is healthy", () => {
    expect(decide({ enabled: true, container: { state: "running", health: "starting" } })).toMatchObject({
      action: "none",
      status: "starting",
      rspamd: "absent",
    });
    expect(decide({ enabled: true, container: { state: "running", health: "healthy" } })).toMatchObject({
      status: "running",
      rspamd: "present",
    });
    // No healthcheck defined: running is good enough.
    expect(decide({ enabled: true, container: { state: "running" } }).rspamd).toBe("present");
    expect(decide({ enabled: true, container: { state: "running", health: "unhealthy" } }).status).toBe("error");
  });

  it("removes a disabled service and unwires rspamd first", () => {
    expect(decide({ enabled: false, container: { state: "running", health: "healthy" } })).toMatchObject({
      action: "remove",
      rspamd: "absent",
    });
    expect(decide({ enabled: false })).toMatchObject({ action: "none", status: "stopped" });
  });

  it("parses both compose ps output formats", () => {
    const line = '{"Service":"redis","State":"running","Health":"healthy"}\n{"Service":"db","State":"running","Health":""}';
    expect(parsePs(line)).toEqual([
      { service: "redis", state: "running", health: "healthy" },
      { service: "db", state: "running", health: undefined },
    ]);
    expect(parsePs('[{"Service":"clamav","State":"Exited","Health":""}]')[0]).toMatchObject({ state: "exited" });
    expect(parsePs("")).toEqual([]);
  });
});
