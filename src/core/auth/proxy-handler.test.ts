import { APIError } from "better-auth/api";
import { applySetCookies } from "better-auth/cookies";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetSharedRefreshes } from "./login-token";
import { handleProxyRequest } from "./proxy-handler";
import { fakeIdp, signIn, STUDIO } from "./testing/fake-idp";
import type { Workspace, WorkspaceDirectory } from "./workspaces";
import { err, ok } from "@/lib/result";
import { capturingTelemetry } from "./testing/telemetry.fixture";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const REFRESHES = "clinia.studio.auth.token.refreshes";

/** Leaves workspace tokens out: the user has no workspace to mint one for. */
const noWorkspaces: WorkspaceDirectory = { list: async () => ok([]) };

const unlisted: WorkspaceDirectory = { list: async () => err("workspaces_unavailable") };

function workspace(id: string, org: string, issuable = true): Workspace {
  return {
    id,
    name: id,
    url: `https://${id}.w.example.test`,
    status: "active",
    org: { id: org, name: org, slug: org },
    issuable,
  };
}

const directory = (...workspaces: Workspace[]): WorkspaceDirectory => ({
  list: async () => ok(workspaces),
});

/**
 * Signs in with the identity check out of the way: these tests move the clock past its interval
 * and look at the login token and the workspace paths.
 */
async function signInUnchecked(idp: ReturnType<typeof fakeIdp>) {
  const { auth, headers } = await signIn(idp);
  vi.spyOn(auth.api, "identityCheckDue").mockResolvedValue(false);
  vi.spyOn(auth.api, "identityStale").mockResolvedValue(false);
  return { auth, headers };
}

function pageRequest(
  headers: Headers,
  init: { method?: string; action?: boolean; prefetch?: boolean; path?: string } = {},
) {
  const request = new Headers(headers);
  if (init.action) request.set("next-action", "abc");
  if (init.prefetch) request.set("next-router-prefetch", "1");
  return new NextRequest(`${STUDIO}${init.path ?? "/"}`, {
    method: init.method ?? "GET",
    headers: request,
  });
}

/** A header the proxy forwards to the page; `null` when absent from the forwarded request. */
const forwarded = (response: Response, name: string) =>
  response.headers.get(`x-middleware-request-${name}`);

