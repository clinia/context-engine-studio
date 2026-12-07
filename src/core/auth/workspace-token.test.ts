import { createHash } from "node:crypto";
import { LRUCache } from "lru-cache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { LoggerAdapter } from "@clinia/observability/server";
import { silentLogger } from "@/persistence/postgres/database/testing";
import { SessionContextEngineConnector } from "@/core/engine/context-engine-connector";
import { createAuth, type SignInConfig } from "./auth";
import { WORKSPACE_COOKIE } from "./constants";
import { ensureWorkspaceToken } from "./ensure-workspace-token";
import { startSignIn } from "./sign-in";
import { handleProxyRequest } from "./proxy-handler";
import { handleAuthRequest } from "./route-handler";
import { capturingTelemetry } from "./testing/telemetry.fixture";
import { resourceKey } from "./workspace-token";
import { UserInfoWorkspaceDirectory, type Workspace } from "./workspaces";

const logged = { error: vi.fn(), warn: vi.fn() };
const logger: LoggerAdapter = { ...silentLogger, ...logged, child: () => logger };

const ISSUER = "https://idp.test";
const STUDIO = "https://studio.test";
const CALLBACK = `${STUDIO}/auth/callback/clinia`;
const TOKEN_COOKIE = "__Secure-studio.workspace_token";
const AUTHORIZE_COOKIE = "__Secure-studio.workspace_authorize";
const GRANT_COOKIE = "__Secure-studio.workspace_grant";

const config: SignInConfig = {
  enabled: true,
  baseUrl: STUDIO,
  cookieSecret: "first-0123456789abcdef0123456789abcdef",
  oauth: { issuer: ISSUER, clientId: "studio-client", clientSecret: "studio-secret" },
  engine: { urlOverride: undefined, tenantHeader: undefined },
};

