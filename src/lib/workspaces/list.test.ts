import { afterEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/core/auth";
import type { Driver } from "@/core/driver";
import { readWorkspaceList } from "./list";

const request = vi.hoisted(() => ({
  headers: new Headers(),
  cookies: new Map<string, string>(),
}));
vi.mock("next/headers", () => ({
  headers: async () => request.headers,
  cookies: async () => ({
    get: (name: string) => {
      const value = request.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

const workspace = (id: string, issuable = true): Workspace => ({
  id,
  name: id,
  url: `https://${id}.w.example.test`,
  status: "active",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable,
});
const WORKSPACES = [workspace("ws1"), workspace("ws2"), workspace("ws3", false)];

function driverListing(workspaces: Workspace[], tokenWorkspaceId?: string): Driver {
  return {
    getAuth: () => ({
      api: {
        readWorkspaceToken: async () =>
          tokenWorkspaceId === undefined ? null : { workspaceId: tokenWorkspaceId },
      },
    }),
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
  request.cookies.clear();
});

describe("readWorkspaceList", () => {
  it("opens the selected workspace", async () => {
    request.cookies.set("studio.workspace", "ws2");

    const listed = await readWorkspaceList(driverListing(WORKSPACES));

    expect(listed.ok && listed.data).toMatchObject({ activeId: "ws2", linked: null });
  });

  it("opens the workspace a link names over the selected one", async () => {
    request.cookies.set("studio.workspace", "ws1");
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
  ])("keeps the selected workspace when the linked one %s", async (_, linkedId) => {
    request.cookies.set("studio.workspace", "ws2");
    request.headers = new Headers({ "x-studio-linked-workspace": linkedId });

    const listed = await readWorkspaceList(driverListing(WORKSPACES));

    expect(listed.ok && listed.data).toMatchObject({
      activeId: "ws2",
      linked: { id: linkedId, available: false },
    });
  });

  it("opens the workspace of the token the request carries over the selected one", async () => {
    request.cookies.set("studio.workspace", "ws2");

    const listed = await readWorkspaceList(driverListing(WORKSPACES, "ws1"));

    expect(listed.ok && listed.data).toMatchObject({ activeId: "ws1" });
  });
});
