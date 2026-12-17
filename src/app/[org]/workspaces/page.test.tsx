import { beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceSelection } from "@/components/workspace-selection";
import { NEXT_PARAM } from "@/lib/routes";

import OrgWorkspacesPage from "./page";

const listed = vi.hoisted(() => ({ value: undefined as unknown }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/core/driver", () => ({ getDriver: () => ({}) }));
vi.mock("@/lib/workspaces/list", () => ({ readWorkspaceList: async () => listed.value }));
vi.mock("@/components/workspace-selection", () => ({ WorkspaceSelection: () => null }));

const DATA = {
  consoleUrl: "https://console.example.test",
  workspaces: [
    { id: "ws1", name: "Main", status: "active", org: { id: "o1", slug: "acme", name: "Acme" } },
    { id: "ws2", name: "Lab", status: "active", org: { id: "o2", slug: "beta", name: "Beta" } },
  ],
};

function open(org: string, search: Record<string, string> = {}) {
  return OrgWorkspacesPage({
    params: Promise.resolve({ org }),
    searchParams: Promise.resolve(search),
  });
}

beforeEach(() => {
  listed.value = { ok: true, data: DATA };
});

describe("OrgWorkspacesPage", () => {
  it("shows the selection page with every organization's workspaces", async () => {
    const page = await open("acme");

    expect(page.type).toBe(WorkspaceSelection);
    expect(page.props).toEqual({ list: { ok: true, data: DATA }, next: undefined });
  });

  it("passes the path to continue at to the selection page", async () => {
    const page = await open("acme", { [NEXT_PARAM]: "/patients/p1" });

    expect(page.props.next).toBe("/patients/p1");
  });

  it("is not found with sign-in off", async () => {
    listed.value = { ok: true, data: undefined };

    await expect(open("acme")).rejects.toMatchObject({
      digest: expect.stringContaining("NEXT_HTTP_ERROR_FALLBACK;404"),
    });
  });

  it("shows the selection page's error when the list cannot be read", async () => {
    listed.value = { ok: false, error: "workspaces_unavailable" };

    const page = await open("acme");

    expect(page.props).toEqual({
      list: { ok: false, error: "workspaces_unavailable" },
      next: undefined,
    });
  });

  it("redirects to the selection page for an organization with none of the user's workspaces", async () => {
    await expect(open("gamma", { [NEXT_PARAM]: "/patients/p1" })).rejects.toMatchObject({
      digest: expect.stringContaining(";/?unavailable=org_not_found&next=%2Fpatients%2Fp1;"),
    });
  });
});