function workspace(id: string, issuable = true, org = "org1"): Workspace {
  return {
    id,
    name: id,
    url: `https://${id}.w.example.test`,
    status: "ready",
    org: { id: org, name: org, slug: org },
    issuable,
  };
}

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ iss: ISSUER, aud: "studio-client", ...claims })}.`;
}

/**
 * An identity provider that issues grants like the console's.
 * - The sign-in grant has no resource, and UserInfo refuses any token audienced at a workspace.
 * - `authorize` answers a `prompt=none` authorization for one or more `resource`s with a code, or
 *   with `login_required` once the console session is gone.
 * - The code exchange fails as a whole with `invalid_target`, naming the first one, when the user
 *   is not a member of an authorized workspace's organization. It answers a token audienced at the
 *   requested resources, a subset of the authorized ones, or all of them; the refresh token covers
 *   every authorized resource.
 * - A refresh asks for one covered resource; another answers `invalid_target` "requested resource
 *   invalid". A refresh for a workspace the user lost answers `invalid_target` without using the
 *   refresh token. Otherwise each refresh token refreshes once; any other answers `invalid_grant`.
 * - A rotated workspace refresh token used again answers `invalid_grant`, is kept in `replays`,
 *   and revokes every workspace refresh token, the newest included.
 * - `failExchangeWith` fails the next code exchange with a response, or a thrown error.
 */
function fakeIdp(
  workspaces: Workspace[],
  subject: string,
  { loginExpiresIn = 3600, workspaceExpiresIn = 600 } = {},
) {
  const refreshes: URLSearchParams[] = [];
  const replays: string[] = [];
  const rotated = new Set<string>();
  let exchangeFailure: Response | Error | undefined;
  const exchanges: URLSearchParams[] = [];
  const authorizations: URLSearchParams[] = [];
  const userinfoStatuses: number[] = [];
  const members = new Set(workspaces.map((w) => w.url));
  const loginRefreshTokens = new Set<string>();
  // By refresh token: the resources it covers; `null` for the login grant.
  const grants = new Map<string, string[] | null>();
  // By access token: its audience; `null` for the login token.
  const audiences = new Map<string, string | string[] | null>();
  const codes = new Map<string, { resources: string[]; challenge: string }>();
  let consoleSession = true;
  let accessTokenPadding = "";
  let generation = 0;
  let loginGeneration = 0;
  let refreshFailure: Response | undefined;

  const notMember = (resource: string) =>
    Response.json(
      {
        error: "invalid_target",
        error_description: `user is not a member of the organization owning ${resource}`,
      },
      { status: 400 },
    );

  function issue(
    resources: string[] | null,
    audience: string | string[] | null,
    expiresIn: number,
  ) {
    let accessToken: string;
    let refreshToken: string;
    if (audience === null) {
      loginGeneration += 1;
      accessToken = `login-access-token-${loginGeneration}`;
      refreshToken = `login-refresh-${loginGeneration}`;
      loginRefreshTokens.add(refreshToken);
    } else {
      generation += 1;
      const host = typeof audience === "string" ? new URL(audience).hostname : "all";
      accessToken = `token-for-${host}-${generation}${accessTokenPadding}`;
      refreshToken = `refresh-${generation}`;
    }
    grants.set(refreshToken, resources);
    audiences.set(accessToken, audience);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: "Bearer",
      expires_in: expiresIn,
    };
  }

  function authorize(url: URL): Response {
    const params = url.searchParams;
    authorizations.push(params);
    const callback = new URL(params.get("redirect_uri")!);
    callback.searchParams.set("state", params.get("state")!);
    if (!consoleSession) {
      callback.searchParams.set("error", "login_required");
    } else {
      const code = `code-${authorizations.length}`;
      codes.set(code, {
        resources: params.getAll("resource"),
        challenge: params.get("code_challenge")!,
      });
      callback.searchParams.set("code", code);
    }
    return new Response(null, { status: 302, headers: { Location: callback.href } });
  }

  async function token(body: URLSearchParams): Promise<Response> {
    if (body.get("grant_type") === "authorization_code") {
      const code = codes.get(body.get("code")!);
      if (!code) {
        return Response.json({
          ...issue(null, null, loginExpiresIn),
          id_token: idToken({ sub: subject, email: "ada@example.com" }),
        });
      }
      exchanges.push(body);
      codes.delete(body.get("code")!);
      const failure = exchangeFailure;
      exchangeFailure = undefined;
      if (failure instanceof Error) throw failure;
      if (failure) return failure;
      const challenge = createHash("sha256")
        .update(body.get("code_verifier") ?? "")
        .digest("base64url");
      if (challenge !== code.challenge) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      const requested = body.getAll("resource");
      if (requested.some((resource) => !code.resources.includes(resource))) {
        return Response.json(
          { error: "invalid_target", error_description: "requested resource not authorized" },
          { status: 400 },
        );
      }
      const lost = code.resources.find((resource) => !members.has(resource));
      if (lost) return notMember(lost);
      const audience =
        requested.length === 1 ? requested[0] : requested.length > 1 ? requested : code.resources;
      return Response.json(issue(code.resources, audience, workspaceExpiresIn));
    }
    refreshes.push(body);
    if (refreshFailure) return refreshFailure.clone();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const presented = body.get("refresh_token")!;
    if (rotated.has(presented)) {
      replays.push(presented);
      revokeWorkspaceGrants();
      return Response.json({ error: "invalid_grant" }, { status: 400 });
    }
    const covered = grants.get(presented);
    if (covered === undefined) return Response.json({ error: "invalid_grant" }, { status: 400 });
    if (covered === null) {
      grants.delete(presented);
      return Response.json(issue(null, null, loginExpiresIn));
    }
    const requested = body.getAll("resource");
    if (requested.length !== 1 || !covered.includes(requested[0])) {
      return Response.json(
        { error: "invalid_target", error_description: "requested resource invalid" },
        { status: 400 },
      );
    }
    if (!members.has(requested[0])) return notMember(requested[0]);
    grants.delete(presented);
    rotated.add(presented);
    return Response.json(issue(covered, requested[0], workspaceExpiresIn));
  }

  function revokeWorkspaceGrants() {
    for (const grant of grants.keys()) if (!loginRefreshTokens.has(grant)) grants.delete(grant);
  }

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    switch (`${url.origin}${url.pathname}`) {
      case `${ISSUER}/.well-known/openid-configuration`:
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          userinfo_endpoint: `${ISSUER}/userinfo`,
          id_token_signing_alg_values_supported: ["RS256"],
        });
      case `${ISSUER}/token`:
        return token(
          new URLSearchParams(input instanceof Request ? await input.text() : String(init?.body)),
        );
      case `${ISSUER}/userinfo`: {
        const headers = input instanceof Request ? input.headers : new Headers(init?.headers);
        const bearer = headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
        const status = audiences.get(bearer) === null ? 200 : 401;
        userinfoStatuses.push(status);
        return status === 200
          ? Response.json({ sub: subject, workspaces })
          : new Response(null, { status });
      }
      default:
        return new Response("not found", { status: 404 });
    }
  });
  return {
    fetch,
    authorize,
    token,
    refreshes,
    exchanges,
    authorizations,
    userinfoStatuses,
    loginRefreshTokens,
    audienceOf: (accessToken: string) => audiences.get(accessToken),
    addWorkspace: (added: Workspace) => {
      workspaces.push(added);
      members.add(added.url);
    },
    removeMember: (resource: string) => members.delete(resource),
    endConsoleSession: () => {
      consoleSession = false;
    },
    replays,
    revokeWorkspaceGrants,
    failExchangeWith: (failure: Response | Error) => {
      exchangeFailure = failure;
    },
    failRefreshWith: (response: Response) => {
      refreshFailure = response;
    },
    padAccessTokens: (padding: string) => {
      accessTokenPadding = padding;
    },
  };
}

/** Cookies a browser keeps: deleted ones are dropped. */
class CookieJar {
  private readonly cookies = new Map<string, string>();

  constructor(setCookies: string[] = []) {
    this.apply(setCookies);
  }

  apply(setCookies: string[]): void {
    for (const setCookie of setCookies) {
      const [pair] = setCookie.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  get(name: string): string | undefined {
    return this.cookies.get(name);
  }

  entries(): [string, string][] {
    return [...this.cookies];
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
  }
}

async function setup(
  workspaces = [workspace("ws1"), workspace("ws2")],
  {
    subject = "user-123",
    ...options
  }: { subject?: string; loginExpiresIn?: number; workspaceExpiresIn?: number } = {},
) {
  const idp = fakeIdp(workspaces, subject, options);
  vi.stubGlobal("fetch", idp.fetch);
  const auth = createAuth(config, logger);
  const { telemetry, counted, warnings, infos } = capturingTelemetry();
  const start = await startSignIn(auth, "/", telemetry.sli);
  const state = new URL(start.headers.get("Location")!).searchParams.get("state");
  const startCookies = new CookieJar(start.headers.getSetCookie());
  const callback = await auth.handler(
    new Request(`${CALLBACK}?code=c&state=${state}`, {
      headers: { cookie: startCookies.header() },
    }),
  );
  const jar = new CookieJar(callback.headers.getSetCookie());
  const directory = new UserInfoWorkspaceDirectory(
    auth,
    config.oauth,
    new LRUCache<string, Workspace[]>({ max: 10, ttl: 1 }),
  );
  await counted();

  /**
   * Opens `path` as the browser would, following redirects through the identity provider and
   * the callback; `forwarded` holds the cookies the proxy forwarded to the page, and `trail` the
   * URLs it went through.
   */
  async function visit(
    path: string,
    init: { method?: string; headers?: Record<string, string> } = {},
  ) {
    const trail: string[] = [];
    let url = new URL(path, STUDIO);
    for (let hops = 0; hops < 10; hops += 1) {
      let response: Response;
      if (url.origin === ISSUER) {
        response = idp.authorize(url);
      } else if (url.href.startsWith(CALLBACK)) {
        response = await handleAuthRequest(
          auth,
          new Request(url, { headers: { cookie: jar.header() } }),
          telemetry,
        );
      } else {
        response = await handleProxyRequest(
          auth,
          directory,
          new NextRequest(url, {
            ...(hops === 0 && init),
            headers: { ...(hops === 0 && init.headers), cookie: jar.header() },
          }),
          telemetry,
        );
      }
      jar.apply(response.headers.getSetCookie());
      const location = response.headers.get("Location");
      if (!location) {
        const cookie = response.headers.get("x-middleware-request-cookie");
        return { response, trail, forwarded: new Headers(cookie === null ? {} : { cookie }) };
      }
      url = new URL(location, url);
      trail.push(
        url.origin === ISSUER
          ? "authorize"
          : url.href.startsWith(CALLBACK)
            ? "callback"
            : `${url.pathname}${url.search}`,
      );
      if (url.pathname.startsWith("/auth/sign-in")) {
        return { response, trail, forwarded: new Headers() };
      }
    }
    throw new Error("redirect loop");
  }

  async function forwardedToken(forwarded: Headers) {
    return auth.api.readWorkspaceToken({ headers: forwarded });
  }

  return { idp, auth, jar, directory, telemetry, counted, warnings, infos, visit, forwardedToken };
}

const AUTHORIZED = ["authorize", "callback"];

function target(id: string) {
  return { workspaceId: id, organizationId: "org1", resource: `https://${id}.w.example.test` };
}

