import { silentLogger } from "@/persistence/postgres/database/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { createAuth, type SignInConfig } from "./auth";
import { gate } from "./gate";
import { handleAuthRequest } from "./route-handler";
import { safeReturnTo, startSignIn } from "./sign-in";
import { noopSliMetricsRecorder } from "@/core/observability/metrics";
import { capturingTelemetry } from "./testing/telemetry.fixture";

const ISSUER = "https://idp.test";
const STUDIO = "https://studio.test";
const FIRST_SECRET_VALUE = "first-0123456789abcdef0123456789abcdef";
const OTHER_SECRET_VALUE = "other-0123456789abcdef0123456789abcdef";

function config(cookieSecret = FIRST_SECRET_VALUE): SignInConfig {
  return {
    enabled: true,
    baseUrl: STUDIO,
    cookieSecret,
    oauth: {
      issuer: ISSUER,
      clientId: "studio-client",
      clientSecret: "studio-secret",
    },
    engine: { urlOverride: undefined, tenantHeader: undefined },
  };
}

/** An unsigned ID token; the fake provider publishes no key set, so it is read, not verified. */
function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ iss: ISSUER, aud: "studio-client", ...claims })}.`;
}

/**
 * A minimal OIDC provider answering discovery, token and userinfo requests.
 * - UserInfo answers 503: sign-in must read the profile from the ID token.
 */
function fakeIdp() {
  const tokenRequests: URLSearchParams[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    switch (`${url.origin}${url.pathname}`) {
      case `${ISSUER}/.well-known/openid-configuration`:
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/api/auth/oauth2/authorize`,
          token_endpoint: `${ISSUER}/api/auth/oauth2/token`,
          userinfo_endpoint: `${ISSUER}/api/auth/oauth2/userinfo`,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      case `${ISSUER}/api/auth/oauth2/token`: {
        const body = input instanceof Request ? await input.text() : String(init?.body);
        tokenRequests.push(new URLSearchParams(body));
        return Response.json({
          access_token: "console-access-token",
          refresh_token: "console-refresh-token",
          id_token: idToken({ sub: "user-123", email: "ada@example.com", name: "Ada" }),
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid email offline_access workspace:read read write",
        });
      }
      case `${ISSUER}/api/auth/oauth2/userinfo`:
        return Response.json({ code: "UNAVAILABLE" }, { status: 503 });
      default:
        return new Response("not found", { status: 404 });
    }
  });
  return { fetch, tokenRequests };
}

function cookieHeader(setCookies: string[]): string {
  return setCookies
    .map((c) => c.split(";")[0])
    .filter((pair) => !pair.endsWith("="))
    .join("; ");
}

/** Signs in through the fake provider; returns the session cookies and the callback response. */
async function signIn(auth: ReturnType<typeof createAuth>) {
  const start = await startSignIn(auth, "/patients", noopSliMetricsRecorder);
  const authorizeUrl = new URL(start.headers.get("Location")!);
  const callback = await auth.handler(
    new Request(
      `${STUDIO}/auth/callback/clinia?code=the-code&state=${authorizeUrl.searchParams.get("state")}`,
      { headers: { cookie: cookieHeader(start.headers.getSetCookie()) } },
    ),
  );
  return { start, authorizeUrl, callback, cookies: cookieHeader(callback.headers.getSetCookie()) };
}

