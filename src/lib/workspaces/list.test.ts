import { afterEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/core/auth";
import type { Driver } from "@/core/driver";
import { readWorkspaceList } from "./list";

const request = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => request.headers }));

const workspace = (id: string, issuable = true): Workspace => ({
  id,
  name: id,
  url: `https://${id}.w.example.test`,
  status: "active",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable,
});
const WORKSPACES = [workspace("ws1"), workspace("ws2"), workspace("ws3", false)];

function driverListing(workspaces: Workspace[]): Driver {
  return {
    getWorkspaceDirectory: () => ({ list: async () => ({ ok: true, data: workspaces }) }),
    getConfig: () => ({
      auth: {
        enabled: true,
        baseUrl: "https://studio.test",
        cookieSecret: "s",
        oauth: { issuer: "https://console.example.test", clientId: "c", clientSecret: "s" },
      },
    }),
  } as unknown as Driver;
}

afterEach(() => {
  request.headers = new Headers();
});

describe("readWorkspaceList", () => {
  it("opens no workspace outside a scope", async () => {
    const listed = await readWorkspaceList(driverListing(WORKSPACES));

    expect(listed.ok && listed.data).toMatchObject({ activeId: null, linked: null });
  });

  it("opens the workspace the path names", async () => {
    request.headers = new Headers({ "x-studio-linked-workspace": "ws2" });

    const listed = await readWorkspaceList(driverListing(WORKSPACES));

    expect(listed.ok && listed.data).toMatchObject({
      activeId: "ws2",
      linked: { id: "ws2", available: true },
    });
  });

  it.each([
    ["is not listed", "ws9"],
    ["cannot be issued a token", "ws3"],
  ])("opens no workspace when the path's one %s", async (_, linkedId) => {
    request.headers = new Headers({ "x-studio-linked-workspace": linkedId });

    const listed = await readWorkspaceList(driverListing(WORKSPACES));

    expect(listed.ok && listed.data).toMatchObject({
      activeId: null,
      linked: { id: linkedId, available: false },
    });
  });
});