/** Moves the clock 60s on, into a 200s token's refresh margin. */
function expire() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 60_000);
}

describe("workspace grant", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    logged.error.mockClear();
  });

  it("authorizes every issuable workspace at once, exchanging for the page's only", async () => {
    const { idp, jar, visit, forwardedToken, counted } = await setup([
      workspace("ws1"),
      workspace("ws2", true, "org2"),
      workspace("ws3", false),
    ]);

    const { response, trail, forwarded } = await visit("/patients");

    expect(trail).toEqual([...AUTHORIZED, "/patients"]);
    expect(idp.authorizations).toHaveLength(1);
    const [authorization] = idp.authorizations;
    expect(Object.fromEntries(authorization)).toMatchObject({
      response_type: "code",
      client_id: "studio-client",
      redirect_uri: CALLBACK,
      scope: "offline_access read write",
      code_challenge_method: "S256",
      prompt: "none",
    });
    expect(authorization.getAll("resource")).toEqual([
      "https://ws1.w.example.test",
      "https://ws2.w.example.test",
    ]);
    const [exchange] = idp.exchanges;
    expect(exchange.getAll("resource")).toEqual(["https://ws1.w.example.test"]);
    expect(exchange.get("client_secret")).toBe("studio-secret");
    expect(idp.refreshes).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    const token = await forwardedToken(forwarded);
    expect(token).toMatchObject({ workspaceId: "ws1", organizationId: "org1" });
    expect(idp.audienceOf(token!.accessToken)).toBe("https://ws1.w.example.test");
    expect(jar.get(GRANT_COOKIE)).toBeDefined();
    expect(jar.get(WORKSPACE_COOKIE)).toBe("ws1");
    expect(jar.entries().filter(([name]) => name.startsWith(AUTHORIZE_COOKIE))).toEqual([]);
    expect(await counted()).toEqual([
      {
        name: "clinia.studio.auth.workspace_token.mints",
        value: 1,
        attributes: { "sli.outcome": "served", "studio.workspace_token.mint": "authorize" },
      },
    ]);
  });

  it("keeps the authorization, the grant and the token in encrypted, HttpOnly cookies", async () => {
    const { idp, auth, jar, telemetry } = await setup();
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: ["https://ws1.w.example.test", "https://ws2.w.example.test"],
        target: {
          workspaceId: "ws1",
          organizationId: "org1",
          resource: "https://ws1.w.example.test",
        },
        returnTo: "/",
      },
      returnHeaders: true,
    });
    const [authorizeCookie] = started.headers.getSetCookie();
    if (!started.response.ok) throw new Error(started.response.reason);
    const { url } = started.response;
    const state = new URL(url).searchParams.get("state")!;
    expect(authorizeCookie).toMatch(/; HttpOnly/i);
    expect(authorizeCookie).toMatch(/Max-Age=600/i);
    expect(authorizeCookie).not.toContain(state);

    jar.apply(started.headers.getSetCookie());
    const callback = idp.authorize(new URL(url)).headers.get("Location")!;
    const completed = await handleAuthRequest(
      auth,
      new Request(callback, { headers: { cookie: jar.header() } }),
      telemetry,
    );
    const setCookies = completed.headers.getSetCookie();

    expect(completed.headers.get("Location")).toBe("/");
    for (const name of [GRANT_COOKIE, TOKEN_COOKIE]) {
      const cookie = setCookies.find((c) => c.startsWith(`${name}=`));
      expect(cookie).toMatch(/; HttpOnly/i);
      expect(cookie).toMatch(/; Secure/i);
    }
    expect(setCookies.find((c) => c.startsWith(`${GRANT_COOKIE}=`))).toMatch(/Max-Age=604800/i);
    expect(setCookies.join("\n")).not.toContain("token-for-");
    expect(setCookies.join("\n")).not.toContain("refresh-1");
    expect(setCookies.join("\n")).not.toContain("ws2.w.example.test");
  });

  it("switches from one organization's workspace to another's and back without a redirect", async () => {
    const { idp, visit, forwardedToken, counted, infos } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
    ]);

    const trails = [];
    for (const id of ["ws1", "ws2", "ws1"]) {
      const { trail, forwarded } = await visit(`/?workspace=${id}`);
      trails.push(trail);
      expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: id });
    }

    expect(trails).toEqual([[...AUTHORIZED, "/?workspace=ws1"], [], []]);
    expect(idp.refreshes.map((r) => [r.get("refresh_token"), r.getAll("resource")])).toEqual([
      ["refresh-1", ["https://ws2.w.example.test"]],
      ["refresh-2", ["https://ws1.w.example.test"]],
    ]);
    expect(infos.map((info) => info.attributes?.["studio.workspace_token.mint"])).toEqual([
      "switch_organization",
      "switch_organization",
    ]);
    expect(
      (await counted()).map((c) => [c.attributes["studio.workspace_token.mint"], c.value]),
    ).toEqual([
      ["authorize", 1],
      ["switch_organization", 1],
      ["switch_organization", 1],
    ]);
  });

  it("refreshes an expiring token for its own workspace", async () => {
    const { idp, visit, forwardedToken } = await setup(undefined, { workspaceExpiresIn: 200 });
    await visit("/?workspace=ws2");
    expire();

    const { trail, forwarded } = await visit("/patients");

    expect(trail).toEqual([]);
    expect(idp.refreshes.map((r) => Object.fromEntries(r))).toMatchObject([
      { refresh_token: "refresh-1", resource: "https://ws2.w.example.test" },
    ]);
    expect(await forwardedToken(forwarded)).toMatchObject({
      workspaceId: "ws2",
      accessToken: "token-for-ws2.w.example.test-2",
    });
  });

  it("refreshes the grant once for concurrent requests for one workspace, in turn for two", async () => {
    const { auth, idp, jar, visit } = await setup();
    await visit("/");
    const headers = new Headers({ cookie: jar.header() });
    const body = (id: string) => ({
      workspaceId: id,
      organizationId: "org1",
      resource: `https://${id}.w.example.test`,
    });

    const results = await Promise.all([
      auth.api.refreshWorkspaceToken({ body: body("ws1"), headers }),
      auth.api.refreshWorkspaceToken({ body: body("ws1"), headers }),
      auth.api.refreshWorkspaceToken({ body: body("ws2"), headers }),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    // Either workspace can reach the identity provider first; each refresh token is used once.
    expect(idp.refreshes.map((r) => r.get("refresh_token"))).toEqual(["refresh-1", "refresh-2"]);
  });

  it("lets a server action switch or refresh, without a redirect", async () => {
    const { idp, jar, visit, forwardedToken } = await setup(undefined, {
      workspaceExpiresIn: 200,
    });
    await visit("/");
    jar.apply([`${TOKEN_COOKIE}=; Max-Age=0`, `${WORKSPACE_COOKIE}=ws2`]);
    const action = { method: "POST", headers: { "next-action": "abc" } };

    const switched = await visit("/patients", action);
    expire();
    const refreshed = await visit("/patients", action);

    expect([switched.trail, refreshed.trail]).toEqual([[], []]);
    expect(await forwardedToken(switched.forwarded)).toMatchObject({ workspaceId: "ws2" });
    expect(await forwardedToken(refreshed.forwarded)).toMatchObject({
      workspaceId: "ws2",
      accessToken: "token-for-ws2.w.example.test-3",
    });
    expect(idp.authorizations).toHaveLength(1);
  });

  it("authorizes a workspace created since the grant only when a page opens it", async () => {
    const { idp, visit, forwardedToken } = await setup();
    await visit("/");
    idp.addWorkspace(workspace("ws3"));

    const elsewhere = await visit("/?workspace=ws2");
    const opened = await visit("/?workspace=ws3");

    expect(elsewhere.trail).toEqual([]);
    expect(opened.trail).toEqual([...AUTHORIZED, "/?workspace=ws3"]);
    expect(idp.authorizations[1].getAll("resource")).toEqual([
      "https://ws3.w.example.test",
      "https://ws1.w.example.test",
      "https://ws2.w.example.test",
    ]);
    expect(await forwardedToken(opened.forwarded)).toMatchObject({ workspaceId: "ws3" });
  });

  it("refuses a workspace whose organization the user left, and keeps the grant for the others", async () => {
    const { idp, visit, forwardedToken, warnings, counted } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
    ]);
    await visit("/?workspace=ws1");
    await visit("/?workspace=ws2");
    await counted();
    idp.removeMember("https://ws1.w.example.test");

    const refused = await visit("/?workspace=ws1");
    const again = await visit("/?workspace=ws1");

    expect([refused.trail, again.trail]).toEqual([[], []]);
    expect(await forwardedToken(refused.forwarded)).toMatchObject({ workspaceId: "ws2" });
    expect(await forwardedToken(again.forwarded)).toMatchObject({ workspaceId: "ws2" });
    // The refusal is kept: the second visit does not ask again.
    expect(
      idp.refreshes.filter((r) => r.get("resource") === "https://ws1.w.example.test"),
    ).toHaveLength(1);
    expect(warnings).toContainEqual({
      message: "workspace token mint refused",
      attributes: {
        "tenant.id": "ws1",
        "studio.organization.id": "org1",
        "studio.workspace.resource": "https://ws1.w.example.test",
        "studio.workspace.previous.id": "ws2",
        "studio.organization.previous.id": "org2",
        "studio.workspace_token.mint": "switch_organization",
        "error.type": "workspace_forbidden",
        "error.message": expect.any(String),
        "oauth.error": "invalid_target",
        "oauth.error_description":
          "user is not a member of the organization owning https://ws1.w.example.test",
        "http.response.status_code": 400,
      },
    });
    expect(await counted()).toEqual([
      {
        name: "clinia.studio.auth.workspace_token.mints",
        value: 1,
        attributes: {
          "sli.outcome": "failed",
          "error.type": "invalid_target",
          "studio.workspace_token.mint": "switch_organization",
          "tenant.id": "ws1",
        },
      },
    ]);

    // The refused refresh left the grant usable.
    expire();
    const later = await visit("/?workspace=ws2");
    expect(later.trail).toEqual([]);
    expect(await forwardedToken(later.forwarded)).toMatchObject({ workspaceId: "ws2" });
  });

  it("authorizes again without a workspace the whole exchange was refused for", async () => {
    const { idp, visit, forwardedToken, counted } = await setup([
      workspace("ws1"),
      workspace("ws2", true, "org2"),
    ]);
    idp.removeMember("https://ws2.w.example.test");

    const { trail, forwarded } = await visit("/");

    expect(trail).toEqual([...AUTHORIZED, "/", ...AUTHORIZED, "/"]);
    expect(idp.authorizations.map((a) => a.getAll("resource"))).toEqual([
      ["https://ws1.w.example.test", "https://ws2.w.example.test"],
      ["https://ws1.w.example.test"],
    ]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect((await counted()).map((c) => c.attributes)).toEqual([
      {
        "sli.outcome": "failed",
        "error.type": "invalid_target",
        "studio.workspace_token.mint": "authorize",
      },
      { "sli.outcome": "served", "studio.workspace_token.mint": "authorize" },
    ]);
  });

  it("forwards a page without a token when its only workspace was refused", async () => {
    const { idp, visit, forwardedToken } = await setup([workspace("ws1")]);
    idp.removeMember("https://ws1.w.example.test");

    const first = await visit("/");
    const second = await visit("/");

    expect(first.trail).toEqual([...AUTHORIZED, "/"]);
    expect(second.trail).toEqual([]);
    expect(second.response.headers.get("x-middleware-next")).toBe("1");
    expect(await forwardedToken(second.forwarded)).toBeNull();
  });

  it("authorizes again when the grant is no longer honoured", async () => {
    const { idp, visit, forwardedToken, counted } = await setup(undefined, {
      workspaceExpiresIn: 200,
    });
    await visit("/");
    await counted();
    idp.revokeWorkspaceGrants();
    expire();

    const { trail, forwarded } = await visit("/");

    expect(trail).toEqual([...AUTHORIZED, "/"]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect((await counted()).map((c) => c.attributes)).toEqual([
      { "sli.outcome": "served", "studio.workspace_token.mint": "refresh", "tenant.id": "ws1" },
      { "sli.outcome": "served", "studio.workspace_token.mint": "authorize" },
    ]);
  });

  it("sends the user to sign-in when the console session is gone", async () => {
    const { idp, visit, counted } = await setup();
    idp.endConsoleSession();

    const { trail } = await visit("/patients?page=2");

    expect(trail).toEqual([...AUTHORIZED, "/auth/sign-in?returnTo=%2Fpatients%3Fpage%3D2"]);
    expect(idp.exchanges).toEqual([]);
    expect(await counted()).toMatchObject([
      { attributes: { "sli.outcome": "served", "studio.workspace_token.mint": "authorize" } },
    ]);
  });

  it("never exchanges a code whose state does not match", async () => {
    const { idp, jar, auth, telemetry } = await setup();
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: ["https://ws1.w.example.test"],
        target: {
          workspaceId: "ws1",
          organizationId: "org1",
          resource: "https://ws1.w.example.test",
        },
        returnTo: "/",
      },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());

    const response = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=stolen&state=other`, { headers: { cookie: jar.header() } }),
      telemetry,
    );

    expect(response.headers.get("Location")).toContain("/auth/sign-in/error");
    expect(idp.exchanges).toEqual([]);
  });

  it("never redirects a server action without a grant, and forwards it without a token", async () => {
    const { idp, visit, forwardedToken } = await setup();

    const { response, trail, forwarded } = await visit("/patients", {
      method: "POST",
      headers: { "next-action": "abc" },
    });

    expect(trail).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(idp.authorizations).toEqual([]);
    expect(await forwardedToken(forwarded)).toBeNull();
  });

  it("keeps the cookies under the browser limit with 30 workspaces", async () => {
    const workspaces = Array.from({ length: 30 }, (_, n) =>
      workspace(`0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, "0")}`, true, `org${n}`),
    );
    const { jar, visit, forwardedToken } = await setup(workspaces);

    const { forwarded } = await visit("/");

    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: workspaces[0].id });
    for (const name of [GRANT_COOKIE, TOKEN_COOKIE]) {
      // The cookie's attributes add under 100 bytes.
      expect(`${name}=${jar.get(name)}`.length).toBeLessThan(4096 - 100);
    }
    expect(logged.error).not.toHaveBeenCalled();
  });

  it("refuses, without a loop, a token cookie too large for the browser", async () => {
    const { idp, visit, forwardedToken } = await setup();
    idp.padAccessTokens("x".repeat(4096));

    const first = await visit("/");
    const second = await visit("/");

    expect(first.trail).toEqual([...AUTHORIZED, "/"]);
    expect(second.trail).toEqual([]);
    expect(await forwardedToken(second.forwarded)).toBeNull();
    expect(logged.error).toHaveBeenCalledWith(
      expect.stringContaining("exceeds the browser limit"),
      expect.objectContaining({ "cookie.max_size": 4096 }),
    );
  });

  it("keeps reading the workspace list with the login token after workspace tokens", async () => {
    const { idp, visit, forwardedToken } = await setup(undefined, { loginExpiresIn: 30 });
    vi.useFakeTimers({ toFake: ["Date"] });

    for (const id of ["ws1", "ws2", "ws1"]) {
      // Due for a refresh, once per visit.
      vi.setSystemTime(Date.now() + 26_000);
      const { forwarded } = await visit(`/?workspace=${id}`);
      expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: id });
    }

    expect(idp.userinfoStatuses.length).toBeGreaterThan(2);
    expect(idp.userinfoStatuses.every((status) => status === 200)).toBe(true);
    const loginRefreshes = idp.refreshes.filter((r) =>
      idp.loginRefreshTokens.has(r.get("refresh_token")!),
    );
    expect(loginRefreshes.length).toBeGreaterThan(0);
    expect(loginRefreshes.every((r) => !r.has("resource"))).toBe(true);
  });

  it("never redirects a prefetch, nor replaces the authorization in progress", async () => {
    const { idp, visit } = await setup();

    const { response, trail } = await visit("/patients", {
      headers: { "next-router-prefetch": "1" },
    });

    expect(trail).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(idp.authorizations).toEqual([]);
    expect(response.headers.getSetCookie().join()).not.toContain("workspace_authorize");
  });

  it("reads no token minted for another user than the account cookie's", async () => {
    const ada = await setup();
    await ada.visit("/");
    const grace = await setup(undefined, { subject: "user-456" });
    const mixed = new Headers({
      cookie: `${grace.jar.header()}; ${TOKEN_COOKIE}=${ada.jar.get(TOKEN_COOKIE)}`,
    });

    expect(await grace.auth.api.readWorkspaceToken({ headers: mixed })).toBeNull();
  });

  it("expires the workspace cookies on sign-out", async () => {
    const { auth, jar, visit } = await setup();
    await visit("/");
    const started = await auth.api.authorizeWorkspaces({
      body: { resources: [target("ws2").resource], target: target("ws2"), returnTo: "/" },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());
    const pending = jar.entries().find(([name]) => name.startsWith(`${AUTHORIZE_COOKIE}_`));
    expect(pending).toBeDefined();

    const signOut = await auth.handler(
      new Request(`${STUDIO}/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar.header(), origin: STUDIO },
      }),
    );

    const expired = signOut.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c));
    for (const name of [TOKEN_COOKIE, GRANT_COOKIE, AUTHORIZE_COOKIE, pending![0]]) {
      expect(expired.some((c) => c.startsWith(`${name}=`))).toBe(true);
    }
  });

  it("redirects a workspace callback to a path, whatever host the request names", async () => {
    const { auth, idp, jar, telemetry } = await setup();
    const started = await auth.api.authorizeWorkspaces({
      body: { resources: [target("ws1").resource], target: target("ws1"), returnTo: "/patients" },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());
    const callback = new URL(
      idp
        .authorize(new URL(started.response.ok ? started.response.url : ""))
        .headers.get("Location")!,
    );

    const completed = await handleAuthRequest(
      auth,
      new Request(`http://0.0.0.0:3000${callback.pathname}${callback.search}`, {
        headers: { cookie: jar.header() },
      }),
      telemetry,
    );

    expect(completed.headers.get("Location")).toBe("/patients");
  });

  it("completes the authorizations of two tabs, each back to its own page", async () => {
    const { auth, idp, jar, telemetry } = await setup();
    const start = async (id: string, returnTo: string) => {
      const started = await auth.api.authorizeWorkspaces({
        body: {
          resources: [target("ws1").resource, target("ws2").resource],
          target: target(id),
          returnTo,
        },
        headers: new Headers({ cookie: jar.header() }),
        returnHeaders: true,
      });
      jar.apply(started.headers.getSetCookie());
      if (!started.response.ok) throw new Error(started.response.reason);
      return started.response.url;
    };
    const tabs = [await start("ws1", "/a"), await start("ws2", "/b")];

    const tokens = [];
    for (const url of tabs) {
      const callback = idp.authorize(new URL(url)).headers.get("Location")!;
      const completed = await handleAuthRequest(
        auth,
        new Request(callback, { headers: { cookie: jar.header() } }),
        telemetry,
      );
      jar.apply(completed.headers.getSetCookie());
      tokens.push([
        completed.headers.get("Location"),
        (await auth.api.readWorkspaceToken({ headers: new Headers({ cookie: jar.header() }) }))
          ?.workspaceId,
      ]);
    }

    expect(tokens).toEqual([
      ["/a", "ws1"],
      ["/b", "ws2"],
    ]);
  });

  it("sends a workspace callback with no pending authorization home, without a loop", async () => {
    const { auth, idp, jar, telemetry, visit, forwardedToken } = await setup();

    const orphan = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=c&state=ws.unknown`, { headers: { cookie: jar.header() } }),
      telemetry,
    );
    jar.apply(orphan.headers.getSetCookie());
    const waited = await visit("/");
    const retried = await visit("/");

    expect(orphan.headers.get("Location")).toBe("/");
    expect(waited.trail).toEqual([]);
    expect(retried.trail).toEqual([...AUTHORIZED, "/"]);
    expect(await forwardedToken(retried.forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect(idp.exchanges).toHaveLength(1);
  });

  it("forwards a page without a redirect when its authorization cookie would not fit", async () => {
    const { idp, visit, forwardedToken } = await setup();

    const { trail, forwarded } = await visit(`/patients?q=${"x".repeat(4096)}`);

    expect(trail).toEqual([]);
    expect(idp.authorizations).toEqual([]);
    expect(await forwardedToken(forwarded)).toBeNull();
    expect(logged.error).toHaveBeenCalledWith(
      expect.stringContaining("exceeds the browser limit"),
      expect.anything(),
    );
  });

  it.each([
    ["a timeout", () => new DOMException("the operation timed out", "TimeoutError")],
    ["server_error", () => Response.json({ error: "server_error" }, { status: 500 })],
    ["a 503", () => new Response("unavailable", { status: 503 })],
  ])(
    "refuses nothing after %s at the code exchange, and retries on the next page",
    async (_, failure) => {
      const { auth, idp, jar, visit, forwardedToken } = await setup();
      idp.failExchangeWith(failure());

      const failed = await visit("/");
      const refusals = await auth.api.readWorkspaceRefusals({
        headers: new Headers({ cookie: jar.header() }),
      });
      const retried = await visit("/");

      expect(failed.trail).toEqual([...AUTHORIZED, "/"]);
      expect(await forwardedToken(failed.forwarded)).toBeNull();
      expect(refusals).toEqual([]);
      expect(retried.trail).toEqual([...AUTHORIZED, "/"]);
      expect(await forwardedToken(retried.forwarded)).toMatchObject({ workspaceId: "ws1" });
    },
  );

  it("refuses only the workspace an exchange names, when its URL extends another's", async () => {
    const short = { ...workspace("ws1"), url: "https://ws.example.test" };
    const long = { ...workspace("ws2", true, "org2"), url: "https://ws.example.test.eu" };
    const { idp, visit, forwardedToken } = await setup([short, long]);
    idp.removeMember(long.url);

    const { trail, forwarded } = await visit("/");

    expect(trail).toEqual([...AUTHORIZED, "/", ...AUTHORIZED, "/"]);
    expect(idp.authorizations.map((a) => a.getAll("resource"))).toEqual([
      [short.url, long.url],
      [short.url],
    ]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
  });

  it("keeps every cookie and the authorize URL within limits with 200 workspaces", async () => {
    const workspaces = Array.from({ length: 200 }, (_, n) => ({
      ...workspace(`ws${n}`, true, `org${n}`),
      url: `https://${"a".repeat(60)}-${n}.w.example.test`,
    }));
    const { auth, idp, jar, visit, forwardedToken } = await setup(workspaces);
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: workspaces.map((w) => w.url),
        target: { workspaceId: "ws0", organizationId: "org0", resource: workspaces[0].url },
        returnTo: "/",
      },
      returnHeaders: true,
    });

    const first = await visit("/");
    // Sorted by organization name, ws99 comes last.
    const last = await visit("/?workspace=ws99");

    expect(started.headers.getSetCookie()[0].length).toBeLessThan(4096);
    expect(await forwardedToken(first.forwarded)).toMatchObject({ workspaceId: "ws0" });
    expect(last.trail).toEqual([...AUTHORIZED, "/?workspace=ws99"]);
    expect(await forwardedToken(last.forwarded)).toMatchObject({ workspaceId: "ws99" });
    for (const authorization of idp.authorizations) {
      expect(`${ISSUER}/authorize?${authorization}`.length).toBeLessThanOrEqual(6000);
    }
    expect(idp.authorizations[1].getAll("resource")[0]).toBe(workspaces[99].url);
    for (const [name, value] of jar.entries()) {
      // The cookie's attributes add under 100 bytes.
      expect(`${name}=${value}`.length).toBeLessThan(4096 - 100);
    }
    expect(logged.error).not.toHaveBeenCalled();
  });

  it.each([0, 1])(
    "never presents a rotated refresh token, whichever concurrent response the browser kept (%i)",
    async (kept) => {
      const { auth, idp, jar, visit } = await setup();
      await visit("/");
      const headers = new Headers({ cookie: jar.header() });

      const concurrent = await Promise.all(
        ["ws1", "ws2"].map((id) =>
          auth.api.refreshWorkspaceToken({ body: target(id), headers, returnHeaders: true }),
        ),
      );
      jar.apply(concurrent[kept].headers.getSetCookie());
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 31_000);
      const later = await auth.api.refreshWorkspaceToken({
        body: target("ws1"),
        headers: new Headers({ cookie: jar.header() }),
      });

      expect(concurrent.map((c) => c.response.ok)).toEqual([true, true]);
      expect(later.ok).toBe(true);
      expect(idp.replays).toEqual([]);
      expect(idp.refreshes.map((r) => r.get("refresh_token"))).toEqual([
        "refresh-1",
        "refresh-2",
        "refresh-3",
      ]);
    },
  );

  it("refreshes a workspace concurrent with a refused one, without refusing it", async () => {
    const { auth, idp, jar, visit } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
    ]);
    await visit("/");
    idp.removeMember(target("ws1").resource);
    const headers = new Headers({ cookie: jar.header() });

    const refresh = (id: string) =>
      auth.api.refreshWorkspaceToken({ body: target(id), headers, returnHeaders: true });

    const losing = refresh("ws1");
    // The refresh for ws2 starts while the one for ws1 is at the identity provider.
    await vi.waitFor(() => expect(idp.refreshes).toHaveLength(1));
    const [lost, kept] = await Promise.all([losing, refresh("ws2")]);
    const refusals = async (setCookies: string[]) =>
      auth.api.readWorkspaceRefusals({
        headers: new Headers({ cookie: new CookieJar(setCookies).header() }),
      });

    expect(lost.response).toMatchObject({ ok: false, error: "workspace_forbidden" });
    expect(kept.response).toMatchObject({ ok: true });
    expect(await refusals(lost.headers.getSetCookie())).toEqual([
      resourceKey(target("ws1").resource),
    ]);
    expect(await refusals(kept.headers.getSetCookie())).toEqual([]);
    expect(idp.refreshes.map((r) => [r.get("refresh_token"), r.get("resource")])).toEqual([
      ["refresh-1", target("ws1").resource],
      ["refresh-1", target("ws2").resource],
    ]);
  });

  it("fails a server action whose workspace was lost, without switching to another", async () => {
    const { idp, jar, visit, forwardedToken } = await setup(
      [workspace("ws1", true, "org1"), workspace("ws2", true, "org2")],
      { workspaceExpiresIn: 200 },
    );
    await visit("/");
    idp.removeMember(target("ws1").resource);
    expire();

    const { trail, forwarded } = await visit("/patients", {
      method: "POST",
      headers: { "next-action": "abc" },
    });

    expect(trail).toEqual([]);
    expect(await forwardedToken(forwarded)).toBeNull();
    expect(jar.get(TOKEN_COOKIE)).toBeUndefined();
    expect(idp.refreshes.map((r) => r.get("resource"))).toEqual([target("ws1").resource]);
  });
});

