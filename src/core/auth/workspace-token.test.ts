import { createHash } from "node:crypto";
import { LRUCache } from "lru-cache";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { LoggerAdapter } from "@clinia/observability/server";
import { silentLogger } from "@/persistence/postgres/database/testing";
import { SessionContextEngineConnector } from "@/core/engine/context-engine-connector";
import { createAuth, type SignInConfig } from "./auth";
import { LINKED_WORKSPACE_HEADER } from "./constants";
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
const CALLBACK_PATH = new URL(CALLBACK).pathname;
const TOKEN_COOKIE = "__Secure-studio.workspace_token";
const AUTHORIZE_COOKIE = "__Secure-studio.workspace_authorize";
const GRANT_COOKIE = "__Secure-studio.workspace_grant";
const REFUSED_COOKIE = "__Secure-studio.workspace_refused";
const REFUSED_SIGN_IN = "/auth/sign-in?returnTo=%2F%3Funavailable%3Drefused";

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
    status: "active",
    org: { id: org, name: org, slug: org },
    issuable,
  };
}

function idToken(claims: Record<string, unknown>): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none" })}.${encode({ iss: ISSUER, aud: "studio-client", ...claims })}.`;
}

/**
 * An ID token the way oauth4webapi validates one; it does not check the signature. `header` and
 * `claims` override the defaults.
 */
function identityToken(sub: string, header = {}, claims = {}): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const payload = { iss: ISSUER, aud: "studio-client", sub, iat: now, exp: now + 300, ...claims };
  return `${encode({ alg: "RS256", ...header })}.${encode(payload)}.signature`;
}

/**
 * An identity provider that issues grants like the console's.
 * - The sign-in grant has no resource, and UserInfo refuses any token audienced at a workspace.
 * - `authorize` answers a `prompt=none` authorization for one or more `resource`s with a code, or
 *   with `login_required` once the console session is gone; `failAuthorizeWith` fails the next one
 *   with another error.
 * - The code exchange fails as a whole with `invalid_target`, naming the first one, when the user
 *   is not a member of an authorized workspace's organization. It answers a token audienced at the
 *   requested resources, a subset of the authorized ones, or all of them; the refresh token covers
 *   every authorized resource.
 * - A refresh asks for one covered resource; another answers `invalid_target` "requested resource
 *   invalid". A refresh for a workspace the user lost answers `invalid_target` without using the
 *   refresh token. Otherwise each refresh token refreshes once; any other answers `invalid_grant`.
 * - A rotated workspace refresh token used again answers `invalid_grant`, is kept in `replays`,
 *   and revokes every workspace refresh token, the newest included.
 * - A `prompt=none` authorization for `scope=openid` without a resource is an identity check: its
 *   code exchange answers an ID token of the console's current user, recorded in
 *   `identityExchanges`; the sign-in grant and the workspace ones stay as they were.
 * - `failExchangeWith` fails the next code exchange, an identity check's included, with a
 *   response, or a thrown error.
 * - `switchUser` signs another user in to the console, a member of `workspaces` only; the grants
 *   and login tokens already issued keep working, for their own user.
 */
