import { describe, expect, it, vi } from "vitest";
import type { Auth } from "@/core/auth";
import { LOCAL_REQUEST_SCOPE } from "./request-scope";
import { SessionRequestScopeResolver } from "./session-request-scope";

function resolverWithSession(session: { user: { subject: string } } | null) {
  const getSession = vi.fn(async () => session);
  const auth = { api: { getSession } } as unknown as Pick<Auth, "api">;
  const headers = new Headers({ cookie: "studio.session_token=t" });
  return {
    resolver: new SessionRequestScopeResolver(auth, async () => headers),
    getSession,
    headers,
  };
}

describe("SessionRequestScopeResolver", () => {
  it("acts for the identity provider's subject", async () => {
    const { resolver, getSession, headers } = resolverWithSession({
      user: { subject: "user-123" },
    });

    const scope = await resolver.resolve();

    expect(scope).toEqual({ tenant: LOCAL_REQUEST_SCOPE.tenant, user: { id: "user-123" } });
    expect(getSession).toHaveBeenCalledWith({ headers });
  });

  it("redirects to sign-in without a session", async () => {
    const { resolver } = resolverWithSession(null);

    await expect(resolver.resolve()).rejects.toMatchObject({
      digest: expect.stringContaining("/auth/sign-in"),
    });
  });
});