describe("the fake identity provider", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function exchange(resources: string[], exchanged: string[], nonMember?: string) {
    const { idp } = await setup([workspace("ws1"), workspace("ws2", true, "org2")]);
    if (nonMember) idp.removeMember(nonMember);
    const verifier = "verifier-0123456789-0123456789-0123456789";
    const authorize = new URL(`${ISSUER}/authorize`);
    authorize.search = new URLSearchParams([
      ["redirect_uri", CALLBACK],
      ["state", "s"],
      ["code_challenge", createHash("sha256").update(verifier).digest("base64url")],
      ...resources.map((r) => ["resource", r]),
    ]).toString();
    const code = new URL(idp.authorize(authorize).headers.get("Location")!).searchParams.get(
      "code",
    )!;
    const response = await idp.token(
      new URLSearchParams([
        ["grant_type", "authorization_code"],
        ["code", code],
        ["code_verifier", verifier],
        ...exchanged.map((r) => ["resource", r]),
      ]),
    );
    return { idp, response, body: await response.json() };
  }

  const ws1 = "https://ws1.w.example.test";
  const ws2 = "https://ws2.w.example.test";
  const refresh = (refreshToken: string, resource: string) =>
    new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, resource });

  it("exchanges for one resource, and the refresh token keeps covering every one", async () => {
    const { idp, body } = await exchange([ws1, ws2], [ws1]);

    expect(idp.audienceOf(body.access_token)).toBe(ws1);
    const refreshed = await (await idp.token(refresh(body.refresh_token, ws2))).json();
    expect(idp.audienceOf(refreshed.access_token)).toBe(ws2);
    expect((await idp.token(refresh(refreshed.refresh_token, ws1))).status).toBe(200);
  });

  it("audiences a token exchanged for every resource at all of them", async () => {
    const { idp, body } = await exchange([ws1, ws2], [ws1, ws2]);

    expect(idp.audienceOf(body.access_token)).toEqual([ws1, ws2]);
  });

  it("refuses a refresh for a lost workspace without using the refresh token", async () => {
    const { idp, body } = await exchange([ws1, ws2], [ws1]);
    idp.removeMember(ws1);

    const refused = await idp.token(refresh(body.refresh_token, ws1));

    expect(refused.status).toBe(400);
    expect((await refused.json()).error).toBe("invalid_target");
    expect((await idp.token(refresh(body.refresh_token, ws2))).status).toBe(200);
  });

  it("refuses the whole exchange naming a workspace the user is not a member of", async () => {
    const { response, body } = await exchange([ws1, ws2], [ws1], ws2);

    expect(response.status).toBe(400);
    expect(body).toEqual({
      error: "invalid_target",
      error_description: `user is not a member of the organization owning ${ws2}`,
    });
  });
});

