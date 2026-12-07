import { describe, expect, it, vi } from "vitest";
import { getCurrentTenantId, getCurrentUser, runWithTenant, runWithUser } from "./scope";

describe("scope", () => {
  it("keeps the tenant when the user is set, and the user when the tenant is set", async () => {
    const seen = await runWithTenant({ id: "t1" }, () =>
      runWithUser({ id: "u1" }, () =>
        runWithTenant({ id: "t2" }, async () => [getCurrentTenantId(), getCurrentUser().id]),
      ),
    );

    expect(seen).toEqual(["t2", "u1"]);
  });

  it("throws outside a tenant or user scope", () => {
    expect(() => getCurrentTenantId()).toThrow(/tenant scope/);
    expect(() => runWithTenant({ id: "t1" }, () => getCurrentUser())).toThrow(/user scope/);
  });

  it("shares one scope between copies of the module, as separate server bundles load it", async () => {
    vi.resetModules();
    const other = await import("./scope");

    const seen = await runWithTenant({ id: "t1" }, () =>
      runWithUser({ id: "u1" }, async () => [
        other.getCurrentTenantId(),
        other.getCurrentUser().id,
      ]),
    );

    expect(other.getCurrentTenantId).not.toBe(getCurrentTenantId);
    expect(seen).toEqual(["t1", "u1"]);
  });
});