describe("createAuth", () => {
  let idp: ReturnType<typeof fakeIdp>;

  beforeEach(() => {
    idp = fakeIdp();
    vi.stubGlobal("fetch", idp.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("sends the browser to the authorize endpoint with PKCE, the scopes and no resource", async () => {
    const { start, authorizeUrl } = await signIn(createAuth(config(), silentLogger));

    expect(start.status).toBe(302);
    expect(`${authorizeUrl.origin}${authorizeUrl.pathname}`).toBe(
      `${ISSUER}/api/auth/oauth2/authorize`,
    );
    const params = authorizeUrl.searchParams;
    expect(params.get("client_id")).toBe("studio-client");
    expect(params.get("redirect_uri")).toBe(`${STUDIO}/auth/callback/clinia`);
    expect(params.get("scope")).toBe("openid email offline_access workspace:read read write");
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge")).toBeTruthy();
    expect(params.has("resource")).toBe(false);
  });

  it("sends the browser to the sign-in error page when discovery fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("unavailable", { status: 503 })),
    );
    const { telemetry, counted } = capturingTelemetry();

    const start = await startSignIn(createAuth(config(), silentLogger), "/patients", telemetry.sli);

    expect(start.status).toBe(302);
    expect(start.headers.get("Location")).toBe("/auth/sign-in/error?error=provider_unavailable");
    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.starts",
        value: 1,
        attributes: { "studio.sign_in.start": "provider_unavailable" },
      },
    ]);
  });

  it("counts a start that reaches the identity provider", async () => {
    const { telemetry, counted } = capturingTelemetry();

    await startSignIn(createAuth(config(), silentLogger), "/patients", telemetry.sli);

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.starts",
        value: 1,
        attributes: { "studio.sign_in.start": "redirected" },
      },
    ]);
  });

  it("counts a callback with an unknown state as failed, by its reason", async () => {
    const { telemetry, counted, warnings } = capturingTelemetry();

    await handleAuthRequest(
      createAuth(config(), silentLogger),
      new Request(`${STUDIO}/auth/callback/clinia?code=the-code&state=unknown`),
      telemetry,
    );

    await expect(counted()).resolves.toEqual([
      {
        name: "clinia.studio.auth.sign_in.completions",
        value: 1,
        attributes: { "sli.outcome": "failed", "error.type": "state_mismatch" },
      },
    ]);
    expect(warnings).toEqual([
      { message: "sign-in callback failed", attributes: { "error.type": "state_mismatch" } },
    ]);
  });

  it("exchanges the code as a confidential client and returns to the requested path", async () => {
    const { callback } = await signIn(createAuth(config(), silentLogger));

    expect(callback.status).toBe(302);
    expect(callback.headers.get("Location")).toBe("/patients");
    const [tokenRequest] = idp.tokenRequests;
    expect(tokenRequest.get("client_secret")).toBe("studio-secret");
    expect(tokenRequest.get("code_verifier")).toBeTruthy();
  });

  it("sends a callback that fails, such as with an unknown state, to the sign-in error page", async () => {
    const callback = await createAuth(config(), silentLogger).handler(
      new Request(`${STUDIO}/auth/callback/clinia?code=the-code&state=unknown`),
    );

    expect(callback.status).toBe(302);
    expect(callback.headers.get("Location")).toMatch(/^\/auth\/sign-in\/error\?error=/);
  });

  it("keeps the session and the account in HttpOnly, Secure, SameSite=Lax cookies", async () => {
    const { callback } = await signIn(createAuth(config(), silentLogger));

    const setCookies = callback.headers.getSetCookie();
    expect(setCookies.length).toBeGreaterThan(0);
    for (const cookie of setCookies) {
      expect(cookie).toMatch(/^__Secure-studio\./);
      expect(cookie).toMatch(/; HttpOnly/i);
      expect(cookie).toMatch(/; Secure/i);
      expect(cookie).toMatch(/; SameSite=Lax/i);
    }
    const account = setCookies.find((c) => c.startsWith("__Secure-studio.account_data"));
    const session = setCookies.find((c) => c.startsWith("__Secure-studio.session_token"));
    expect(account?.match(/Max-Age=(\d+)/)?.[1]).toBe(session?.match(/Max-Age=(\d+)/)?.[1]);
  });

  it("puts no token in clear text in a cookie", async () => {
    const { callback } = await signIn(createAuth(config(), silentLogger));

    const all = callback.headers.getSetCookie().join("\n");
    expect(all).not.toContain("console-access-token");
    expect(all).not.toContain("console-refresh-token");
  });

  it("reads the identity provider's subject from the ID token into the session", async () => {
    const auth = createAuth(config(), silentLogger);
    const { cookies } = await signIn(auth);

    const session = await auth.api.getSession({ headers: new Headers({ cookie: cookies }) });
    expect(session?.user.subject).toBe("user-123");
    expect(session?.user.email).toBe("ada@example.com");
  });

  it("keeps the refresh token server-side, readable through auth.api", async () => {
    const auth = createAuth(config(), silentLogger);
    const { cookies } = await signIn(auth);

    const account = await auth.api.getAccessToken({
      body: { useAccountCookie: true },
      headers: new Headers({ cookie: cookies }),
    });
    expect(account.accessToken).toBe("console-access-token");
  });

  describe("cookie secret", () => {
    it("signs every user out when it changes", async () => {
      const { cookies } = await signIn(createAuth(config(), silentLogger));

      const other = createAuth(config(OTHER_SECRET_VALUE), silentLogger);
      const session = await other.api.getSession({ headers: new Headers({ cookie: cookies }) });
      expect(session).toBeNull();
    });

    it("ignores a BETTER_AUTH_SECRET in the environment", async () => {
      const { cookies } = await signIn(createAuth(config(), silentLogger));

      vi.stubEnv("BETTER_AUTH_SECRET", FIRST_SECRET_VALUE);
      const other = createAuth(config(OTHER_SECRET_VALUE), silentLogger);
      const session = await other.api.getSession({ headers: new Headers({ cookie: cookies }) });
      expect(session).toBeNull();
    });
  });
});

describe("gate", () => {
  beforeEach(() => vi.stubGlobal("fetch", fakeIdp().fetch));
  afterEach(() => vi.unstubAllGlobals());

  it("sends a request without a session cookie to sign-in, keeping the path to return to", () => {
    const response = gate(new NextRequest(`${STUDIO}/patients/p1?tab=chat`));
    expect(response?.headers.get("Location")).toBe(
      `${STUDIO}/auth/sign-in?returnTo=%2Fpatients%2Fp1%3Ftab%3Dchat`,
    );
  });

  it("lets a request with a session cookie through", async () => {
    const { cookies } = await signIn(createAuth(config(), silentLogger));

    const response = gate(new NextRequest(`${STUDIO}/patients`, { headers: { cookie: cookies } }));
    expect(response).toBeUndefined();
  });
});

