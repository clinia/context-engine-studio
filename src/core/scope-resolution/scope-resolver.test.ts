import { describe, expect, it, vi } from "vitest";
import { createScopeResolver, workspaceIdClaim, workspaceIdFromApiUrl } from "./scope-resolver";

const WORKSPACE_HOST = "ws-123" + ".w.clinia.cloud";

function jwt(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode(claims)}.`;
}

describe("createScopeResolver", () => {
  it("takes the workspace from the token's workspace_id claim", async () => {
    const resolve = createScopeResolver({
      apiUrl: `https://${WORKSPACE_HOST}`,
      orgSlug: "acme",
      token: async () => jwt({ workspace_id: "ws-claimed" }),
    });

    await expect(resolve()).resolves.toEqual({ org: "acme", workspace: "ws-claimed" });
  });

  it("takes the workspace from the engine host when the token has no claim", async () => {
    const resolve = createScopeResolver({
      apiUrl: `https://${WORKSPACE_HOST}/`,
      orgSlug: undefined,
      token: async () => jwt({ sub: "client" }),
    });

    await expect(resolve()).resolves.toEqual({ org: "local", workspace: "ws-123" });
  });

  it("falls back to default for an engine elsewhere, without a token", async () => {
    const resolve = createScopeResolver({
      apiUrl: "http://localhost:8000",
      orgSlug: undefined,
      token: undefined,
    });

    await expect(resolve()).resolves.toEqual({ org: "local", workspace: "default" });
  });

  it("asks for the token once", async () => {
    const token = vi.fn(async () => jwt({ workspace_id: "ws-claimed" }));
    const resolve = createScopeResolver({
      apiUrl: "http://localhost:8000",
      orgSlug: "acme",
      token,
    });

    await resolve();
    await resolve();

    expect(token).toHaveBeenCalledTimes(1);
  });

  it("falls back while the token fails, and asks again 30 seconds later", async () => {
    let now = 0;
    const token = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("token endpoint unavailable"))
      .mockResolvedValue(jwt({ workspace_id: "ws-claimed" }));
    const resolve = createScopeResolver(
      { apiUrl: `https://${WORKSPACE_HOST}`, orgSlug: "acme", token },
      () => now,
    );

    await expect(resolve()).resolves.toEqual({ org: "acme", workspace: "ws-123" });
    now = 29_000;
    await expect(resolve()).resolves.toEqual({ org: "acme", workspace: "ws-123" });
    now = 31_000;
    await expect(resolve()).resolves.toEqual({ org: "acme", workspace: "ws-claimed" });
    expect(token).toHaveBeenCalledTimes(2);
  });

  it("resolves again after a failed resolution", async () => {
    const token = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce(jwt({ sub: "client" }))
      .mockResolvedValue(jwt({ workspace_id: "ws-claimed" }));
    const resolve = createScopeResolver({ apiUrl: "not a URL", orgSlug: "acme", token });

    await expect(resolve()).rejects.toThrow();
    await expect(resolve()).resolves.toEqual({ org: "acme", workspace: "ws-claimed" });
  });
});

describe("workspaceIdClaim", () => {
  it.each([
    ["no claim", jwt({ sub: "client" })],
    ["an empty claim", jwt({ workspace_id: "" })],
    ["a claim that is not a string", jwt({ workspace_id: 42 })],
    ["a token that is not a JWT", "opaque-token"],
  ])("is undefined for %s", (_, token) => {
    expect(workspaceIdClaim(token)).toBeUndefined();
  });
});

describe("workspaceIdFromApiUrl", () => {
  it.each([
    "https://engine.example.com",
    "https://a.b" + ".w.clinia.cloud",
    "https://w.clinia.cloud.example.com",
  ])("is undefined for %s", (url) => {
    expect(workspaceIdFromApiUrl(url)).toBeUndefined();
  });
});