function fakeIdp(
  initialWorkspaces: Workspace[],
  initialSubject: string,
  { loginExpiresIn = 3600, workspaceExpiresIn = 600 } = {},
) {
  let workspaces = initialWorkspaces;
  let subject = initialSubject;
  let email = "ada@example.com";
  const refreshes: URLSearchParams[] = [];
  const replays: string[] = [];
  const rotated = new Set<string>();
  let exchangeFailure: Response | Error | undefined;
  const exchanges: URLSearchParams[] = [];
  const identityExchanges: URLSearchParams[] = [];
  const authorizations: URLSearchParams[] = [];
  const userinfoStatuses: number[] = [];
  const members = new Set(workspaces.map((w) => w.url));
  const loginRefreshTokens = new Set<string>();
  // By refresh token: the resources it covers; `null` for the login grant.
  const grants = new Map<string, string[] | null>();
  // By access token: its audience; `null` for the login token.
  const audiences = new Map<string, string | string[] | null>();
  // By login access or refresh token: the user it was issued to, as UserInfo answers.
  const loginUsers = new Map<string, { sub: string; workspaces: Workspace[] }>();
  const codes = new Map<string, { resources: string[]; challenge: string; identity: boolean }>();
  let consoleSession = true;
  let authorizeFailure: string | undefined;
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
    user = { sub: subject, workspaces },
  ) {
    let accessToken: string;
    let refreshToken: string;
    if (audience === null) {
      loginGeneration += 1;
      accessToken = `login-access-token-${loginGeneration}`;
      refreshToken = `login-refresh-${loginGeneration}`;
      loginRefreshTokens.add(refreshToken);
      loginUsers.set(accessToken, user);
      loginUsers.set(refreshToken, user);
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
    const error = authorizeFailure ?? (consoleSession ? undefined : "login_required");
    authorizeFailure = undefined;
    if (error) {
      callback.searchParams.set("error", error);
    } else {
      const code = `code-${authorizations.length}`;
      codes.set(code, {
        resources: params.getAll("resource"),
        challenge: params.get("code_challenge")!,
        identity: params.get("scope") === "openid" && !params.has("resource"),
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
          id_token: idToken({ sub: subject, email }),
        });
      }
      (code.identity ? identityExchanges : exchanges).push(body);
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
      if (code.identity) {
        return Response.json({
          access_token: "identity-access-token",
          token_type: "Bearer",
          expires_in: 60,
          id_token: identityToken(subject),
        });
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
      return Response.json(issue(null, null, loginExpiresIn, loginUsers.get(presented)));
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
          ? Response.json(loginUsers.get(bearer))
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
    identityExchanges,
    authorizations,
    userinfoStatuses,
    loginRefreshTokens,
    audienceOf: (accessToken: string) => audiences.get(accessToken),
    addWorkspace: (added: Workspace) => {
      workspaces.push(added);
      members.add(added.url);
    },
    removeMember: (resource: string) => members.delete(resource),
    switchUser: (next: string, nextEmail: string, list: Workspace[]) => {
      subject = next;
      email = nextEmail;
      workspaces = list;
      members.clear();
      for (const w of list) members.add(w.url);
    },
    endConsoleSession: () => {
      consoleSession = false;
    },
    failAuthorizeWith: (error: string) => {
      authorizeFailure = error;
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

/**
 * Cookies a browser keeps, by name and `Path`: deleted ones are dropped.
 * - A request carries a cookie only when its path is within the cookie's `Path`.
 * - A deletion drops only the cookie with the same name and `Path`.
 */
class CookieJar {
  private readonly cookies = new Map<string, { name: string; value: string; path: string }>();

  constructor(setCookies: string[] = []) {
    this.apply(setCookies);
  }

  apply(setCookies: string[]): void {
    for (const setCookie of setCookies) {
      const [pair, ...attributes] = setCookie.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      const path =
        attributes
          .map((attribute) => attribute.trim())
          .find((attribute) => /^path=/i.test(attribute))
          ?.slice("path=".length) || "/";
      const key = `${name};${path}`;
      if (value === "" || /max-age=0/i.test(setCookie)) this.cookies.delete(key);
      else this.cookies.set(key, { name, value, path });
    }
  }

  get(name: string): string | undefined {
    return [...this.cookies.values()].find((cookie) => cookie.name === name)?.value;
  }

  entries(): [string, string][] {
    return [...this.cookies.values()].map(({ name, value }) => [name, value]);
  }

  /** The cookies' `Path`s by name. */
  paths(name: string): string[] {
    return [...this.cookies.values()].filter((c) => c.name === name).map((c) => c.path);
  }

  /** The `Cookie` header of a request for `path`. */
  header(path = "/"): string {
    return [...this.cookies.values()]
      .filter(
        (cookie) =>
          path === cookie.path ||
          path.startsWith(cookie.path.endsWith("/") ? cookie.path : `${cookie.path}/`),
      )
      .map(({ name, value }) => `${name}=${value}`)
      .join("; ");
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
          new Request(url, { headers: { cookie: jar.header(url.pathname) } }),
          telemetry,
        );
      } else {
        response = await handleProxyRequest(
          auth,
          directory,
          new NextRequest(url, {
            ...(hops === 0 && init),
            headers: { ...(hops === 0 && init.headers), cookie: jar.header(url.pathname) },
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
          ? url.searchParams.get("scope") === "openid"
            ? "identity"
            : "authorize"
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

  /** Signs in again as the identity provider's current user; returns the callback's response. */
  async function signInAgain(returnTo: string) {
    const started = await startSignIn(auth, returnTo, telemetry.sli);
    jar.apply(started.headers.getSetCookie());
    const state = new URL(started.headers.get("Location")!).searchParams.get("state");
    const response = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=c&state=${state}`, {
        headers: { cookie: jar.header(CALLBACK_PATH) },
      }),
      telemetry,
    );
    jar.apply(response.headers.getSetCookie());
    return response;
  }

  return {
    idp,
    auth,
    jar,
    directory,
    telemetry,
    counted,
    warnings,
    infos,
    visit,
    forwardedToken,
    signInAgain,
  };
}

const AUTHORIZED = ["authorize", "callback"];

function target(id: string) {
  return { workspaceId: id, organizationId: "org1", resource: `https://${id}.w.example.test` };
}

function refreshBody(id: string) {
  return { ...target(id), path: `/org1/workspaces/${id}` };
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

    const { response, trail, forwarded } = await visit("/org1/workspaces/ws1/patients");

    expect(trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1/patients"]);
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
    expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org1/workspaces/ws1"]);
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
        path: "/org1/workspaces/ws1",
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
      new Request(callback, { headers: { cookie: jar.header(CALLBACK_PATH) } }),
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
    expect(
      setCookies.find((c) => c.startsWith(`${TOKEN_COOKIE}=`) && !/Max-Age=0/i.test(c)),
    ).toMatch(/; Path=\/org1\/workspaces\/ws1(;|$)/i);
    expect(setCookies.join("\n")).not.toContain("token-for-");
    expect(setCookies.join("\n")).not.toContain("refresh-1");
    expect(setCookies.join("\n")).not.toContain("ws2.w.example.test");
  });

  it("keeps one token per workspace, on its path, so going back needs no refresh", async () => {
    const { idp, jar, visit, forwardedToken, counted, infos } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
    ]);

    const trails = [];
    for (const [org, id] of [
      ["org1", "ws1"],
      ["org2", "ws2"],
      ["org1", "ws1"],
    ]) {
      const { trail, forwarded } = await visit(`/${org}/workspaces/${id}`);
      trails.push(trail);
      expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: id });
    }

    expect(trails).toEqual([[...AUTHORIZED, "/org1/workspaces/ws1"], [], []]);
    expect(jar.paths(TOKEN_COOKIE).sort()).toEqual([
      "/org1/workspaces/ws1",
      "/org2/workspaces/ws2",
    ]);
    expect(idp.refreshes.map((r) => [r.get("refresh_token"), r.getAll("resource")])).toEqual([
      ["refresh-1", ["https://ws2.w.example.test"]],
    ]);
    expect(infos).toEqual([]);
    expect(
      (await counted()).map((c) => [c.attributes["studio.workspace_token.mint"], c.value]),
    ).toEqual([
      ["authorize", 1],
      ["initial", 1],
    ]);
  });

  it("refreshes an expiring token for its own workspace", async () => {
    const { idp, visit, forwardedToken } = await setup(undefined, { workspaceExpiresIn: 200 });
    await visit("/org1/workspaces/ws2");
    expire();

    const { trail, forwarded } = await visit("/org1/workspaces/ws2/patients");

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
    await visit("/org1/workspaces/ws1");
    const headers = new Headers({ cookie: jar.header() });
    const body = (id: string) => ({ ...target(id), path: `/org1/workspaces/${id}` });

    const results = await Promise.all([
      auth.api.refreshWorkspaceToken({ body: body("ws1"), headers }),
      auth.api.refreshWorkspaceToken({ body: body("ws1"), headers }),
      auth.api.refreshWorkspaceToken({ body: body("ws2"), headers }),
    ]);

    expect(results.every((result) => result.ok)).toBe(true);
    // Either workspace can reach the identity provider first; each refresh token is used once.
    expect(idp.refreshes.map((r) => r.get("refresh_token"))).toEqual(["refresh-1", "refresh-2"]);
  });

  it("lets a server action get or refresh its path's token, without a redirect", async () => {
    const { idp, visit, forwardedToken } = await setup(undefined, {
      workspaceExpiresIn: 200,
    });
    await visit("/org1/workspaces/ws1");
    const action = { method: "POST", headers: { "next-action": "abc" } };

    const minted = await visit("/org1/workspaces/ws2/patients", action);
    expire();
    const refreshed = await visit("/org1/workspaces/ws2/patients", action);

    expect([minted.trail, refreshed.trail]).toEqual([[], []]);
    expect(await forwardedToken(minted.forwarded)).toMatchObject({ workspaceId: "ws2" });
    expect(await forwardedToken(refreshed.forwarded)).toMatchObject({
      workspaceId: "ws2",
      accessToken: "token-for-ws2.w.example.test-3",
    });
    expect(idp.authorizations).toHaveLength(1);
  });

  it("authorizes a workspace created since the grant only when a page opens it", async () => {
    const { idp, visit, forwardedToken } = await setup();
    await visit("/org1/workspaces/ws1");
    idp.addWorkspace(workspace("ws3"));

    const elsewhere = await visit("/org1/workspaces/ws2");
    const opened = await visit("/org1/workspaces/ws3");

    expect(elsewhere.trail).toEqual([]);
    expect(opened.trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws3"]);
    expect(idp.authorizations[1].getAll("resource")).toEqual([
      "https://ws3.w.example.test",
      "https://ws1.w.example.test",
      "https://ws2.w.example.test",
    ]);
    expect(await forwardedToken(opened.forwarded)).toMatchObject({ workspaceId: "ws3" });
  });

  it("refuses a workspace whose organization the user left, and keeps the grant for the others", async () => {
    const { idp, jar, visit, forwardedToken, warnings, counted } = await setup(
      [workspace("ws1", true, "org1"), workspace("ws2", true, "org2")],
      { workspaceExpiresIn: 200 },
    );
    await visit("/org1/workspaces/ws1");
    await visit("/org2/workspaces/ws2");
    await counted();
    idp.removeMember("https://ws1.w.example.test");
    expire();

    const refused = await visit("/org1/workspaces/ws1");
    const again = await visit("/org1/workspaces/ws1");

    expect([refused.trail, again.trail]).toEqual([
      ["/?unavailable=refused"],
      ["/?unavailable=refused"],
    ]);
    expect(await forwardedToken(refused.forwarded)).toBeNull();
    expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org2/workspaces/ws2"]);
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
        "studio.workspace_token.mint": "refresh",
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
          "studio.workspace_token.mint": "refresh",
          "tenant.id": "ws1",
        },
      },
    ]);

    // The refused refresh left the grant usable.
    const later = await visit("/org2/workspaces/ws2");
    expect(later.trail).toEqual([]);
    expect(await forwardedToken(later.forwarded)).toMatchObject({ workspaceId: "ws2" });
  });

  it("authorizes again without a workspace the whole exchange was refused for", async () => {
    const { idp, visit, forwardedToken, counted } = await setup([
      workspace("ws1"),
      workspace("ws2", true, "org2"),
    ]);
    idp.removeMember("https://ws2.w.example.test");

    const { trail, forwarded } = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual([
      ...AUTHORIZED,
      "/org1/workspaces/ws1",
      ...AUTHORIZED,
      "/org1/workspaces/ws1",
    ]);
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

  it("signs in again on a refused workspace, then shows the refusal, without a loop", async () => {
    const { idp, jar, visit, forwardedToken, signInAgain } = await setup([workspace("ws1")]);
    idp.removeMember("https://ws1.w.example.test");

    const first = await visit("/org1/workspaces/ws1");
    const signedIn = await signInAgain("/?unavailable=refused");
    const second = await visit("/org1/workspaces/ws1");

    expect(first.trail).toEqual([...AUTHORIZED, REFUSED_SIGN_IN]);
    expect(signedIn.headers.get("Location")).toBe("/?unavailable=refused");
    // The same user signed in: its refusal and grant are kept.
    expect(jar.get(REFUSED_COOKIE)).toBeDefined();
    expect(second.trail).toEqual(["/?unavailable=refused"]);
    expect(second.response.headers.get("x-middleware-next")).toBe("1");
    expect(await forwardedToken(second.forwarded)).toBeNull();
    expect(idp.authorizations).toHaveLength(1);
  });

  it("authorizes again when the grant is no longer honoured", async () => {
    const { idp, visit, forwardedToken, counted } = await setup(undefined, {
      workspaceExpiresIn: 200,
    });
    await visit("/org1/workspaces/ws1");
    await counted();
    idp.revokeWorkspaceGrants();
    expire();

    const { trail, forwarded } = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect((await counted()).map((c) => c.attributes)).toEqual([
      { "sli.outcome": "served", "studio.workspace_token.mint": "refresh", "tenant.id": "ws1" },
      { "sli.outcome": "served", "studio.workspace_token.mint": "authorize" },
    ]);
  });

  it("sends the user to sign-in when the console session is gone", async () => {
    const { idp, visit, counted } = await setup();
    idp.endConsoleSession();

    const { trail } = await visit("/org1/workspaces/ws1/patients?page=2");

    expect(trail).toEqual([
      ...AUTHORIZED,
      "/auth/sign-in?returnTo=%2Forg1%2Fworkspaces%2Fws1%2Fpatients%3Fpage%3D2",
    ]);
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
        path: "/org1/workspaces/ws1",
      },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());

    const response = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=stolen&state=other`, {
        headers: { cookie: jar.header(CALLBACK_PATH) },
      }),
      telemetry,
    );

    expect(response.headers.get("Location")).toContain("/auth/sign-in/error");
    expect(idp.exchanges).toEqual([]);
  });

  it("never redirects a server action without a grant, and forwards it without a token", async () => {
    const { idp, visit, forwardedToken } = await setup();

    const { response, trail, forwarded } = await visit("/org1/workspaces/ws1/patients", {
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

    const { forwarded } = await visit(`/org0/workspaces/${workspaces[0].id}`);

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

    const first = await visit("/org1/workspaces/ws1");
    const second = await visit("/org1/workspaces/ws1");

    expect(first.trail).toEqual([
      ...AUTHORIZED,
      "/org1/workspaces/ws1",
      "/?unavailable=sign_in_failed",
    ]);
    expect(second.trail).toEqual(["/?unavailable=sign_in_failed"]);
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

    const { response, trail } = await visit("/org1/workspaces/ws1/patients", {
      headers: { "next-router-prefetch": "1" },
    });

    expect(trail).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(idp.authorizations).toEqual([]);
    expect(response.headers.getSetCookie().join()).not.toContain("workspace_authorize");
  });

  it("reads no token minted for another user than the account cookie's", async () => {
    const ada = await setup();
    await ada.visit("/org1/workspaces/ws1");
    const grace = await setup(undefined, { subject: "user-456" });
    const mixed = new Headers({
      cookie: `${grace.jar.header()}; ${TOKEN_COOKIE}=${ada.jar.get(TOKEN_COOKIE)}`,
    });

    expect(await grace.auth.api.readWorkspaceToken({ headers: mixed })).toBeNull();
  });

  it("reads no refusal made to another user than the account cookie's", async () => {
    const ada = await setup([workspace("ws1")]);
    ada.idp.removeMember(target("ws1").resource);
    await ada.visit("/org1/workspaces/ws1");
    const grace = await setup([workspace("ws1")], { subject: "user-456" });
    const mixed = new Headers({
      cookie: `${grace.jar.header()}; ${REFUSED_COOKIE}=${ada.jar.get(REFUSED_COOKIE)}`,
    });

    expect(
      await ada.auth.api.readWorkspaceRefusals({
        headers: new Headers({ cookie: ada.jar.header() }),
      }),
    ).toEqual([resourceKey(target("ws1").resource)]);
    expect(await grace.auth.api.readWorkspaceRefusals({ headers: mixed })).toEqual([]);
  });

  it("recovers when the console signs in another user, refused every workspace of the session", async () => {
    const { idp, jar, visit, forwardedToken, signInAgain } = await setup(
      [workspace("ws1"), workspace("ws2")],
      { workspaceExpiresIn: 200 },
    );
    await visit("/org1/workspaces/ws1");
    idp.switchUser("user-456", "grace@example.com", [workspace("ws9", true, "org9")]);
    // The session's grant is gone, so the page authorizes as the console's user.
    idp.revokeWorkspaceGrants();
    expire();

    const refused = await visit("/org1/workspaces/ws1");
    expect(refused.trail).toEqual([...AUTHORIZED, REFUSED_SIGN_IN]);

    const signedIn = await signInAgain("/?unavailable=refused");
    expect(signedIn.headers.get("Location")).toBe("/?unavailable=refused");
    // The refused grant was dropped; the sign-in expires the previous user's refusals.
    const expired = signedIn.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c));
    expect(expired.some((c) => c.startsWith(`${REFUSED_COOKIE}=`))).toBe(true);
    expect(jar.get(REFUSED_COOKIE)).toBeUndefined();
    expect(jar.get(GRANT_COOKIE)).toBeUndefined();

    const previous = await visit("/org1/workspaces/ws1");
    expect(previous.trail).toEqual(["/?unavailable=not_found"]);
    expect(await forwardedToken(previous.forwarded)).toBeNull();

    const opened = await visit("/org9/workspaces/ws9");
    expect(opened.trail).toEqual([...AUTHORIZED, "/org9/workspaces/ws9"]);
    expect(await forwardedToken(opened.forwarded)).toMatchObject({
      subject: "user-456",
      workspaceId: "ws9",
    });
  });

  it("signs the console's user in when its authorization is for another user", async () => {
    const { idp, jar, visit, forwardedToken, signInAgain } = await setup([workspace("ws1")]);
    await visit("/org1/workspaces/ws2");
    await visit("/org1/workspaces/ws1");
    idp.switchUser("user-456", "grace@example.com", [workspace("ws1")]);
    idp.revokeWorkspaceGrants();
    jar.apply([`${TOKEN_COOKIE}=; Path=/org1/workspaces/ws1; Max-Age=0`]);
    idp.failExchangeWith(
      Response.json({
        access_token: idToken({ sub: "user-456" }),
        refresh_token: "refresh-other",
        token_type: "Bearer",
        expires_in: 600,
      }),
    );

    const mismatched = await visit("/org1/workspaces/ws1");
    expect(mismatched.trail).toEqual([
      ...AUTHORIZED,
      "/auth/sign-in?returnTo=%2Forg1%2Fworkspaces%2Fws1",
    ]);

    const signedIn = await signInAgain("/org1/workspaces/ws1");
    expect(jar.get(GRANT_COOKIE)).toBeUndefined();
    expect(signedIn.headers.get("Location")).toBe("/org1/workspaces/ws1");

    const opened = await visit("/org1/workspaces/ws1");
    expect(opened.trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
    expect(await forwardedToken(opened.forwarded)).toMatchObject({ subject: "user-456" });
  });

  it("expires another user's grant and token at `/` when the console's user signs in", async () => {
    const { idp, jar, visit, signInAgain } = await setup();
    await visit("/org1/workspaces/ws1");
    jar.apply([`${TOKEN_COOKIE}=${jar.get(TOKEN_COOKIE)}; Path=/; Max-Age=600`]);
    idp.switchUser("user-456", "grace@example.com", [workspace("ws9", true, "org9")]);

    const signedIn = await signInAgain("/");

    const expired = signedIn.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c));
    for (const name of [GRANT_COOKIE, TOKEN_COOKIE]) {
      expect(expired.some((c) => c.startsWith(`${name}=`) && /Path=\/(;|$)/i.test(c))).toBe(true);
    }
    expect(jar.get(GRANT_COOKIE)).toBeUndefined();
    expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org1/workspaces/ws1"]);
  });

  it("signs in again when the identity provider denies the authorization", async () => {
    const { idp, jar, visit } = await setup([workspace("ws1")]);
    idp.failExchangeWith(Response.json({ error: "access_denied" }, { status: 400 }));

    const { trail } = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual([...AUTHORIZED, REFUSED_SIGN_IN]);
    expect(jar.get(REFUSED_COOKIE)).toBeDefined();
  });

  it("keeps the workspace cookies when the same user signs in again", async () => {
    const { jar, visit, signInAgain, idp } = await setup();
    await visit("/org1/workspaces/ws1");
    const grant = jar.get(GRANT_COOKIE);

    const signedIn = await signInAgain("/");
    expect(signedIn.headers.getSetCookie().some((c) => c.startsWith(`${GRANT_COOKIE}=`))).toBe(
      false,
    );
    expect(jar.get(GRANT_COOKIE)).toBe(grant);
    const again = await visit("/org1/workspaces/ws2");

    expect(again.trail).toEqual([]);
    expect(idp.authorizations).toHaveLength(1);
  });

  it("expires the workspace cookies on sign-out, with a pending authorization's own path", async () => {
    const { auth, jar, visit } = await setup();
    await visit("/org1/workspaces/ws1");
    jar.apply([`${TOKEN_COOKIE}=${jar.get(TOKEN_COOKIE)}; Path=/; Max-Age=600`]);
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: [target("ws2").resource],
        target: target("ws2"),
        returnTo: "/",
        path: "/org1/workspaces/ws1",
      },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());
    const legacy = `${AUTHORIZE_COOKIE}_${resourceKey("ws.legacy")}`;
    jar.apply([`${legacy}=${"x".repeat(700)}; Path=/; Max-Age=600`]);
    expect(jar.paths(AUTHORIZE_COOKIE)).toEqual([CALLBACK_PATH]);

    const signOut = await auth.handler(
      new Request(`${STUDIO}/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar.header("/auth/sign-out"), origin: STUDIO },
      }),
    );
    jar.apply(signOut.headers.getSetCookie());

    const expired = signOut.headers.getSetCookie().filter((c) => /Max-Age=0/i.test(c));
    for (const name of [TOKEN_COOKIE, GRANT_COOKIE]) {
      expect(expired.some((c) => c.startsWith(`${name}=`))).toBe(true);
    }
    expect(jar.entries().filter(([name]) => name.startsWith(AUTHORIZE_COOKIE))).toEqual([]);
    // A token on a workspace path outlives sign-out, unreadable without the account cookie.
    expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org1/workspaces/ws1"]);
    expect(
      await auth.api.readWorkspaceToken({
        headers: new Headers({ cookie: jar.header("/org1/workspaces/ws1") }),
      }),
    ).toBeNull();
  });

  it("redirects a workspace callback to a path, whatever host the request names", async () => {
    const { auth, idp, jar, telemetry } = await setup();
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: [target("ws1").resource],
        target: target("ws1"),
        returnTo: "/patients",
        path: "/org1/workspaces/ws1",
      },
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
        headers: { cookie: jar.header(callback.pathname) },
      }),
      telemetry,
    );

    expect(completed.headers.get("Location")).toBe("/patients");
  });

  it("replaces a pending authorization with a new one, whose callback alone completes", async () => {
    const browser = await setup();
    const { auth, idp, jar, telemetry } = browser;
    const start = async (id: string, returnTo: string) => {
      const started = await auth.api.authorizeWorkspaces({
        body: {
          resources: [target("ws1").resource, target("ws2").resource],
          target: target(id),
          returnTo,
          path: `/org1/workspaces/${id}`,
        },
        headers: new Headers({ cookie: jar.header() }),
        returnHeaders: true,
      });
      jar.apply(started.headers.getSetCookie());
      if (!started.response.ok) throw new Error(started.response.reason);
      return started.response.url;
    };
    const first = await start("ws1", "/a");
    const second = await start("ws2", "/b");
    expect(jar.paths(AUTHORIZE_COOKIE)).toEqual([CALLBACK_PATH]);

    const complete = async (url: string) => {
      const callback = idp.authorize(new URL(url)).headers.get("Location")!;
      const completed = await handleAuthRequest(
        auth,
        new Request(callback, { headers: { cookie: jar.header(CALLBACK_PATH) } }),
        telemetry,
      );
      jar.apply(completed.headers.getSetCookie());
      return completed;
    };
    const replaced = await complete(first);

    expect(replaced.headers.get("Location")).toBe("/");
    expect(idp.exchanges).toEqual([]);
    expect(jar.paths(AUTHORIZE_COOKIE)).toEqual([CALLBACK_PATH]);
    const completed = await complete(second);
    expect(completed.headers.get("Location")).toBe("/b");
    expect(idp.exchanges).toHaveLength(1);
    expect(jar.paths(AUTHORIZE_COOKIE)).toEqual([]);
    expect(
      await auth.api.readWorkspaceToken({
        headers: new Headers({ cookie: jar.header("/org1/workspaces/ws2") }),
      }),
    ).toMatchObject({ workspaceId: "ws2" });
  });

  it("sends the callback of a replaced authorization home, then authorizes again", async () => {
    const browser = await setup();
    const { auth, idp, jar, telemetry } = browser;
    const urls = [];
    for (const returnTo of ["/a", "/b"]) {
      const started = await auth.api.authorizeWorkspaces({
        body: {
          resources: [target("ws1").resource],
          target: target("ws1"),
          returnTo,
          path: "/org1/workspaces/ws1",
        },
        returnHeaders: true,
      });
      jar.apply(started.headers.getSetCookie());
      if (!started.response.ok) throw new Error(started.response.reason);
      urls.push(started.response.url);
    }

    const callback = idp.authorize(new URL(urls[0])).headers.get("Location")!;
    const replaced = await handleAuthRequest(
      auth,
      new Request(callback, { headers: { cookie: jar.header(CALLBACK_PATH) } }),
      telemetry,
    );
    jar.apply(replaced.headers.getSetCookie());
    expect(idp.exchanges).toEqual([]);
    const retried = await browser.visit("/org1/workspaces/ws1");

    expect(replaced.status).toBe(302);
    expect(replaced.headers.get("Location")).toBe("/");
    expect(retried.trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
    expect(idp.exchanges).toHaveLength(1);
    expect(await browser.forwardedToken(retried.forwarded)).toMatchObject({ workspaceId: "ws1" });
  });

  it("expires a pending authorization with the attributes it was written with", async () => {
    const { auth, idp, jar, telemetry } = await setup();
    const started = await auth.api.authorizeWorkspaces({
      body: {
        resources: [target("ws1").resource],
        target: target("ws1"),
        returnTo: "/",
        path: "/org1/workspaces/ws1",
      },
      returnHeaders: true,
    });
    jar.apply(started.headers.getSetCookie());
    if (!started.response.ok) throw new Error(started.response.reason);
    const callback = idp.authorize(new URL(started.response.url)).headers.get("Location")!;
    const completed = await handleAuthRequest(
      auth,
      new Request(callback, { headers: { cookie: jar.header(CALLBACK_PATH) } }),
      telemetry,
    );

    const attributes = (setCookie: string | undefined) =>
      setCookie
        ?.split(";")
        .slice(1)
        .map((attribute) => attribute.trim().toLowerCase())
        .filter((attribute) => !/^(max-age|expires)=/.test(attribute))
        .sort();
    const find = (setCookies: string[]) =>
      setCookies.find((c) => c.startsWith(`${AUTHORIZE_COOKIE}=`));
    const written = find(started.headers.getSetCookie());
    const expired = find(completed.headers.getSetCookie());
    expect(written).toMatch(/Max-Age=600/i);
    expect(expired).toMatch(/Max-Age=0/i);
    expect(attributes(written)).toEqual(
      ["httponly", `path=${CALLBACK_PATH}`, "samesite=lax", "secure"].sort(),
    );
    expect(attributes(expired)).toEqual(attributes(written));
  });

  it("sends a workspace callback with no pending authorization home, without a loop", async () => {
    const { auth, idp, jar, telemetry, visit, forwardedToken } = await setup();

    const orphan = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=c&state=ws.unknown`, {
        headers: { cookie: jar.header(CALLBACK_PATH) },
      }),
      telemetry,
    );
    jar.apply(orphan.headers.getSetCookie());
    const retried = await visit("/org1/workspaces/ws1");

    expect(orphan.headers.get("Location")).toBe("/");
    expect(retried.trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
    expect(await forwardedToken(retried.forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect(idp.exchanges).toHaveLength(1);
  });

  it("sends a page whose authorization cookie would not fit to the selection page", async () => {
    const { idp, visit, forwardedToken } = await setup();

    const { trail, forwarded } = await visit(`/org1/workspaces/ws1/patients?q=${"x".repeat(4096)}`);

    expect(trail).toEqual(["/?unavailable=sign_in_failed"]);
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

      const failed = await visit("/org1/workspaces/ws1");
      const refusals = await auth.api.readWorkspaceRefusals({
        headers: new Headers({ cookie: jar.header() }),
      });
      const retried = await visit("/org1/workspaces/ws1");

      expect(failed.trail).toEqual([...AUTHORIZED, "/?unavailable=sign_in_failed"]);
      expect(await forwardedToken(failed.forwarded)).toBeNull();
      expect(refusals).toEqual([]);
      expect(retried.trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
      expect(await forwardedToken(retried.forwarded)).toMatchObject({ workspaceId: "ws1" });
    },
  );

  it("refuses only the workspace an exchange names, when its URL extends another's", async () => {
    const short = { ...workspace("ws1"), url: "https://ws.example.test" };
    const long = { ...workspace("ws2", true, "org2"), url: "https://ws.example.test.eu" };
    const { idp, visit, forwardedToken } = await setup([short, long]);
    idp.removeMember(long.url);

    const { trail, forwarded } = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual([
      ...AUTHORIZED,
      "/org1/workspaces/ws1",
      ...AUTHORIZED,
      "/org1/workspaces/ws1",
    ]);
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
        path: "/org1/workspaces/ws1",
      },
      returnHeaders: true,
    });

    const first = await visit("/org0/workspaces/ws0");
    // Sorted by organization name, ws99 comes last.
    const last = await visit("/org99/workspaces/ws99");

    expect(started.headers.getSetCookie()[0].length).toBeLessThan(4096);
    expect(await forwardedToken(first.forwarded)).toMatchObject({ workspaceId: "ws0" });
    expect(last.trail).toEqual([...AUTHORIZED, "/org99/workspaces/ws99"]);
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
      await visit("/org1/workspaces/ws1");
      const headers = new Headers({ cookie: jar.header() });

      const concurrent = await Promise.all(
        ["ws1", "ws2"].map((id) =>
          auth.api.refreshWorkspaceToken({ body: refreshBody(id), headers, returnHeaders: true }),
        ),
      );
      jar.apply(concurrent[kept].headers.getSetCookie());
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(Date.now() + 31_000);
      const later = await auth.api.refreshWorkspaceToken({
        body: refreshBody("ws1"),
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
    await visit("/org1/workspaces/ws1");
    idp.removeMember(target("ws1").resource);
    const headers = new Headers({ cookie: jar.header() });

    const refresh = (id: string) =>
      auth.api.refreshWorkspaceToken({ body: refreshBody(id), headers, returnHeaders: true });

    const losing = refresh("ws1");
    // The refresh for ws2 starts while the one for ws1 is at the identity provider.
    await vi.waitFor(() => expect(idp.refreshes).toHaveLength(1));
    const [lost, kept] = await Promise.all([losing, refresh("ws2")]);
    const refusals = async (setCookies: string[]) =>
      auth.api.readWorkspaceRefusals({
        headers: new Headers({ cookie: `${jar.header()}; ${new CookieJar(setCookies).header()}` }),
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
    await visit("/org1/workspaces/ws1");
    idp.removeMember(target("ws1").resource);
    expire();

    const { trail, forwarded } = await visit("/org1/workspaces/ws1/patients", {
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

  const scope = (workspace: string, org = "org1") => ({ org, workspace });

  it("keeps a fresh token with no I/O", async () => {
    const { auth, idp, jar, visit, directory, telemetry } = await setup();
    await visit("/org1/workspaces/ws1");
    idp.fetch.mockClear();

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header("/org1/workspaces/ws1") }),
      scope("ws1"),
      "/org1/workspaces/ws1",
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
      { ...workspace("ws4"), status: "disabled" },
    ]);

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header() }),
      scope("ws2", "org2"),
      "/org2/workspaces/ws2",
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

  it.each([
    ["is not issuable", "ws3"],
    ["is disabled", "ws4"],
    ["is not listed", "ws9"],
  ])(
    "fails with workspace_not_found when the path's workspace %s, never using another",
    async (_, id) => {
      const { auth, jar, visit, directory, telemetry } = await setup([
        workspace("ws1"),
        workspace("ws3", false),
        { ...workspace("ws4"), status: "disabled" },
      ]);
      await visit("/org1/workspaces/ws1");
      // A token from the cookie at `/` that older versions wrote.
      jar.apply([`${TOKEN_COOKIE}=${jar.get(TOKEN_COOKIE)}; Path=/; Max-Age=600`]);

      const ensured = await ensureWorkspaceToken(
        auth,
        directory,
        new Headers({ cookie: jar.header(`/org1/workspaces/${id}`) }),
        scope(id),
        `/org1/workspaces/${id}`,
        telemetry,
      );
      jar.apply(ensured.setCookies);

      expect(ensured).toMatchObject({ ok: false, error: "workspace_not_found" });
      expect(await auth.api.readWorkspaceToken({ headers: ensured.headers })).toBeNull();
      expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org1/workspaces/ws1"]);
    },
  );

  it("fails with workspace_not_found for a workspace under another organization's path", async () => {
    const { idp, auth, jar, directory, telemetry } = await setup([
      workspace("ws1", true, "org1"),
      workspace("ws2", true, "org2"),
    ]);

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header("/org2/workspaces/ws1") }),
      scope("ws1", "org2"),
      "/org2/workspaces/ws1",
      telemetry,
    );

    expect(ensured).toMatchObject({ ok: false, error: "workspace_not_found" });
    expect(ensured.setCookies.filter((c) => c.startsWith(`${TOKEN_COOKIE}=`))).toEqual([]);
    expect(idp.refreshes).toEqual([]);
  });

  it("writes the token on the scope's path and expires the one at `/`", async () => {
    const { auth, jar, visit, directory, telemetry } = await setup();
    await visit("/org1/workspaces/ws1");
    jar.apply([`${TOKEN_COOKIE}=${jar.get(TOKEN_COOKIE)}; Path=/; Max-Age=600`]);

    const ensured = await ensureWorkspaceToken(
      auth,
      directory,
      new Headers({ cookie: jar.header("/org1/workspaces/ws2") }),
      scope("ws2"),
      "/org1/workspaces/ws2",
      telemetry,
    );
    jar.apply(ensured.setCookies);

    expect(ensured).toMatchObject({ ok: true, data: { workspaceId: "ws2" } });
    expect(await auth.api.readWorkspaceToken({ headers: ensured.headers })).toMatchObject({
      workspaceId: "ws2",
    });
    const token = ensured.setCookies.filter((c) => c.startsWith(`${TOKEN_COOKIE}=`));
    expect(token).toEqual([
      expect.stringMatching(/; Max-Age=0.*; Path=\/(;|$)|; Path=\/;.*Max-Age=0/i),
      expect.stringMatching(/; Path=\/org1\/workspaces\/ws2(;|$)/i),
    ]);
    expect(jar.paths(TOKEN_COOKIE).sort()).toEqual([
      "/org1/workspaces/ws1",
      "/org1/workspaces/ws2",
    ]);
  });
});

describe("handleProxyRequest", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rejects a call rendered for another workspace than its path's, before the app", async () => {
    const { visit } = await setup();
    await visit("/org1/workspaces/ws2");

    const { response } = await visit("/org1/workspaces/ws2/patients/mrn-123", {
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
    ["a call rendered for its path's workspace", "POST", "ws2"],
    ["a page, whatever it names", "GET", "ws1"],
  ])("forwards %s", async (_, method, rendered) => {
    const { visit } = await setup();
    await visit("/org1/workspaces/ws2");

    const { response } = await visit("/org1/workspaces/ws2/patients", {
      method,
      headers: { "x-studio-rendered-workspace": rendered },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it.each(["/", "/?unavailable=refused", "/?next=%2Fpatients"])(
    "forwards %s without a redirect or a workspace token",
    async (path) => {
      const { idp, visit, forwardedToken } = await setup();

      const { trail, forwarded } = await visit(path);

      expect(trail).toEqual([]);
      expect(idp.authorizations).toEqual([]);
      expect(idp.refreshes).toEqual([]);
      expect(await forwardedToken(forwarded)).toBeNull();
    },
  );

  it.each([
    ["/patients", "/?next=%2Fpatients"],
    ["/patients/p-1/ingestions?tab=2", "/?next=%2Fpatients%2Fp-1%2Fingestions%3Ftab%3D2"],
  ])("sends the unscoped %s to the selection page", async (path, selection) => {
    const { visit } = await setup();

    const { trail } = await visit(path);

    expect(trail).toEqual([selection]);
  });

  it.each(["/models", "/settings/models"])(
    "sends %s to the Models of the user's only organization, else the selection page",
    async (path) => {
      const single = await setup();
      expect((await single.visit(path)).trail).toEqual(["/org1/models"]);

      // Each setup answers with its own identity provider.
      const several = await setup([workspace("ws1"), workspace("ws2", true, "org2")]);
      expect((await several.visit(path)).trail).toEqual(["/"]);
    },
  );

  it.each([
    ["/org1/ws1/patients?tab=2", "/org1/workspaces/ws1/patients?tab=2"],
    ["/org1/ws1", "/org1/workspaces/ws1"],
    ["/org1/ws1/models", "/org1/models"],
    ["/org1/workspaces/ws1/models?tab=2", "/org1/models?tab=2"],
  ])("moves %s, of an earlier shape, to %s", async (path, moved) => {
    const { visit } = await setup();

    const { trail } = await visit(path);

    expect(trail[0]).toBe(moved);
  });

  it.each(["/org1", "/org1/workspaces", "/org1/workspaces/?unavailable=refused", "/org1/models"])(
    "forwards the organization path %s without a workspace token",
    async (path) => {
      const { idp, visit, forwardedToken } = await setup();

      const { trail, forwarded } = await visit(path);

      expect(trail).toEqual([]);
      expect(idp.authorizations).toEqual([]);
      expect(await forwardedToken(forwarded)).toBeNull();
    },
  );

  it.each(["/org9", "/org9/workspaces", "/org9/models"])(
    "sends %s, an organization none of the user's workspaces is in, to the selection page",
    async (path) => {
      const { visit } = await setup();

      expect((await visit(path)).trail).toEqual(["/?unavailable=org_not_found"]);
    },
  );

  it("opens the workspace `?workspace=` names in its scope", async () => {
    const { visit, forwardedToken } = await setup();

    const { trail, forwarded } = await visit("/?workspace=ws2");

    expect(trail).toEqual(["/org1/workspaces/ws2", ...AUTHORIZED, "/org1/workspaces/ws2"]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws2" });
  });

  it("sends a path naming another organization to the workspace's", async () => {
    const { visit } = await setup();

    const { trail } = await visit("/other/workspaces/ws1/patients?tab=2");

    expect(trail).toEqual([
      "/org1/workspaces/ws1/patients?tab=2",
      ...AUTHORIZED,
      "/org1/workspaces/ws1/patients?tab=2",
    ]);
  });

  it.each([
    ["not_found", "/org1/workspaces/ws9"],
    ["not_found", "/?workspace=ws9"],
    ["not_found", "/?workspace=ws5"],
    ["inactive", "/org1/workspaces/ws3"],
    ["not_issuable", "/org1/workspaces/ws4"],
  ])(
    "sends a workspace that cannot be opened to the selection page, with %s",
    async (cause, path) => {
      const { idp, visit, forwardedToken } = await setup([
        workspace("ws1"),
        { ...workspace("ws3"), status: "disabled" },
        workspace("ws4", false),
        workspace("ws5", true, "patients"),
      ]);

      const { trail, forwarded } = await visit(path);

      expect(trail).toEqual([`/?unavailable=${cause}`]);
      expect(idp.authorizations).toEqual([]);
      expect(await forwardedToken(forwarded)).toBeNull();
    },
  );

  it.each(["/acme+co/workspaces/ws1/patients?tab=2", "/acme%2bco/workspaces/ws1/patients?tab=2"])(
    "redirects the page %s to its canonical encoding",
    async (path) => {
      const { visit } = await setup([workspace("ws1", true, "acme+co")]);
      await visit("/acme%2Bco/workspaces/ws1");

      const { trail } = await visit(path);

      expect(trail).toEqual(["/acme%2Bco/workspaces/ws1/patients?tab=2"]);
    },
  );

  it("writes a call's token on the path it was sent to, however encoded", async () => {
    const { jar, visit, forwardedToken } = await setup([workspace("ws1", true, "acme+co")]);
    await visit("/acme%2Bco/workspaces/ws1");

    const { trail, forwarded } = await visit("/acme+co/workspaces/ws1/patients", {
      method: "POST",
      headers: { "next-action": "abc" },
    });

    expect(trail).toEqual([]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect(jar.paths(TOKEN_COOKIE).sort()).toEqual([
      "/acme%2Bco/workspaces/ws1",
      "/acme+co/workspaces/ws1",
    ]);
  });

  it.each([
    ["%2Fpatients%2F1%3Ftab%3D2", "/org1/workspaces/ws1/patients/1?tab=2"],
    ["%2Fother", "/org1/workspaces/ws1"],
    ["https%3A%2F%2Fexample.test", "/org1/workspaces/ws1"],
  ])("opens `?workspace=` on `/` at its safe `next` %s, alone", async (next, opened) => {
    const { visit } = await setup();
    await visit("/org1/workspaces/ws1");

    const { trail } = await visit(`/?workspace=ws1&next=${next}&unavailable=refused`);

    expect(trail).toEqual([opened]);
  });

  it("uses the path's token, not the one at `/`, when the request carries both", async () => {
    const { idp, jar, visit, forwardedToken } = await setup();
    await visit("/org1/workspaces/ws1");
    await visit("/org1/workspaces/ws2");
    const ws2 = jar
      .header("/org1/workspaces/ws2")
      .split("; ")
      .find((cookie) => cookie.startsWith(`${TOKEN_COOKIE}=`));
    jar.apply([`${ws2}; Path=/; Max-Age=600`]);
    const refreshes = idp.refreshes.length;

    const { trail, forwarded } = await visit("/org1/workspaces/ws1/patients");

    expect(trail).toEqual([]);
    expect(await forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
    expect(idp.refreshes).toHaveLength(refreshes);
    expect(jar.paths(TOKEN_COOKIE).sort()).toEqual([
      "/org1/workspaces/ws1",
      "/org1/workspaces/ws2",
    ]);
  });

  it("never redirects a call under a scope's api", async () => {
    const { idp, visit } = await setup();

    const { trail, response } = await visit("/other/workspaces/ws1/api/patients/p1/chat");

    expect(trail).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(idp.authorizations).toEqual([]);
  });

  it("expires the selected workspace cookie older versions wrote", async () => {
    const { jar, visit } = await setup();
    jar.apply(["studio.workspace=ws1; Path=/"]);

    await visit("/");

    expect(jar.get("studio.workspace")).toBeUndefined();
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

  it("calls the path's workspace's engine with its token", async () => {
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

  it("throws when the token is for another workspace than the path's", async () => {
    const browser = await setup();
    const forwarded = (await browser.visit("/?workspace=ws2")).forwarded;
    forwarded.set(LINKED_WORKSPACE_HEADER, "ws1");

    await expect(
      new SessionContextEngineConnector(browser.auth, {}, async () => forwarded).connect(),
    ).rejects.toMatchObject({ type: "UNAUTHENTICATED" });
  });

  it("throws without a workspace token", async () => {
    const { auth } = await setup();
    const headers = new Headers();

    await expect(
      new SessionContextEngineConnector(auth, {}, async () => headers).connect(),
    ).rejects.toMatchObject({ type: "UNAUTHENTICATED" });
  });
});

describe("workspace cookie size", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** Each of these tests runs 20 or more browser visits. */
  const LONG_TEST_MS = 60_000;

  /**
   * The number of cookies a page request carries and their `Cookie` header's bytes, the pending
   * authorizations the jar holds, and whether a page request carries one.
   */
  function measure(jar: CookieJar) {
    const page = jar.header("/org1/workspaces/ws1");
    return {
      count: page === "" ? 0 : page.split("; ").length,
      bytes: Buffer.byteLength(page),
      pending: jar.entries().filter(([name]) => name.startsWith(AUTHORIZE_COOKIE)).length,
      pageCarriesPending: page.includes(AUTHORIZE_COOKIE),
    };
  }

  /** Sends one request through the proxy and keeps its cookies, without following a redirect. */
  async function hop(
    browser: Awaited<ReturnType<typeof setup>>,
    path: string,
    headers: Record<string, string> = {},
  ) {
    const response = await handleProxyRequest(
      browser.auth,
      browser.directory,
      new NextRequest(new URL(path, STUDIO), {
        headers: { ...headers, cookie: browser.jar.header(new URL(path, STUDIO).pathname) },
      }),
      browser.telemetry,
    );
    browser.jar.apply(response.headers.getSetCookie());
    return response;
  }

  it(
    "keeps the cookies bounded over 20 switches and 20 refreshes",
    async () => {
      const browser = await setup(undefined, { workspaceExpiresIn: 200, loginExpiresIn: 30 });
      await browser.visit("/org1/workspaces/ws1");
      vi.useFakeTimers({ toFake: ["Date"] });

      const steps = [];
      for (let n = 0; n < 20; n += 1) {
        await browser.visit(`/org1/workspaces/${n % 2 === 0 ? "ws2" : "ws1"}`, {
          headers: { rsc: "1" },
        });
        steps.push(measure(browser.jar));
      }
      for (let n = 0; n < 20; n += 1) {
        // Both tokens are due for a refresh on every visit.
        vi.setSystemTime(Date.now() + 60_000);
        await browser.visit("/org1/workspaces/ws1");
        steps.push(measure(browser.jar));
      }

      for (const step of steps) {
        expect(step.count).toBeLessThanOrEqual(6);
        expect(step.bytes).toBeLessThan(3900);
      }
    },
    LONG_TEST_MS,
  );

  it(
    "keeps one pending authorization, never sent to a page, over 20 redirects the browser does not follow",
    async () => {
      const browser = await setup();

      const steps = [];
      for (let n = 0; n < 20; n += 1) {
        await hop(browser, "/org1/workspaces/ws1");
        steps.push(measure(browser.jar));
      }
      const { trail, forwarded } = await browser.visit("/org1/workspaces/ws1");

      for (const step of steps) {
        expect(step.pending).toBe(1);
        expect(step.pageCarriesPending).toBe(false);
        expect(step.bytes).toBeLessThan(2900);
      }
      expect(Buffer.byteLength(browser.jar.header(CALLBACK_PATH))).toBeLessThan(3900);
      expect(trail).toEqual([...AUTHORIZED, "/org1/workspaces/ws1"]);
      expect(await browser.forwardedToken(forwarded)).toMatchObject({ workspaceId: "ws1" });
      expect(measure(browser.jar).pending).toBe(0);
    },
    LONG_TEST_MS,
  );

  it(
    "keeps the cookies flat when each of 20 switches needs a new grant",
    async () => {
      const browser = await setup();
      await browser.visit("/org1/workspaces/ws1");

      const steps = [];
      for (let n = 0; n < 20; n += 1) {
        const id = n % 2 === 0 ? "ws2" : "ws1";
        browser.idp.revokeWorkspaceGrants();
        // The router's fetch stores the redirect's cookies, fails to follow it, then navigates.
        await hop(browser, `/org1/workspaces/${id}`, { rsc: "1" });
        const { forwarded } = await browser.visit(`/org1/workspaces/${id}`);
        expect(await browser.forwardedToken(forwarded)).toMatchObject({ workspaceId: id });
        steps.push(measure(browser.jar));
      }

      for (const step of steps) {
        expect(step.pending).toBe(0);
        expect(step.count).toBeLessThanOrEqual(6);
        expect(step.bytes).toBeLessThan(3900);
      }
    },
    LONG_TEST_MS,
  );

  it(
    "keeps one pending authorization with 100 workspaces",
    async () => {
      const workspaces = Array.from({ length: 100 }, (_, n) =>
        workspace(`0f8fad5b-d9cb-469f-a165-${String(n).padStart(12, "0")}`),
      );
      const browser = await setup(workspaces);

      const steps = [];
      for (let n = 0; n < 20; n += 1) {
        await hop(browser, `/org1/workspaces/${workspaces[0].id}`);
        steps.push(measure(browser.jar));
      }

      for (const step of steps) {
        expect(step.pending).toBe(1);
        expect(step.pageCarriesPending).toBe(false);
        expect(step.bytes).toBeLessThan(2900);
      }
      expect(Buffer.byteLength(browser.jar.header(CALLBACK_PATH))).toBeLessThan(5000);
    },
    LONG_TEST_MS,
  );

  it("answers concurrent requests sharing a login refresh with their own cookies only", async () => {
    const browser = await setup(undefined, { loginExpiresIn: 30 });
    await browser.visit("/org1/workspaces/ws1");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 26_000);
    const cookie = browser.jar.header();
    const request = (path: string) =>
      handleProxyRequest(
        browser.auth,
        browser.directory,
        new NextRequest(new URL(path, STUDIO), { headers: { cookie } }),
        browser.telemetry,
      );

    const responses = await Promise.all([request("/?workspace=ws2"), request("/a?workspace=ws2")]);

    for (const response of responses) {
      const names = response.headers.getSetCookie().map((c) => c.slice(0, c.indexOf("=")));
      expect(names).toEqual([...new Set(names)]);
    }
  });
});

describe("identity check", () => {
  const SIGN_IN = "/auth/sign-in?returnTo=%2F";
  const SESSION_COOKIES = ["session_token", "session_data", "account_data"].map(
    (name) => `__Secure-studio.${name}`,
  );
  const IDENTITY_COOKIE = "__Secure-studio.identity_checked";

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    logged.warn.mockClear();
  });

  /** Moves the clock `minutes` on. */
  function later(minutes: number) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + minutes * 60_000);
  }

  it("skips the check while the last one is recent", async () => {
    const { idp, visit, jar } = await setup();
    expect(jar.get(IDENTITY_COOKIE)).toBeDefined();

    const first = await visit("/");
    later(4);
    const second = await visit("/");

    expect(first.trail).toEqual([]);
    expect(second.trail).toEqual([]);
    expect(idp.authorizations).toEqual([]);
  });

  it("confirms the same user after 5 minutes, and returns to the page", async () => {
    const { idp, visit, forwardedToken, jar } = await setup();
    await visit("/org1/workspaces/ws1");
    later(6);

    const checked = await visit("/org1/workspaces/ws1?tab=2");
    const again = await visit("/org1/workspaces/ws1?tab=2");

    expect(checked.trail).toEqual(["identity", "callback", "/org1/workspaces/ws1?tab=2"]);
    expect(checked.response.headers.get("x-middleware-next")).toBe("1");
    expect(await forwardedToken(checked.forwarded)).toMatchObject({ workspaceId: "ws1" });
    const [authorization] = idp.authorizations.slice(-1);
    expect(Object.fromEntries(authorization)).toMatchObject({
      response_type: "code",
      client_id: "studio-client",
      redirect_uri: CALLBACK,
      scope: "openid",
      code_challenge_method: "S256",
      prompt: "none",
    });
    expect(authorization.has("resource")).toBe(false);
    expect(authorization.get("state")).toMatch(/^id\./);
    expect(idp.identityExchanges).toHaveLength(1);
    expect(idp.identityExchanges[0].has("resource")).toBe(false);
    expect(again.trail).toEqual([]);
    expect(jar.entries().filter(([name]) => name.includes("identity_authorize"))).toEqual([]);
  });

  it("checks before a user the console no longer has can mint a workspace token", async () => {
    const { idp, visit } = await setup();
    idp.switchUser("user-456", "bob@example.com", [workspace("ws9")]);
    later(6);

    const { trail } = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual([
      "identity",
      "callback",
      "/auth/sign-in?returnTo=%2Forg1%2Fworkspaces%2Fws1",
    ]);
    expect(idp.exchanges).toEqual([]);
    expect(idp.refreshes).toEqual([]);
  });

  it("signs in the console's other user, and drops the first user's grant", async () => {
    const { idp, visit, jar, signInAgain } = await setup();
    await visit("/org1/workspaces/ws1");
    expect(jar.get(GRANT_COOKIE)).toBeDefined();
    idp.switchUser("user-456", "bob@example.com", [workspace("ws9")]);
    later(6);

    const { trail } = await visit("/");
    await signInAgain("/");
    const next = await visit("/");

    expect(trail).toEqual(["identity", "callback", SIGN_IN]);
    expect(jar.get(GRANT_COOKIE)).toBeUndefined();
    expect(next.trail).toEqual([]);
  });

  it("signs the studio out when the console session ended", async () => {
    const { idp, visit, jar } = await setup();
    await visit("/org1/workspaces/ws1");
    idp.endConsoleSession();
    later(6);

    const { trail } = await visit("/");
    const next = await visit("/org1/workspaces/ws1");

    expect(trail).toEqual(["identity", "callback", SIGN_IN]);
    for (const name of [...SESSION_COOKIES, GRANT_COOKIE, REFUSED_COOKIE, IDENTITY_COOKIE]) {
      expect(jar.get(name)).toBeUndefined();
    }
    expect(jar.paths(TOKEN_COOKIE)).toEqual(["/org1/workspaces/ws1"]);
    expect(next.trail).toEqual(["/auth/sign-in?returnTo=%2Forg1%2Fworkspaces%2Fws1"]);
  });

  it.each([
    ["a network error", () => new Error("network down")],
    ["a server error", () => new Response("down", { status: 500 })],
  ])("does not lock the user out when the identity provider fails with %s", async (_, failure) => {
    const { idp, visit } = await setup();
    later(6);
    idp.failExchangeWith(failure());

    const failed = await visit("/");
    const soon = await visit("/");
    later(1.1);
    const retried = await visit("/");

    expect(failed.trail).toEqual(["identity", "callback", "/"]);
    expect(failed.response.headers.get("x-middleware-next")).toBe("1");
    expect(logged.warn).toHaveBeenCalledWith("identity check unavailable", expect.anything());
    expect(soon.trail).toEqual([]);
    expect(retried.trail).toEqual(["identity", "callback", "/"]);
  });

  it.each([
    ["a prefetch", "/", { headers: { "next-router-prefetch": "1" } }],
    ["a server action", "/", { method: "POST", headers: { "next-action": "abc" } }],
    ["an API call", "/org1/workspaces/ws1/api/models", {}],
  ])("never redirects %s to check the user", async (_, path, init) => {
    const { idp, visit } = await setup();
    later(6);

    const { trail } = await visit(path, init);

    expect(trail).toEqual([]);
    expect(idp.authorizations).toEqual([]);
  });

  it("sends a replayed identity callback to the root", async () => {
    const { idp, visit, jar, auth, telemetry } = await setup();
    later(6);
    await visit("/");
    const state = idp.authorizations.at(-1)!.get("state")!;

    const response = await handleAuthRequest(
      auth,
      new Request(`${CALLBACK}?code=c&state=${state}`, {
        headers: { cookie: jar.header(CALLBACK_PATH) },
      }),
      telemetry,
    );

    expect(response.headers.get("Location")).toBe("/");
    expect(idp.identityExchanges).toHaveLength(1);
  });

  it("does not loop: a check ends with a confirmed user or a sign-in", async () => {
    const { idp, visit, signInAgain } = await setup();
    idp.switchUser("user-456", "bob@example.com", [workspace("ws9")]);
    later(6);

    const switched = await visit("/");
    await signInAgain("/");
    later(6);
    const confirmed = await visit("/");

    expect(switched.trail).toEqual(["identity", "callback", SIGN_IN]);
    expect(confirmed.trail).toEqual(["identity", "callback", "/"]);
    expect(idp.identityExchanges).toHaveLength(2);
  });

  type Setup = Awaited<ReturnType<typeof setup>>;

  /** Loads `path` once; returns the identity provider URL it redirects to. */
  async function startCheck({ auth, directory, jar, telemetry }: Setup, path = "/") {
    const response = await handleProxyRequest(
      auth,
      directory,
      new NextRequest(new URL(path, STUDIO), { headers: { cookie: jar.header(path) } }),
      telemetry,
    );
    jar.apply(response.headers.getSetCookie());
    return new URL(response.headers.get("Location")!);
  }

  /** Opens `callback` in the browser; returns where it redirects. */
  async function complete({ auth, jar, telemetry }: Setup, callback: string) {
    const response = await handleAuthRequest(
      auth,
      new Request(callback, { headers: { cookie: jar.header(CALLBACK_PATH) } }),
      telemetry,
    );
    jar.apply(response.headers.getSetCookie());
    return response.headers.get("Location");
  }

  /** The identity checks counted since the last collection, by result. */
  async function identityChecks({ counted }: Setup) {
    return Object.fromEntries(
      (await counted())
        .filter((point) => point.name === "clinia.studio.auth.identity.checks")
        .map((point) => [point.attributes["studio.identity_check"], point.value]),
    );
  }

  it.each([
    ["an API call", "/org1/workspaces/ws1/api/models", {}],
    [
      "a server action",
      "/org1/workspaces/ws1",
      { method: "POST", headers: { "next-action": "a" } },
    ],
    ["a prefetch", "/org1/workspaces/ws1", { headers: { "next-router-prefetch": "1" } }],
    ["a chat turn", "/org1/workspaces/ws1/api/patients/p1/chat", { method: "POST" }],
    [
      "a server action outside a workspace",
      "/",
      { method: "POST", headers: { "next-action": "a" } },
    ],
  ])(
    "refuses %s an hour after the last confirmation, until a page load confirms the user",
    async (_, path, init) => {
      const { idp, visit } = await setup();
      later(59);
      const within = await visit(path, init);
      later(2);
      const refused = await visit(path, init);
      const page = await visit("/");
      const after = await visit(path, init);

      expect(within.response.status).not.toBe(401);
      expect(refused.response.status).toBe(401);
      expect(refused.response.headers.get("x-studio-session-unconfirmed")).toBe("1");
      expect(refused.response.headers.get("content-type")).toBe("text/plain");
      expect(page.trail).toEqual(["identity", "callback", "/"]);
      expect(after.response.status).not.toBe(401);
      expect(idp.identityExchanges).toHaveLength(1);
    },
  );

  it("signs out from the browser however long ago the user was confirmed", async () => {
    const { auth, jar, telemetry, visit } = await setup();
    later(60);

    const response = await handleAuthRequest(
      auth,
      new Request(`${STUDIO}/auth/sign-out`, {
        method: "POST",
        headers: { cookie: jar.header("/"), origin: STUDIO },
      }),
      telemetry,
    );
    jar.apply(response.headers.getSetCookie());

    expect(response.status).toBe(200);
    for (const name of [...SESSION_COOKIES, IDENTITY_COOKIE]) {
      expect(jar.get(name)).toBeUndefined();
    }
    expect((await visit("/")).trail).toEqual([SIGN_IN]);
  });

  it.each([
    ["an RSC navigation", "/org1/workspaces/ws1?_rsc=1", { headers: { rsc: "1" } }],
    ["a HEAD request", "/org1/workspaces/ws1", { method: "HEAD" }],
  ])("checks %s like a page load once the user is stale", async (_, path, init) => {
    const { visit } = await setup();
    later(61);

    const { response, trail } = await visit(path, init);

    expect(response.status).not.toBe(401);
    expect(trail.slice(0, 2)).toEqual(["identity", "callback"]);
  });

  it("refuses calls once the confirmation cookie is gone", async () => {
    const { visit, jar, idp } = await setup();
    jar.apply([`${IDENTITY_COOKIE}=; Path=/; Max-Age=0`]);

    const { response } = await visit("/org1/workspaces/ws1/api/models");

    expect(response.status).toBe(401);
    expect(idp.exchanges).toEqual([]);
  });

  it("records what each check found", async () => {
    const ctx = await setup();
    later(6);
    await ctx.visit("/");
    ctx.idp.switchUser("user-456", "bob@example.com", [workspace("ws9")]);
    later(6);
    await ctx.visit("/");

    expect(await identityChecks(ctx)).toEqual({ confirmed: 1, user_changed: 1 });
  });

  it("ends the first user's session as soon as the console has another user", async () => {
    const { idp, visit, jar } = await setup();
    await visit("/org1/workspaces/ws1");
    idp.switchUser("user-456", "bob@example.com", [workspace("ws9")]);
    later(6);

    const { trail } = await visit("/");

    expect(trail).toEqual(["identity", "callback", SIGN_IN]);
    for (const name of [...SESSION_COOKIES, GRANT_COOKIE, IDENTITY_COOKIE]) {
      expect(jar.get(name)).toBeUndefined();
    }
  });

  it("lets a forged failure on for at most 15 minutes after the last confirmation", async () => {
    const ctx = await setup();
    const forge = async () => {
      const state = (await startCheck(ctx)).searchParams.get("state")!;
      return complete(ctx, `${CALLBACK}?state=${state}&error=server_error`);
    };

    later(6);
    const first = await forge();
    later(5);
    const second = await forge();
    later(5);
    const third = await forge();

    expect([first, second]).toEqual(["/", "/"]);
    expect(third).toBe(SIGN_IN);
    for (const name of [...SESSION_COOKIES, IDENTITY_COOKIE]) {
      expect(ctx.jar.get(name)).toBeUndefined();
    }
    expect(ctx.idp.identityExchanges).toEqual([]);
    expect(await identityChecks(ctx)).toEqual({ unavailable: 2, unconfirmed: 1 });
  });

  it("confirms again after the failures, and restarts the 15 minutes", async () => {
    const { idp, visit } = await setup();
    later(6);
    idp.failExchangeWith(new Error("network down"));
    await visit("/");
    later(5);
    const confirmed = await visit("/");
    later(6);
    idp.failExchangeWith(new Error("network down"));
    const failed = await visit("/");

    expect(confirmed.trail).toEqual(["identity", "callback", "/"]);
    expect(failed.trail).toEqual(["identity", "callback", "/"]);
  });

  it.each([
    ["refuses the code", () => Response.json({ error: "invalid_grant" }, { status: 400 })],
    ["sends no ID token", () => Response.json({ access_token: "a", token_type: "Bearer" })],
    [
      "signs the ID token with an unexpected algorithm",
      () => tokenResponse(identityToken("user-123", { alg: "HS256" })),
    ],
    [
      "sends an ID token with a nonce",
      () => tokenResponse(identityToken("user-123", {}, { nonce: "n" })),
    ],
    [
      "sends an ID token for another client",
      () => tokenResponse(identityToken("user-123", {}, { aud: "other-client" })),
    ],
  ])("ends the session when the identity provider %s", async (_, failure) => {
    const { idp, visit, jar } = await setup();
    later(6);
    idp.failExchangeWith(failure());

    const { trail } = await visit("/");

    expect(trail).toEqual(["identity", "callback", SIGN_IN]);
    for (const name of [...SESSION_COOKIES, IDENTITY_COOKIE]) {
      expect(jar.get(name)).toBeUndefined();
    }
    expect(logged.warn).toHaveBeenCalledWith(
      "identity check failed; signing the user out",
      expect.anything(),
    );
  });

  it.each(["consent_required", "interaction_required"])(
    "signs the studio out when the identity provider answers %s",
    async (error) => {
      const { idp, visit, jar } = await setup();
      later(6);
      idp.failAuthorizeWith(error);

      const { trail } = await visit("/");

      expect(trail).toEqual(["identity", "callback", SIGN_IN]);
      for (const name of [...SESSION_COOKIES, IDENTITY_COOKIE]) {
        expect(jar.get(name)).toBeUndefined();
      }
    },
  );

  it("returns each of concurrent checks to its own page", async () => {
    const ctx = await setup();
    later(6);

    const first = await startCheck(ctx, "/org1/workspaces/ws1");
    const second = await startCheck(ctx, "/?tab=2");
    const landed = [];
    for (const check of [second, first]) {
      landed.push(await complete(ctx, ctx.idp.authorize(check).headers.get("Location")!));
    }

    expect(landed).toEqual(["/?tab=2", "/org1/workspaces/ws1"]);
    expect(ctx.jar.entries().filter(([name]) => name.includes("identity_authorize"))).toEqual([]);
  });

  it("sends the callback to sign-in without the account cookie", async () => {
    const ctx = await setup();
    later(6);
    const check = await startCheck(ctx);
    ctx.jar.apply(["__Secure-studio.account_data=; Path=/; Max-Age=0"]);

    const location = await complete(ctx, ctx.idp.authorize(check).headers.get("Location")!);

    expect(location).toBe(SIGN_IN);
    expect(ctx.idp.identityExchanges).toEqual([]);
    for (const name of [...SESSION_COOKIES, IDENTITY_COOKIE]) {
      expect(ctx.jar.get(name)).toBeUndefined();
    }
  });

  it("ends the session on a failure once the confirmation cookie is gone", async () => {
    const ctx = await setup();
    ctx.jar.apply([`${IDENTITY_COOKIE}=; Path=/; Max-Age=0`]);
    const state = (await startCheck(ctx)).searchParams.get("state")!;

    const location = await complete(ctx, `${CALLBACK}?state=${state}&error=server_error`);

    expect(location).toBe(SIGN_IN);
    expect(ctx.jar.get(SESSION_COOKIES[0])).toBeUndefined();
  });

  it.each([
    ["temporarily_unavailable", "error=temporarily_unavailable", () => undefined],
    ["a 503 without a JSON body", "", () => new Response("down", { status: 503 })],
  ])("lets the user on when the identity provider answers %s", async (_, query, failure) => {
    const ctx = await setup();
    later(6);
    const check = await startCheck(ctx);
    const answered = failure();
    if (answered) ctx.idp.failExchangeWith(answered);
    const callback = query
      ? `${CALLBACK}?state=${check.searchParams.get("state")}&${query}`
      : ctx.idp.authorize(check).headers.get("Location")!;

    expect(await complete(ctx, callback)).toBe("/");
    expect(ctx.jar.get(SESSION_COOKIES[0])).toBeDefined();
  });

  it("ends the session when the identity provider answers a 404 without a JSON body", async () => {
    const { idp, visit, jar } = await setup();
    later(6);
    idp.failExchangeWith(new Response("not found", { status: 404 }));

    const { trail } = await visit("/");

    expect(trail).toEqual(["identity", "callback", SIGN_IN]);
    expect(jar.get(SESSION_COOKIES[0])).toBeUndefined();
  });

  it("expires other checks' pending cookies when it ends the session", async () => {
    const ctx = await setup();
    later(6);
    await startCheck(ctx, "/?tab=1");
    const check = await startCheck(ctx, "/?tab=2");
    ctx.idp.endConsoleSession();

    await complete(ctx, ctx.idp.authorize(check).headers.get("Location")!);

    expect(ctx.jar.entries().filter(([name]) => name.includes("identity_authorize"))).toEqual([]);
  });

  it("returns to the root when the page is too long to return to", async () => {
    const { visit } = await setup();
    later(6);

    const { trail } = await visit(`/?q=${"x".repeat(4000)}`);

    expect(trail).toEqual(["identity", "callback", "/"]);
  });

  it.each([
    ["cannot start", () => Promise.reject(new Error("down"))],
    ["has no room for its cookie", async () => ({ response: { ok: false, reason: "too large" } })],
  ])("lets the page load when the check %s", async (_, start) => {
    const ctx = await setup();
    later(6);
    vi.spyOn(ctx.auth.api, "authorizeIdentity").mockImplementationOnce(
      start as unknown as typeof ctx.auth.api.authorizeIdentity,
    );

    const { trail, response } = await ctx.visit("/");

    expect(trail).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(ctx.warnings.map((w) => w.message)).toContain("identity check unavailable");
    expect(await identityChecks(ctx)).toEqual({ unavailable: 1 });
  });
});

function tokenResponse(idToken: string): Response {
  return Response.json({ access_token: "a", token_type: "Bearer", id_token: idToken });
}