describe("ensureWorkspaceToken", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a fresh token with no I/O", async () => {
    const { auth, idp, jar, visit, directory, telemetry } = await setup();
    await visit("/");
    idp.fetch.mockClear();

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header() }),
      ["ws1"],
      telemetry,
    );

    expect(ensured).toMatchObject({ ok: true, data: { workspaceId: "ws1" } });
    expect(idp.fetch).not.toHaveBeenCalled();
  });

  it("asks for one authorization covering every usable workspace without a grant", async () => {
    const { auth, jar, directory, telemetry } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
      workspace("ws3", false),
    ]);

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header() }),
      ["ws2"],
      telemetry,
    );

    expect(ensured).toMatchObject({
      ok: false,
      error: "authorization_required",
      authorize: {
        resources: ["https://ws1.w.example.test", "https://ws2.w.example.test"],
        target: {
          workspaceId: "ws2",
          organizationId: "org2",
          resource: "https://ws2.w.example.test",
        },
      },
    });
  });

  it("fails with workspace_not_found when no workspace is issuable", async () => {
    const { auth, jar, directory, telemetry } = await setup([workspace("ws1", false)]);

    expect(
      await ensureWorkspaceToken(
        auth,
        directory,
        new Headers({ cookie: jar.header() }),
        [],
        telemetry,
      ),
    ).toMatchObject({ ok: false, error: "workspace_not_found" });
  });
});

