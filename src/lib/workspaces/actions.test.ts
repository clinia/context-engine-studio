import { describe, expect, it, vi } from "vitest";
import type { Workspace, WorkspaceListError } from "@/core/auth";
import type { Driver } from "@/core/driver";
import { capturingMetrics } from "@/core/observability/metrics/capture.fixture";
import type { Result } from "@/lib/result";

const state = vi.hoisted(() => ({ driver: undefined as unknown }));
vi.mock("@/core/request-scope", () => ({
  defineAction:
    (fn: (driver: unknown, ...args: unknown[]) => unknown) =>
    (...args: unknown[]) =>
      fn(state.driver, ...args),
}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => {} }),
}));

const { selectWorkspace } = await import("./actions");

const workspace = (id: string): Workspace => ({
  id,
  name: id,
  url: `https://${id}.w.example.test`,
  status: "active",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable: true,
});

/** A driver whose directory lists `listed`, or throws it; returns what its recorders counted. */
function driverListing(listed: Result<Workspace[], WorkspaceListError> | Error) {
  const { metrics, counted } = capturingMetrics();
  state.driver = {
    getWorkspaceDirectory: () => ({
      list: async () => {
        if (listed instanceof Error) throw listed;
        return listed;
      },
    }),
    getConfig: () => ({ auth: { enabled: true, baseUrl: "https://studio.test" } }),
    getMetrics: () => metrics,
  } as unknown as Driver;
  return counted;
}

const SWITCHES = "clinia.studio.workspace.switches";

describe("selectWorkspace", () => {
  it("counts a switch to a listed workspace as served, under that workspace", async () => {
    const counted = driverListing({ ok: true, data: [workspace("ws1"), workspace("ws2")] });

    await expect(selectWorkspace("ws2")).resolves.toEqual({ ok: true, data: undefined });

    await expect(counted()).resolves.toEqual([
      { name: SWITCHES, value: 1, attributes: { "sli.outcome": "served", "tenant.id": "ws2" } },
    ]);
  });

  it.each<[string, Result<Workspace[], WorkspaceListError>]>([
    ["an unlisted workspace", { ok: true, data: [workspace("ws1")] }],
    ["a user signed out", { ok: false, error: "unauthenticated" }],
  ])("counts a switch to %s as served, with no workspace", async (_, listed) => {
    const counted = driverListing(listed);

    await expect(selectWorkspace("ws9")).resolves.toMatchObject({ ok: false });

    await expect(counted()).resolves.toEqual([
      { name: SWITCHES, value: 1, attributes: { "sli.outcome": "served" } },
    ]);
  });

  it.each(["workspaces_unavailable", "workspaces_rate_limited"] as const)(
    "counts a switch the directory could not answer as failed, with %s",
    async (error) => {
      const counted = driverListing({ ok: false, error });

      await expect(selectWorkspace("ws1")).resolves.toEqual({ ok: false, error });

      await expect(counted()).resolves.toEqual([
        { name: SWITCHES, value: 1, attributes: { "sli.outcome": "failed", "error.type": error } },
      ]);
    },
  );

  it("counts a switch that throws as failed, and rethrows", async () => {
    const counted = driverListing(new Error("identity provider unreachable"));

    await expect(selectWorkspace("ws1")).rejects.toThrow("identity provider unreachable");

    await expect(counted()).resolves.toEqual([
      { name: SWITCHES, value: 1, attributes: { "sli.outcome": "failed", "error.type": "other" } },
    ]);
  });
});