describe("handleProxyRequest", () => {
  let { telemetry, counted, warnings } = capturingTelemetry();
  beforeEach(() => {
    forgetSharedRefreshes();
    ({ telemetry, counted, warnings } = capturingTelemetry());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("passes a page through while the login token is valid", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(response.headers.getSetCookie()).toEqual([]);
    expect(forwarded(response, "cookie")).toBe(headers.get("cookie"));
    expect(idp.refreshGrants).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
  });

  it("sends a request without a session to sign-in", async () => {
    const idp = fakeIdp();
    const { auth } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(new Headers()),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe(`${STUDIO}/auth/sign-in?returnTo=%2F`);
    await expect(counted()).resolves.toEqual([]);
  });

  it.each([
    ["has expired", (cookie: string) => cookie, 8 * DAY_MS],
    [
      "carries no OAuth account",
      (cookie: string) =>
        cookie
          .split("; ")
          .filter((pair) => !pair.includes("account_data"))
          .join("; "),
      0,
    ],
  ])(
    "sends a page whose session %s to sign-in, without asking for a login token",
    async (_, cookies, later) => {
      const idp = fakeIdp();
      const { auth, headers } = await signInUnchecked(idp);
      const getAccessToken = vi.spyOn(auth.api, "getAccessToken");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + later);
      const workspaces: WorkspaceDirectory = { list: async () => err("unauthenticated") };

      const response = await handleProxyRequest(
        auth,
        workspaces,
        pageRequest(new Headers({ cookie: cookies(headers.get("cookie")!) }), {
          path: "/acme/workspaces/ws1",
        }),
        telemetry,
      );

      expect(response.headers.get("Location")).toBe(
        `${STUDIO}/auth/sign-in?returnTo=%2Facme%2Fworkspaces%2Fws1`,
      );
      expect(warnings.map(({ message }) => message)).not.toContain("login token unavailable");
      if (later > 0) expect(getAccessToken).not.toHaveBeenCalled();
    },
  );

  it("forwards the workspace the path names, and only from the path", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    const spoofed = new Headers(headers);
    spoofed.set("x-studio-linked-workspace", "ws-spoofed");

    const linked = await handleProxyRequest(
      auth,
      unlisted,
      pageRequest(spoofed, { path: "/acme/workspaces/ws2/patients" }),
      telemetry,
    );
    const unlinked = await handleProxyRequest(
      auth,
      unlisted,
      pageRequest(spoofed, { path: "/onboarding" }),
      telemetry,
    );

    expect(linked.headers.get("Location")).toBeNull();
    expect(forwarded(linked, "x-studio-linked-workspace")).toBe("ws2");
    expect(forwarded(unlinked, "x-studio-linked-workspace")).toBeNull();
  });

  it("lets a page through to a listed workspace under its organization", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      directory(workspace("ws1", "acme"), workspace("ws2", "acme")),
      pageRequest(headers, { path: "/acme/workspaces/ws2/patients" }),
      telemetry,
    );

    // On to the workspace authorization the page needs, not to another scope.
    expect(response.headers.get("Location")).not.toMatch(new RegExp(`^${STUDIO}`));
  });

  it.each([
    [
      "the workspace's organization",
      "/other/workspaces/ws2/patients/p-1?tab=2",
      "/acme/workspaces/ws2/patients/p-1?tab=2",
    ],
    ["the workspace a link names", "/?workspace=ws2&tab=2", "/acme/workspaces/ws2?tab=2"],
    [
      "the workspace a link names, keeping the page",
      "/patients?workspace=ws2",
      "/acme/workspaces/ws2/patients",
    ],
    [
      "the path of an earlier shape",
      "/acme/ws2/patients?tab=2",
      "/acme/workspaces/ws2/patients?tab=2",
    ],
    ["the organization's Models", "/acme/workspaces/ws2/models", "/acme/models"],
    [
      "the selection page, to continue",
      "/patients/p-1/ingestions",
      "/?next=%2Fpatients%2Fp-1%2Fingestions",
    ],
    ["the selection page, for several organizations' Models", "/models", "/"],
    [
      "the selection page, when the path's workspace is unknown",
      "/acme/workspaces/ws9/patients",
      "/?unavailable=not_found",
    ],
    [
      "the selection page, when the path's workspace is not issuable",
      "/beta/workspaces/ws3",
      "/?unavailable=not_issuable",
    ],
    [
      "the selection page, when the path's workspace is not active",
      "/acme/workspaces/ws5",
      "/?unavailable=inactive",
    ],
    [
      "the selection page, when the link's is unknown",
      "/?workspace=ws9",
      "/?unavailable=not_found",
    ],
    [
      "the selection page, when the link's organization cannot start a path",
      "/?workspace=ws4",
      "/?unavailable=not_found",
    ],
    ["the selection page, for an unknown organization", "/gamma", "/?unavailable=org_not_found"],
    [
      "the selection page, for an unknown organization's workspaces",
      "/gamma/workspaces",
      "/?unavailable=org_not_found",
    ],
    ["the same page, for an empty link", "/acme/workspaces/ws2?workspace=", "/acme/workspaces/ws2"],
  ])("redirects a page to %s", async (_, path, location) => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    const response = await handleProxyRequest(
      auth,
      directory(
        workspace("ws1", "acme"),
        workspace("ws2", "acme"),
        workspace("ws3", "beta", false),
        workspace("ws4", "patients"),
        { ...workspace("ws5", "acme"), status: "disabled" },
      ),
      pageRequest(headers, { path }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe(`${STUDIO}${location}`);
    // With the refreshed login token.
    expect(idp.refreshGrants).toEqual(["login-refresh-token-1"]);
    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
  });

  it.each([
    "/",
    "/?unavailable=refused",
    "/?workspace=",
    "/acme",
    "/acme/workspaces",
    "/acme/models",
  ])("lets %s through, with no workspace token work", async (path) => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    const getAccessToken = vi.spyOn(auth.api, "getAccessToken");

    const response = await handleProxyRequest(
      auth,
      directory(workspace("ws1", "acme")),
      pageRequest(headers, { path }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(getAccessToken).not.toHaveBeenCalled();
  });

  it("sends /models to the Models of the user's only organization", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      directory(workspace("ws1", "acme"), workspace("ws2", "acme"), workspace("ws4", "patients")),
      pageRequest(headers, { path: "/settings/models?tab=2" }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe(`${STUDIO}/acme/models?tab=2`);
  });

  it("expires the selected workspace cookie that older versions wrote", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    const selected = new Headers(headers);
    selected.set("cookie", `${headers.get("cookie")}; studio.workspace=ws2`);

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(selected), telemetry);

    expect(response.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(/^studio\.workspace=; Path=\/; Max-Age=0/),
    );
  });

  it.each([
    ["a prefetch", { prefetch: true }],
    ["a server action", { action: true }],
    ["a POST", { method: "POST" }],
  ])("never redirects %s to another scope", async (_, init) => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      directory(workspace("ws1", "acme")),
      pageRequest(headers, { ...init, path: "/other/workspaces/ws1/patients" }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBeNull();
  });

  it("lets a page through whose path is malformed", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      unlisted,
      pageRequest(headers, { path: "/a%/b" }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBeNull();
    expect(forwarded(response, "x-studio-linked-workspace")).toBeNull();
  });

  it("leaves the client navigation param out of a redirect and of sign-in", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    const navigation = { path: "/patients?_rsc=abc&tab=2" };
    const rsc = new Headers(headers);
    rsc.set("rsc", "1");

    const redirected = await handleProxyRequest(
      auth,
      directory(workspace("ws1", "acme")),
      pageRequest(rsc, navigation),
      telemetry,
    );
    const signedOut = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(new Headers({ rsc: "1" }), navigation),
      telemetry,
    );

    expect(redirected.headers.get("Location")).toBe(`${STUDIO}/?next=%2Fpatients%3Ftab%3D2`);
    expect(signedOut.headers.get("Location")).toBe(
      `${STUDIO}/auth/sign-in?returnTo=%2Fpatients%3Ftab%3D2`,
    );
  });

  it("lets a page through when the workspace list cannot be read", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);

    const response = await handleProxyRequest(
      auth,
      unlisted,
      pageRequest(headers, { path: "/other/workspaces/ws2" }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBeNull();
  });

  it("refreshes an expired login token, for the browser and for the page it forwards to", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(idp.refreshGrants).toEqual(["login-refresh-token-1"]);
    const setCookies = response.headers.getSetCookie();
    expect(setCookies.length).toBeGreaterThan(0);
    const page = await auth.api.getAccessToken({
      body: { useAccountCookie: true },
      headers: new Headers({ cookie: forwarded(response, "cookie")! }),
    });
    expect(page.accessToken).toBe("login-access-token-2");
    const browserHeaders = new Headers(headers);
    applySetCookies(browserHeaders, setCookies);
    const browser = await auth.api.getAccessToken({
      body: { useAccountCookie: true },
      headers: browserHeaders,
    });
    expect(browser.accessToken).toBe("login-access-token-2");
    expect(idp.refreshGrants).toHaveLength(1);
    await expect(counted()).resolves.toEqual([
      { name: REFRESHES, value: 1, attributes: { "sli.outcome": "served" } },
    ]);
  });

  it("refreshes once for concurrent pages, and again for none still carrying the old cookies", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    const [first, second] = await Promise.all([
      handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry),
      handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry),
    ]);
    const late = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(idp.refreshGrants).toEqual(["login-refresh-token-1"]);
    for (const response of [first, second, late]) {
      expect(response.headers.getSetCookie()).toEqual(first.headers.getSetCookie());
    }
    await expect(counted()).resolves.toEqual([
      { name: REFRESHES, value: 1, attributes: { "sli.outcome": "served" } },
    ]);
  });

  it("refreshes once for concurrent pages on two workspace paths, which carry different token cookies", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);
    const onPath = (workspaceId: string) => {
      const cookies = new Headers(headers);
      cookies.set(
        "cookie",
        `${headers.get("cookie")}; studio.workspace_token=token-${workspaceId}`,
      );
      return pageRequest(cookies, { path: `/org1/workspaces/${workspaceId}` });
    };

    const [first, second] = await Promise.all([
      handleProxyRequest(auth, unlisted, onPath("ws1"), telemetry),
      handleProxyRequest(auth, unlisted, onPath("ws2"), telemetry),
    ]);

    expect(idp.refreshGrants).toEqual(["login-refresh-token-1"]);
    for (const response of [first, second]) {
      const setCookies = response.headers.getSetCookie();
      expect(setCookies.some((cookie) => cookie.includes("account_data=ey"))).toBe(true);
    }
    await expect(counted()).resolves.toEqual([
      { name: REFRESHES, value: 1, attributes: { "sli.outcome": "served" } },
    ]);
  });

  it("forwards a page when the login token cannot be refreshed", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    idp.fetch.mockImplementation(async () =>
      Response.json({ error: "invalid_grant" }, { status: 400 }),
    );
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(response.headers.get("Location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(counted()).resolves.toEqual([
      {
        name: REFRESHES,
        value: 1,
        attributes: { "sli.outcome": "failed", "error.type": "refused" },
      },
    ]);
    expect(warnings).toContainEqual({
      message: "login token refresh failed",
      attributes: { "error.type": "refused" },
    });
  });

  it("counts nothing when the request carries no OAuth account to refresh", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    const withoutAccount = headers
      .get("cookie")!
      .split("; ")
      .filter((cookie) => !cookie.includes("account_data"))
      .join("; ");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(new Headers({ cookie: withoutAccount })),
      telemetry,
    );

    expect(idp.refreshGrants).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
    expect(warnings.map(({ message }) => message)).not.toContain("login token refresh failed");
  });

  it("counts nothing when only the session cookies are set again", async () => {
    const idp = fakeIdp(undefined, { expiresIn: 30 * 24 * 60 * 60 });
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * DAY_MS);

    const response = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(headers, { action: true, method: "POST", path: "/acme/workspaces/ws1" }),
      telemetry,
    );

    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    expect(idp.refreshGrants).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
  });

  it("counts nothing when getting a token fails while no refresh is due", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.spyOn(auth.api, "getAccessToken").mockRejectedValueOnce(
      APIError.from("BAD_REQUEST", {
        message: "Failed to get a valid access token",
        code: "FAILED_TO_GET_ACCESS_TOKEN",
      }),
    );

    const response = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(headers, { action: true, method: "POST", path: "/acme/workspaces/ws1" }),
      telemetry,
    );

    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
    // Only the workspace token asks for the login token; the refresh, not due, does not.
    expect(warnings).toEqual([
      {
        message: "login token unavailable",
        attributes: {
          "error.message": "Failed to get a valid access token",
          "error.type": "FAILED_TO_GET_ACCESS_TOKEN",
        },
      },
      {
        message: "forwarding without a workspace token",
        attributes: {
          "error.type": "token_unavailable",
          "http.request.method": "POST",
          "url.path": "/acme/workspaces/ws1",
        },
      },
    ]);
  });

  it("passes a page through, and decides again next time, when whether a refresh is due cannot be read", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    let contextReads = 0;
    const failing = {
      ...auth,
      get $context() {
        contextReads++;
        return Promise.reject(new Error("context unavailable"));
      },
    };

    const first = await handleProxyRequest(failing, noWorkspaces, pageRequest(headers), telemetry);
    const second = await handleProxyRequest(failing, noWorkspaces, pageRequest(headers), telemetry);

    for (const response of [first, second]) {
      expect(response.headers.get("Location")).toBeNull();
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(forwarded(response, "cookie")).toBe(headers.get("cookie"));
    }
    expect(contextReads).toBe(2);
    expect(idp.refreshGrants).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
  });

  it.each([
    ["a server action", { action: true }],
    ["a POST", { method: "POST" }],
  ])("refreshes an expired login token for %s too", async (_, init) => {
    const idp = fakeIdp();
    const { auth, headers } = await signInUnchecked(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + HOUR_MS);

    const response = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(headers, init),
      telemetry,
    );

    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    expect(idp.refreshGrants).toEqual(["login-refresh-token-1"]);
    await expect(counted()).resolves.toEqual([
      { name: REFRESHES, value: 1, attributes: { "sli.outcome": "served" } },
    ]);
  });
});
