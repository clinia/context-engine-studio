import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { classifyPath, redirectToResolvedScope } from "./scope-redirect";

const STUDIO = "https://studio.test";
const SCOPE = { org: "acme", workspace: "ws1" };

function request(path: string, headers: Record<string, string> = {}, method = "GET") {
  return new NextRequest(`${STUDIO}${path}`, { method, headers });
}

describe("redirectToResolvedScope", () => {
  it.each([
    ["/", "/acme/workspaces/ws1"],
    ["/acme", "/acme/workspaces/ws1"],
    ["/acme/workspaces", "/acme/workspaces/ws1"],
    ["/acme/workspaces/?tab=2", "/acme/workspaces/ws1?tab=2"],
    ["/patients", "/acme/workspaces/ws1/patients"],
    ["/patients/p-1/ingestions?tab=2", "/acme/workspaces/ws1/patients/p-1/ingestions?tab=2"],
    ["/models", "/acme/models"],
    ["/settings/models", "/acme/models"],
    ["/acme/ws1/patients?tab=2", "/acme/workspaces/ws1/patients?tab=2"],
    ["/acme/ws1/models", "/acme/models"],
    ["/acme/workspaces/ws1/models", "/acme/models"],
    ["/local/workspaces/default/patients/p-1", "/acme/workspaces/ws1?unavailable=not_found"],
    ["/acme/workspaces/ws2", "/acme/workspaces/ws1?unavailable=not_found"],
    ["/other/workspaces/ws1/patients?tab=2", "/acme/workspaces/ws1/patients?tab=2"],
    ["/other", "/acme/workspaces/ws1?unavailable=org_not_found"],
    ["/other/models", "/acme/workspaces/ws1?unavailable=org_not_found"],
    ["/other/workspaces", "/acme/workspaces/ws1?unavailable=org_not_found"],
    ["/patients?_rsc=abc&tab=2", "/acme/workspaces/ws1/patients?tab=2"],
    [
      "/acme/workspaces/ws1/patients/p-1/chat/c1?q=1",
      "/acme/workspaces/ws1/patients/p-1/chats/c1?q=1",
    ],
    [
      "/acme/workspaces/ws1/patients/p-1/resolution",
      "/acme/workspaces/ws1/patients/p-1/resolutions",
    ],
    ["/patients/p-1/chat/c1?q=1", "/acme/workspaces/ws1/patients/p-1/chats/c1?q=1"],
    ["/patients/p-1/resolution", "/acme/workspaces/ws1/patients/p-1/resolutions"],
    ["/acme/ws1/patients/p-1/chat/c1", "/acme/workspaces/ws1/patients/p-1/chats/c1"],
  ])("redirects %s to %s", async (path, location) => {
    const response = await redirectToResolvedScope(request(path), async () => SCOPE);

    expect(response?.status).toBe(307);
    expect(response?.headers.get("Location")).toBe(`${STUDIO}${location}`);
  });

  it.each([
    "/acme/workspaces/ws1/patients",
    "/acme/workspaces/ws1/patients/p-1/chats/c1",
    "/acme/workspaces/ws1/patients/p-1/resolutions",
    "/acme/workspaces/ws1/api/patients/p-1/chat",
    "/acme/models",
    "/onboarding",
    "/api/chat",
    "/.well-known/x/y",
  ])("lets %s through", async (path) => {
    expect(await redirectToResolvedScope(request(path), async () => SCOPE)).toBeUndefined();
  });

  it.each([
    [
      "a prefetch",
      request("/acme/workspaces/ws1/patients/p-1/chat/c1", { "next-router-prefetch": "1" }),
    ],
    ["a prefetch", request("/patients", { "next-router-prefetch": "1" })],
    ["a server action", request("/patients", { "next-action": "abc" }, "POST")],
    ["a POST", request("/patients", {}, "POST")],
  ])("never redirects %s, nor resolves the scope for it", async (_, incoming) => {
    const resolve = vi.fn(async () => SCOPE);

    expect(await redirectToResolvedScope(incoming, resolve)).toBeUndefined();
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("classifyPath", () => {
  it.each([
    ["/acme/workspaces/ws1/patients/p-1/chat/c1", "/acme/workspaces/ws1/patients/p-1/chats/c1"],
    [
      "/acme/workspaces/ws1/patients/p-1/resolution",
      "/acme/workspaces/ws1/patients/p-1/resolutions",
    ],
  ])("moves %s, whatever the scope's access, to %s", (path, to) => {
    expect(classifyPath(path)).toEqual({ kind: "moved", to });
  });

  it("names a legacy patient page by its current name", () => {
    expect(classifyPath("/patients/p-1/resolution")).toEqual({
      kind: "legacy",
      rest: "/patients/p-1/resolutions",
    });
  });
});
