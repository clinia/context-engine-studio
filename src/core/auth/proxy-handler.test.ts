import { APIError } from "better-auth/api";
import { applySetCookies } from "better-auth/cookies";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { handleProxyRequest } from "./proxy-handler";
import { fakeIdp, signIn, STUDIO } from "./testing/fake-idp";
import type { WorkspaceDirectory } from "./workspaces";
import { ok } from "@/lib/result";
import { capturingTelemetry } from "./testing/telemetry.fixture";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const REFRESHES = "clinia.studio.auth.token.refreshes";

/** Leaves workspace tokens out: the user has no workspace to mint one for. */
const noWorkspaces: WorkspaceDirectory = { list: async () => ok([]) };

function pageRequest(
  headers: Headers,
  init: { method?: string; action?: boolean; path?: string } = {},
) {
  const request = new Headers(headers);
  if (init.action) request.set("next-action", "abc");
  return new NextRequest(`${STUDIO}${init.path ?? "/patients"}`, {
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
    const { auth } = await signIn(idp);

    const response = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(new Headers()),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe(`${STUDIO}/auth/sign-in?returnTo=%2Fpatients`);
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
      const { auth, headers } = await signIn(idp);
      const getAccessToken = vi.spyOn(auth.api, "getAccessToken");
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + later);
      const workspaces: WorkspaceDirectory = { list: async () => ok([]) };

      const response = await handleProxyRequest(
        auth,
        workspaces,
        pageRequest(new Headers({ cookie: cookies(headers.get("cookie")!) })),
        telemetry,
      );

      expect(response.headers.get("Location")).toBe(`${STUDIO}/auth/sign-in?returnTo=%2Fpatients`);
      expect(warnings.map(({ message }) => message)).not.toContain("login token unavailable");
      if (later > 0) expect(getAccessToken).not.toHaveBeenCalled();
    },
  );

  it("forwards the workspace a link names, and only from the URL", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);
    const spoofed = new Headers(headers);
    spoofed.set("x-studio-linked-workspace", "ws-spoofed");

    const linked = await handleProxyRequest(
      auth,
      noWorkspaces,
      pageRequest(spoofed, { path: "/patients?workspace=ws2" }),
      telemetry,
    );
    const unlinked = await handleProxyRequest(auth, noWorkspaces, pageRequest(spoofed), telemetry);

    expect(forwarded(linked, "x-studio-linked-workspace")).toBe("ws2");
    expect(forwarded(unlinked, "x-studio-linked-workspace")).toBeNull();
  });

  it("refreshes an expired login token, for the browser and for the page it forwards to", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);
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
    const { auth, headers } = await signIn(idp);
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

  it("forwards a page when the login token cannot be refreshed", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);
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
    const { auth, headers } = await signIn(idp);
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
    const { auth, headers } = await signIn(idp);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 6 * DAY_MS);

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(response.headers.getSetCookie().length).toBeGreaterThan(0);
    expect(idp.refreshGrants).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
  });

  it("counts nothing when getting a token fails while no refresh is due", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);
    vi.spyOn(auth.api, "getAccessToken").mockRejectedValueOnce(
      APIError.from("BAD_REQUEST", {
        message: "Failed to get a valid access token",
        code: "FAILED_TO_GET_ACCESS_TOKEN",
      }),
    );

    const response = await handleProxyRequest(auth, noWorkspaces, pageRequest(headers), telemetry);

    expect(response.headers.getSetCookie()).toEqual([]);
    await expect(counted()).resolves.toEqual([]);
    // Only the workspace switch asks for the login token; the refresh, not due, does not.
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
          "http.request.method": "GET",
          "url.path": "/patients",
        },
      },
    ]);
  });

  it("passes a page through, and decides again next time, when whether a refresh is due cannot be read", async () => {
    const idp = fakeIdp();
    const { auth, headers } = await signIn(idp);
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
    const { auth, headers } = await signIn(idp);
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