describe("handleProxyRequest", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rejects a call rendered for another workspace than its token's, before the app", async () => {
    const { visit } = await setup();
    await visit("/?workspace=ws2");

    const { response } = await visit("/patients/mrn-123", {
      method: "POST",
      headers: { "next-action": "abc", "x-studio-rendered-workspace": "ws1" },
    });

    expect(response.status).toBe(409);
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(response.headers.get("x-studio-workspace-changed")).toBe("1");
    expect(await response.text()).toMatch(/workspace changed in another tab/);
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });

  it.each([
    ["a call rendered for its token's workspace", "POST", "ws2"],
    ["a page, whatever it names", "GET", "ws1"],
  ])("forwards %s", async (_, method, rendered) => {
    const { visit } = await setup();
    await visit("/?workspace=ws2");

    const { response } = await visit("/patients", {
      method,
      headers: { "x-studio-rendered-workspace": rendered },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("gets a token for the linked workspace over the selected one, and selects it", async () => {
    const { jar, visit, forwardedToken } = await setup();
    await visit("/");

    const { forwarded } = await visit("/?workspace=ws2");

    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws2" });
    expect(jar.get(WORKSPACE_COOKIE)).toBe("ws2");
  });

  it("ignores a linked workspace that cannot be issued, for the selected one", async () => {
    const { visit, forwardedToken } = await setup([workspace("ws1"), workspace("ws2", false)]);
    await visit("/");

    const { trail, forwarded } = await visit("/?workspace=ws2");

    expect(trail).toEqual([]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
  });

  it("sends a request without a session to sign-in", async () => {
    const { auth, directory, telemetry } = await setup();

    const response = await handleProxyRequest(
      auth,
      directory,
      new NextRequest(`${STUDIO}/patients`),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe(`${STUDIO}/auth/sign-in?returnTo=%2Fpatients`);
  });
});

describe("SessionContextEngineConnector", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("calls the selected workspace's engine with its token", async () => {
    const browser = await setup();
    const { auth } = browser;
    const forwarded = (await browser.visit("/?workspace=ws2")).forwarded;
    const engineCalls: Request[] = [];
    const idpFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("https://ws2.w.example.test")) return idpFetch(input, init);
      engineCalls.push(request);
      return Response.json({ data: [], meta: {} });
    });

    const { client } = await new SessionContextEngineConnector(
      auth,
      {},
      async () => forwarded,
    ).connect();
    await client.http.GET("/v1/patients", { params: { query: { page: 0, perPage: 1 } } });

    expect(engineCalls[0].url).toMatch(/^https:\/\/ws2\.w\.example\.test\/v1\/patients/);
    expect(engineCalls[0].headers.get("Authorization")).toBe(
      "Bearer token-for-ws2.w.example.test-1",
    );
  });

  it("calls the override URL with the workspace's token when one is set", async () => {
    const browser = await setup();
    const { auth } = browser;
    const forwarded = (await browser.visit("/?workspace=ws2")).forwarded;
    const engineCalls: Request[] = [];
    const idpFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("http://localhost:8000")) return idpFetch(input, init);
      engineCalls.push(request);
      return Response.json({ data: [], meta: {} });
    });

    const { client } = await new SessionContextEngineConnector(
      auth,
      { urlOverride: "http://localhost:8000" },
      async () => forwarded,
    ).connect();
    await client.http.GET("/v1/patients", { params: { query: { page: 0, perPage: 1 } } });

    expect(engineCalls[0].url).toMatch(/^http:\/\/localhost:8000\/v1\/patients/);
    expect(engineCalls[0].headers.get("Authorization")).toBe(
      "Bearer token-for-ws2.w.example.test-1",
    );
  });

  it("carries the workspace's id in the tenant header when one is set", async () => {
    const browser = await setup();
    const { auth } = browser;
    const forwarded = (await browser.visit("/?workspace=ws2")).forwarded;
    const engineCalls: Request[] = [];
    const idpFetch = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      if (!request.url.startsWith("http://localhost:8000")) return idpFetch(input, init);
      engineCalls.push(request);
      return Response.json({ data: [], meta: {} });
    });

    const { client } = await new SessionContextEngineConnector(
      auth,
      { urlOverride: "http://localhost:8000", tenantHeader: "x-tenant-id" },
      async () => forwarded,
    ).connect();
    await client.http.GET("/v1/patients", { params: { query: { page: 0, perPage: 1 } } });

    expect(engineCalls[0].headers.get("x-tenant-id")).toBe("ws2");
    expect(engineCalls[0].headers.get("Authorization")).toBe(
      "Bearer token-for-ws2.w.example.test-1",
    );
  });

  it("throws without a workspace token", async () => {
    const { auth } = await setup();
    const headers = new Headers();

    await expect(
      new SessionContextEngineConnector(auth, {}, async () => headers).connect(),
    ).rejects.toMatchObject({ type: "UNAUTHENTICATED" });
  });
});