describe("handleAuthRequest", () => {
  const handler = vi.fn(async () => new Response("handled"));
  const route = (req: Request) =>
    handleAuthRequest({ handler }, req, capturingTelemetry().telemetry);

  afterEach(() => handler.mockClear());

  it.each([
    ["GET", "/auth/callback/clinia?code=c&state=s"],
    ["POST", "/auth/sign-out"],
  ])("forwards %s %s", async (method, path) => {
    const res = await route(new Request(`${STUDIO}${path}`, { method }));
    expect(await res.text()).toBe("handled");
  });

  it.each([
    ["POST", "/auth/get-access-token"],
    ["POST", "/auth/refresh-token"],
    ["GET", "/auth/list-accounts"],
    ["GET", "/auth/account-info"],
    ["POST", "/auth/sign-in/social"],
    ["GET", "/auth/sign-out"],
  ])("answers 404 for %s %s", async (method, path) => {
    const res = await route(new Request(`${STUDIO}${path}`, { method }));
    expect(res.status).toBe(404);
    expect(handler).not.toHaveBeenCalled();
  });

  it("answers 404 when sign-in is disabled, and counts nothing", async () => {
    const { telemetry, counted } = capturingTelemetry();
    const res = await handleAuthRequest(
      undefined,
      new Request(`${STUDIO}/auth/callback/clinia`),
      telemetry,
    );
    expect(res.status).toBe(404);
    await expect(counted()).resolves.toEqual([]);
  });

  describe("on the callback", () => {
    const callback = new Request(`${STUDIO}/auth/callback/clinia?code=c&state=s`);
    const redirectTo = (location: string) => ({
      handler: async () => new Response(null, { status: 302, headers: { Location: location } }),
    });

    it.each(["/patients", `${STUDIO}/patients?workspace=ws1`])(
      "counts a redirect to %s as served",
      async (location) => {
        const { telemetry, counted, warnings } = capturingTelemetry();

        await handleAuthRequest(redirectTo(location), callback, telemetry);

        await expect(counted()).resolves.toEqual([
          {
            name: "clinia.studio.auth.sign_in.completions",
            value: 1,
            attributes: { "sli.outcome": "served" },
          },
        ]);
        expect(warnings).toEqual([]);
      },
    );

    it.each([
      ["/auth/sign-in/error?error=access_denied", "access_denied"],
      [`${STUDIO}/auth/sign-in/error?error=state_not_found`, "state_not_found"],
      ["/auth/sign-in/error?error=something_new&error_description=x", "other"],
      ["/auth/sign-in/error", "other"],
    ])("counts a redirect to %s as failed with %s", async (location, errorType) => {
      const { telemetry, counted, warnings } = capturingTelemetry();

      await handleAuthRequest(redirectTo(location), callback, telemetry);

      await expect(counted()).resolves.toEqual([
        {
          name: "clinia.studio.auth.sign_in.completions",
          value: 1,
          attributes: { "sli.outcome": "failed", "error.type": errorType },
        },
      ]);
      expect(warnings).toEqual([
        { message: "sign-in callback failed", attributes: { "error.type": errorType } },
      ]);
    });

    it("counts a callback that throws as failed, and rethrows", async () => {
      const { telemetry, counted, warnings } = capturingTelemetry();
      const failing = {
        handler: async (): Promise<Response> => {
          throw new Error("boom");
        },
      };

      await expect(handleAuthRequest(failing, callback, telemetry)).rejects.toThrow("boom");
      await expect(counted()).resolves.toEqual([
        expect.objectContaining({ attributes: { "sli.outcome": "failed", "error.type": "other" } }),
      ]);
      expect(warnings).toEqual([]);
    });

    it("counts nothing on sign-out", async () => {
      const { telemetry, counted } = capturingTelemetry();

      await handleAuthRequest(
        redirectTo("/"),
        new Request(`${STUDIO}/auth/sign-out`, { method: "POST" }),
        telemetry,
      );

      await expect(counted()).resolves.toEqual([]);
    });
  });
});

describe("safeReturnTo", () => {
  it.each([
    ["/patients/p1?tab=chat", "/patients/p1?tab=chat"],
    [null, "/"],
    ["", "/"],
    ["https://evil.test/", "/"],
    ["//evil.test/", "/"],
    ["/\\evil.test/", "/"],
    ["/auth/sign-in/error", "/"],
    ["/auth/sign-in/error?error=access_denied", "/"],
    ["/auth/sign-in/error/", "/"],
    ["/auth/sign-in/error//?error=access_denied", "/"],
    ["/auth//sign-in/error", "/"],
    ["/auth/sign-in/\\error", "/"],
    ["/auth/sign-in/errors", "/auth/sign-in/errors"],
    ["/\t/evil.test/", "/"],
    ["/\r\n/evil.test/", "/"],
    ["/patients\u0000", "/"],
  ])("maps %j to %j", (value, expected) => {
    expect(safeReturnTo(value)).toBe(expected);
  });
});
