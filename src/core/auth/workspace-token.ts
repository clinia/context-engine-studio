import "server-only";

import { createHash } from "node:crypto";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth/types";
import {
  deleteSessionCookie,
  expireCookie,
  getAccountCookie,
  parseCookies,
} from "better-auth/cookies";
import { LRUCache } from "lru-cache";
import { symmetricDecodeJWT, symmetricEncodeJWT } from "better-auth/crypto";
import * as oauth from "oauth4webapi";
import * as z from "zod";
import type { OAuthConfig } from "@/core/config";
import { errorMessage } from "@/lib/result";
import { TelemetryAttributes } from "@/core/observability/attributes";
import type { IdentityCheckResult } from "@/core/observability/metrics";
import type { LoggerAdapter } from "@clinia/observability/server";
import { selectionHref } from "@/lib/routes";
import { SIGN_IN_PATH, WORKSPACE_SCOPES, WORKSPACE_TOKEN_COOKIE } from "./constants";
import { IdentityProvider, oauthErrorStatus } from "./identity-provider";
import { safeReturnTo } from "./sign-in";

/** An access token for one workspace, kept in an encrypted cookie. */
export type WorkspaceToken = {
  /** The identity provider's `sub` of the user it was minted for. */
  subject: string;
  workspaceId: string;
  organizationId: string;
  /** The workspace's resource identifier, also the engine's base URL. */
  resource: string;
  accessToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
};

/**
 * Why a workspace token could not be had.
 * - `authorization_required`: no workspace grant covers the workspace; a page gets one by
 *   redirecting the browser to the identity provider.
 */
export type WorkspaceTokenError =
  "unauthenticated" | "workspace_forbidden" | "token_unavailable" | "authorization_required";

/**
 * What the identity provider answered to a refused mint, for telemetry. Carries no token.
 * - `oauthError` and `description` are the OAuth error response's `error` and `error_description`.
 * - `status` is absent when no answer came.
 */
export type MintRefusal = {
  oauthError?: string;
  description?: string;
  status?: number;
  message: string;
};

export type MintOutcome =
  { ok: true } | { ok: false; error: WorkspaceTokenError; refusal: MintRefusal };

/**
 * The answer to `refreshWorkspaceToken`.
 * - `ungranted`: no workspace grant covers the resource, and the identity provider was not asked.
 * - A grant the identity provider rejects is dropped, and fails with `authorization_required`.
 */
type RefreshResult = MintOutcome | { ok: false; error: "authorization_required"; ungranted: true };

/**
 * The answer to `completeWorkspaceAuthorization`.
 * - `handled: false`: the callback is not a workspace authorization's; better-auth handles it.
 * - Otherwise the browser goes to `location`; `result` says what the authorization gave, and is
 *   absent when no authorization was pending for the callback's state.
 */
type WorkspaceCallback =
  { handled: false } | { handled: true; location: string; result?: MintOutcome };

/**
 * The answer to `authorizeWorkspaces`: the identity provider's authorize URL, or `ok: false`
 * when the browser must not be redirected now.
 */
type AuthorizationStart = { ok: true; url: string } | { ok: false; reason: string };

/**
 * The answer to `completeIdentityCheck`.
 * - `handled: false`: the callback is not an identity check's; better-auth handles it.
 * - Otherwise the browser goes to `location`; `outcome` says what the check found.
 */
type IdentityCallback =
  { handled: false } | { handled: true; location: string; outcome?: IdentityCheckResult };

/**
 * A token expiring sooner than this is refreshed before use; longer than the longest route
 * handler (the chat stream's 120s), which uses the token it was forwarded until it ends.
 */
export const REFRESH_MARGIN_MS = 150_000;

/** Whether `token` stays valid for {@link REFRESH_MARGIN_MS} after `now`. */
export function isFresh(token: WorkspaceToken, now = Date.now()): boolean {
  return token.expiresAt - now > REFRESH_MARGIN_MS;
}

/**
 * The workspace cookies. `name` follows the auth cookie prefix; `salt` separates the cookie's
 * encryption key from other cookies' keys, and is not a secret; `maxAge` is in seconds.
 */
const COOKIES = {
  /**
   * Holds the workspace token; lives as long as the token. One per workspace, on its scope's path,
   * so the browser sends each request the token of its path's workspace.
   */
  token: { name: WORKSPACE_TOKEN_COOKIE, salt: "studio-workspace-token" },
  grant: { name: "workspace_grant", salt: "studio-workspace-grant", maxAge: 60 * 60 * 24 * 7 },
  /**
   * The pending authorization's state and PKCE verifier. Its path is the callback's, so no other
   * request carries it.
   */
  authorize: { name: "workspace_authorize", salt: "studio-workspace-authorize", maxAge: 600 },
  /** Resources just refused, so pages skip them. */
  refused: { name: "workspace_refused", salt: "studio-workspace-refused", maxAge: 60 },
  /** Until when the user counts as confirmed at the identity provider. */
  identity: { name: "identity_checked", salt: "studio-identity-checked", maxAge: 60 * 60 * 24 * 7 },
  /**
   * A pending identity check's state and PKCE verifier, on the callback's path. One per state,
   * named `<name>_<suffix>`, so concurrent checks keep theirs.
   */
  identityAuthorize: {
    name: "identity_authorize",
    salt: "studio-identity-authorize",
    // Long enough for a `prompt=none` round trip; an abandoned check's cookie goes soon.
    maxAge: 120,
  },
} as const;

type Cookie = { name: string; salt: string; path?: string };

/** Browsers drop a larger cookie, name and attributes included, without telling the server. */
const MAX_COOKIE_BYTES = 4096;
const HASH_ALGORITHM = "sha256";
/** Used when the identity provider sends neither `expires_in` nor a JWT `exp`. */
const DEFAULT_LIFETIME_S = 300;
/** Errors of a `prompt=none` authorization that a full sign-in resolves. */
const SIGN_IN_ERRORS = new Set(["login_required", "consent_required", "interaction_required"]);
/** Starts every workspace authorization's state; better-auth's states never contain a `.`. */
const STATE_PREFIX = "ws.";
/** Starts every identity check's state, like {@link STATE_PREFIX}. */
const IDENTITY_STATE_PREFIX = "id.";
/** How long a confirmed user stays confirmed; the exposure after the console session ends. */
const IDENTITY_CHECK_INTERVAL_MS = 5 * 60_000;
/** How long a user stays confirmed when the check could not run. */
const IDENTITY_RETRY_MS = 60_000;
/** How long checks that could not run let a user on after the last confirmation. */
const MAX_UNCONFIRMED_MS = 15 * 60_000;
/** How long after the last confirmation calls that are not page loads are let through. */
const MAX_UNCHECKED_CALLS_MS = 60 * 60_000;
/** Errors of an identity check that retrying may resolve; anything else ends the session. */
const TRANSIENT_ERRORS = new Set(["server_error", "temporarily_unavailable"]);
/** Keeps the authorize URL within the request line limit of common proxies. */
const MAX_AUTHORIZE_URL_BYTES = 6000;
const MAX_AUTHORIZED_RESOURCES = 100;

type Grant = { accessToken: string; refreshToken: string | undefined; expiresAt: number };

/** `resources` holds {@link resourceKey}s. */
type WorkspaceGrant = { subject: string; refreshToken: string; resources: string[] };

/** `resources` holds {@link resourceKey}s; `subject` is the user they were refused to. */
type Refusals = { subject: string; resources: string[] };

const TargetSchema = z.object({
  workspaceId: z.string(),
  organizationId: z.string(),
  resource: z.string(),
});

/** A token cookie's path: its workspace's scope, `/<org>/<workspace>`. */
const PathSchema = z.string().startsWith("/");

export type WorkspaceTarget = z.infer<typeof TargetSchema>;

/** `resources` holds {@link resourceKey}s. */
type PendingAuthorization = {
  state: string;
  codeVerifier: string;
  resources: string[];
  target: WorkspaceTarget;
  returnTo: string;
  /** The token cookie's path; may be absent, then no token cookie is written. */
  path?: string;
};

/**
 * Epoch milliseconds: `until` is when the user is checked again, `confirmedAt` when the identity
 * provider last confirmed them or they signed in.
 */
type IdentityCheck = { subject: string; until: number; confirmedAt: number };

type PendingIdentityCheck = { state: string; codeVerifier: string; returnTo: string };

/** How long a refresh's grant answers requests that still carry the refresh token it replaced. */
const REFRESHED_REUSE_MS = 30_000;

/** Identifies a resource in the workspace cookies, which would not fit its URL. */
export function resourceKey(resource: string): string {
  return createHash(HASH_ALGORITHM).update(resource).digest().subarray(0, 8).toString("base64url");
}

/**
 * Server-only endpoints for per-workspace access tokens, from one `prompt=none` grant covering
 * every authorized workspace; the login grant is never used for a workspace.
 * - Each token cookie is on its workspace's path; writing one expires a token cookie at `/`.
 * - A failed authorization callback lands on the selection page with its cause.
 * - Also confirms that the signed-in user is still the identity provider's: a `prompt=none`
 *   authorization for `openid` alone, whose ID token names the user. An ended identity provider
 *   session, another user or an invalid answer ends the studio session and goes through sign-in.
 *   A check that could not run lets the user on and is retried within a minute, for at most 15
 *   minutes after the last confirmation. A completed sign-in counts as a confirmation. Calls that
 *   are not page loads cannot run the check, and are refused an hour after it.
 * - Sign-out expires the grant, refusals and a token cookie at `/`; a token on a workspace path
 *   lives until it expires, unreadable without the account cookie.
 * - A completed sign-in expires the grant, refusals and a token cookie at `/` written for another
 *   user; a token on a workspace path is ignored for the new user, and replaced by its first
 *   token there.
 */
export function workspaceTokens(config: OAuthConfig, redirectUri: string, logger: LoggerAdapter) {
  const idp = new IdentityProvider(config.issuer);
  const client: oauth.Client = { client_id: config.clientId };
  const clientAuth = oauth.ClientSecretPost(config.clientSecret);
  // By refresh token hash. The identity provider rotates the refresh token on each refresh and
  // revokes every token of the user when a rotated one is used again.
  const refreshes = new Map<
    string,
    { resource: string; grant: Promise<Grant>; reusableUntil?: number }
  >();
  // By refresh token hash: the token that replaced it. A browser can keep a rotated one when
  // responses to concurrent refreshes arrive out of order.
  const rotations = new LRUCache<string, string>({
    max: 10_000,
    ttl: COOKIES.grant.maxAge * 1000,
  });

  async function refresh(refreshToken: string, resource: string): Promise<Grant> {
    const server = await idp.discover();
    const response = await oauth.refreshTokenGrantRequest(
      server,
      client,
      clientAuth,
      refreshToken,
      { ...idp.options, additionalParameters: { resource } },
    );
    return grant(await oauth.processRefreshTokenResponse(server, client, response));
  }

  function tokenHash(refreshToken: string): string {
    return createHash(HASH_ALGORITHM).update(refreshToken).digest("hex");
  }

  /** The last token this instance rotated `refreshToken` to; `refreshToken` when none. */
  function newest(refreshToken: string): string {
    let token = refreshToken;
    for (let next = rotations.get(tokenHash(token)); next !== undefined && next !== token;) {
      token = next;
      next = rotations.get(tokenHash(token));
    }
    return token;
  }

  /**
   * Uses each refresh token once per instance.
   * - Concurrent and later calls with the same token and resource, within
   *   {@link REFRESHED_REUSE_MS}, share its grant.
   * - Any other call refreshes the newest token the presented one rotated to, after the refresh
   *   in flight for it settles. A refusal for another resource leaves the token usable.
   */
  async function refreshOnce(refreshToken: string, resource: string): Promise<Grant> {
    const key = tokenHash(refreshToken);
    const previous = refreshes.get(key);
    if (previous && (previous.reusableUntil ?? Infinity) > Date.now()) {
      if (previous.resource === resource) return previous.grant;
      try {
        await previous.grant;
      } catch (error) {
        if (mintError(error) !== "workspace_forbidden") throw error;
      }
      if (newest(refreshToken) === refreshToken && refreshes.get(key) === previous) {
        // Settled without a rotation: the token can be used again.
        return refresh(refreshToken, resource);
      }
      return refreshOnce(newest(refreshToken), resource);
    }
    const token = newest(refreshToken);
    if (token !== refreshToken) return refreshOnce(token, resource);

    const refreshed = refresh(refreshToken, resource).then((granted) => {
      if (granted.refreshToken && granted.refreshToken !== refreshToken) {
        rotations.set(key, granted.refreshToken);
      }
      return granted;
    });
    const entry: { resource: string; grant: Promise<Grant>; reusableUntil?: number } = {
      resource,
      grant: refreshed,
    };
    refreshes.set(key, entry);
    refreshed.then(
      () => {
        entry.reusableUntil = Date.now() + REFRESHED_REUSE_MS;
        setTimeout(() => {
          if (refreshes.get(key) === entry) refreshes.delete(key);
        }, REFRESHED_REUSE_MS);
      },
      () => {
        if (refreshes.get(key) === entry) refreshes.delete(key);
      },
    );
    return refreshed;
  }

  type Ctx = Parameters<Parameters<typeof createAuthEndpoint.serverOnly>[1]>[0];

  async function readCookie<T>(
    ctx: Pick<Ctx, "getCookie" | "context">,
    { name, salt }: Cookie,
  ): Promise<T | null> {
    const value = ctx.getCookie(ctx.context.createAuthCookie(name).name);
    if (!value) return null;
    return symmetricDecodeJWT<T>(value, ctx.context.secretConfig, salt).catch(() => null);
  }

  /** Whether the browser keeps the cookie; logs and expires one too large. */
  async function writeCookie(
    ctx: Ctx,
    { name, salt, maxAge, path }: Cookie & { maxAge: number },
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    const cookie = ctx.context.createAuthCookie(name, { maxAge, ...(path && { path }) });
    const value = await symmetricEncodeJWT(payload, ctx.context.secretConfig, salt, maxAge);
    const size = Buffer.byteLength(ctx.setCookie(cookie.name, value, cookie.attributes));
    if (size <= MAX_COOKIE_BYTES) return true;
    logger.error("workspace cookie exceeds the browser limit", {
      [TelemetryAttributes.COOKIE_SIZE]: size,
      [TelemetryAttributes.COOKIE_MAX_SIZE]: MAX_COOKIE_BYTES,
    });
    expireCookie(ctx, cookie);
    return false;
  }

  /** The cookie's value when it was written for the account cookie's user. */
  async function readOwn<T extends { subject: string }>(ctx: Ctx, cookie: Cookie) {
    const [value, account] = await Promise.all([readCookie<T>(ctx, cookie), getAccountCookie(ctx)]);
    if (!value || !account || value.subject !== account.accountId) return null;
    return value;
  }

  /** The account cookie's user's refusals; none for another user's. */
  async function readRefusals(ctx: Ctx): Promise<string[]> {
    return (await readOwn<Refusals>(ctx, COOKIES.refused))?.resources ?? [];
  }

  /** `keys` are {@link resourceKey}s, refused to `subject`. */
  async function refuse(ctx: Ctx, subject: string, keys: string[]): Promise<void> {
    const resources = [...new Set([...(await readRefusals(ctx)), ...keys])].slice(-50);
    await writeCookie(ctx, COOKIES.refused, { subject, resources } satisfies Refusals);
  }

  const pendingCookie = { ...COOKIES.authorize, path: new URL(redirectUri).pathname };

  /** Takes the same attributes as the write, or the browser keeps the cookie. */
  function expirePending(ctx: Parameters<typeof expireCookie>[0]): void {
    expireCookie(
      ctx,
      ctx.context.createAuthCookie(pendingCookie.name, { path: pendingCookie.path }),
    );
  }

  /** Writes `token` at `path`; expires the token cookie at `/` first, as a write replaces it. */
  async function writeToken(ctx: Ctx, token: WorkspaceToken, path: string): Promise<boolean> {
    if (path !== "/") expireCookie(ctx, ctx.context.createAuthCookie(COOKIES.token.name));
    return writeCookie(ctx, { ...COOKIES.token, maxAge: tokenMaxAge(token), path }, token);
  }

  /** The pending identity check cookie of `state`. */
  function identityPending(state: string) {
    const suffix = createHash(HASH_ALGORITHM).update(state).digest("base64url").slice(0, 11);
    return {
      ...COOKIES.identityAuthorize,
      name: `${COOKIES.identityAuthorize.name}_${suffix}`,
      path: pendingCookie.path,
    };
  }

  /** Confirms `subject` for `validMs`; `confirmedAt` defaults to now. */
  function writeIdentity(
    ctx: Ctx,
    subject: string,
    validMs: number,
    confirmedAt = Date.now(),
  ): Promise<boolean> {
    const check: IdentityCheck = { subject, until: Date.now() + validMs, confirmedAt };
    return writeCookie(ctx, COOKIES.identity, check);
  }

  /** Expires every cookie the workspace flows write, those on workspace paths aside. */
  function expireWorkspaceCookies(ctx: Parameters<typeof expireCookie>[0]): void {
    for (const { name } of [COOKIES.token, COOKIES.grant, COOKIES.refused, COOKIES.identity]) {
      expireCookie(ctx, ctx.context.createAuthCookie(name));
    }
    expirePending(ctx);
    // Authorization cookies at `/`, and identity checks' on the callback's path, which only a
    // callback carries; one per state, named `<name>_<suffix>`.
    const cookies = [...parseCookies(ctx.headers?.get("cookie") ?? "").keys()];
    for (const [{ name }, path] of [
      [COOKIES.authorize, undefined],
      [COOKIES.identityAuthorize, pendingCookie.path],
    ] as const) {
      const prefix = ctx.context.createAuthCookie(`${name}_`).name;
      for (const found of cookies.filter((cookie) => cookie.startsWith(prefix))) {
        const suffix = found.slice(prefix.length);
        const cookie = ctx.context.createAuthCookie(`${name}_${suffix}`, path ? { path } : {});
        expireCookie(ctx, cookie);
      }
    }
  }

  return {
    id: "workspace-tokens",
    endpoints: {
      authorizeWorkspaces: createAuthEndpoint.serverOnly(
        {
          method: "POST",
          body: z.object({
            resources: z.array(z.string()).min(1),
            target: TargetSchema,
            returnTo: z.string(),
            path: PathSchema,
          }),
        },
        async (ctx): Promise<AuthorizationStart> => {
          const { target, returnTo, path } = ctx.body;
          const server = await idp.discover();
          if (!server.authorization_endpoint) {
            throw new Error("the identity provider has no authorization endpoint");
          }
          const state = `${STATE_PREFIX}${oauth.generateRandomState()}`;
          const codeVerifier = oauth.generateRandomCodeVerifier();
          const url = new URL(server.authorization_endpoint);
          url.search = new URLSearchParams([
            ["response_type", "code"],
            ["client_id", config.clientId],
            ["redirect_uri", redirectUri],
            ["scope", WORKSPACE_SCOPES.join(" ")],
            ["code_challenge", await oauth.calculatePKCECodeChallenge(codeVerifier)],
            ["code_challenge_method", "S256"],
            ["state", state],
            ["prompt", "none"],
          ]).toString();
          const resources: string[] = [];
          for (const resource of new Set([target.resource, ...ctx.body.resources])) {
            const param = new URLSearchParams([["resource", resource]]).toString();
            if (
              resources.length >= MAX_AUTHORIZED_RESOURCES ||
              url.href.length + param.length + 1 > MAX_AUTHORIZE_URL_BYTES
            ) {
              break;
            }
            url.search += `&${param}`;
            resources.push(resource);
          }
          const pending: PendingAuthorization = {
            state,
            codeVerifier,
            resources: resources.map(resourceKey),
            target,
            returnTo: safeReturnTo(returnTo),
            path,
          };
          if (!(await writeCookie(ctx, pendingCookie, pending))) {
            return { ok: false, reason: "authorization cookie too large" };
          }
          return { ok: true, url: url.href };
        },
      ),
      completeWorkspaceAuthorization: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ search: z.string() }) },
        async (ctx): Promise<WorkspaceCallback> => {
          const params = new URLSearchParams(ctx.body.search);
          const state = params.get("state");
          if (state === null || !state.startsWith(STATE_PREFIX)) return { handled: false };
          const pending = await readCookie<PendingAuthorization>(ctx, pendingCookie);
          if (!pending || pending.state !== state) {
            // Its cookie expired, was lost or was replaced.
            return { handled: true, location: "/" };
          }
          expirePending(ctx);

          const { codeVerifier, resources, target, returnTo, path } = pending;
          const failed = (error: WorkspaceTokenError) =>
            selectionHref({
              cause: error === "workspace_forbidden" ? "refused" : "sign_in_failed",
            });
          const signInTo = (path: string) =>
            `${SIGN_IN_PATH}?${new URLSearchParams({ returnTo: path })}`;
          const signIn = (refusal: MintRefusal): WorkspaceCallback => ({
            handled: true,
            location: signInTo(returnTo),
            result: { ok: false, error: "unauthenticated", refusal },
          });

          const account = await getAccountCookie(ctx);
          if (!account) return signIn({ message: "no account cookie" });
          const refused = async (
            error: WorkspaceTokenError,
            refusal: MintRefusal,
            keys = resources,
            location = failed(error),
          ): Promise<WorkspaceCallback> => {
            await refuse(ctx, account.accountId, keys);
            return { handled: true, location, result: { ok: false, error, refusal } };
          };
          // Signing in again picks up another user the identity provider signed in since; it lands
          // on the selection page, which never authorizes, so it cannot loop.
          const forbidden = (error: unknown, refusal: MintRefusal, keys = resources) =>
            refused(mintError(error), refusal, keys, signInTo(failed("workspace_forbidden")));
          let tokens: Grant;
          try {
            const server = await idp.discover();
            const callback = oauth.validateAuthResponse(server, client, params, pending.state);
            const response = await oauth.authorizationCodeGrantRequest(
              server,
              client,
              clientAuth,
              callback,
              redirectUri,
              codeVerifier,
              // Target only: a full exchange gives an array audience. The refresh token covers all.
              { ...idp.options, additionalParameters: { resource: target.resource } },
            );
            tokens = grant(await oauth.processAuthorizationCodeResponse(server, client, response));
          } catch (error) {
            const refusal = mintRefusal(error);
            if (refusal.oauthError !== undefined && SIGN_IN_ERRORS.has(refusal.oauthError)) {
              return signIn(refusal);
            }
            if (refusal.oauthError === "invalid_target") {
              // The resource the identity provider names, else all of them, so the next
              // authorization differs or waits.
              const named = namedResource(refusal.description, resources);
              // Another workspace than the page's: the next authorization leaves it out.
              const retry = named !== undefined && named !== resourceKey(target.resource);
              if (retry) return refused(mintError(error), refusal, [named], returnTo);
              return forbidden(error, refusal, named ? [named] : resources);
            }
            if (refusal.oauthError === "access_denied") return forbidden(error, refusal);
            const failure = mintError(error);
            return {
              handled: true,
              location: failed(failure),
              result: { ok: false, error: failure, refusal },
            };
          }
          const subject = jwtClaim(tokens.accessToken, "sub");
          if (subject !== undefined && subject !== account.accountId) {
            return signIn({ message: "the authorization is for another user" });
          }
          if (!tokens.refreshToken) {
            return refused("token_unavailable", { message: "no refresh token was issued" });
          }
          const workspaceGrant: WorkspaceGrant = {
            subject: account.accountId,
            refreshToken: tokens.refreshToken,
            resources,
          };
          if (!(await writeCookie(ctx, COOKIES.grant, workspaceGrant))) {
            return refused("token_unavailable", { message: "grant cookie too large" });
          }
          const token: WorkspaceToken = {
            subject: account.accountId,
            ...target,
            accessToken: tokens.accessToken,
            expiresAt: tokens.expiresAt,
          };
          // Without a path, the next page request refreshes the token from the grant.
          if (path) await writeToken(ctx, token, path);
          return { handled: true, location: returnTo, result: { ok: true } };
        },
      ),
      refreshWorkspaceToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: TargetSchema.extend({ path: PathSchema }) },
        async (ctx): Promise<RefreshResult> => {
          const { path, ...target } = ctx.body;
          const workspaceGrant = await readOwn<WorkspaceGrant>(ctx, COOKIES.grant);
          if (!workspaceGrant?.resources.includes(resourceKey(target.resource))) {
            return { ok: false, error: "authorization_required", ungranted: true };
          }
          const keepNewest = async () => {
            const refreshToken = newest(workspaceGrant.refreshToken);
            if (refreshToken === workspaceGrant.refreshToken) return;
            await writeCookie(ctx, COOKIES.grant, { ...workspaceGrant, refreshToken });
          };
          let refreshed: Grant;
          try {
            refreshed = await refreshOnce(workspaceGrant.refreshToken, target.resource);
          } catch (error) {
            const refusal = mintRefusal(error);
            const failure = mintError(error);
            if (failure === "unauthenticated") {
              expireCookie(ctx, ctx.context.createAuthCookie(COOKIES.grant.name));
              return { ok: false, error: "authorization_required", refusal };
            }
            await keepNewest();
            if (failure === "workspace_forbidden") {
              await refuse(ctx, workspaceGrant.subject, [resourceKey(target.resource)]);
            }
            return { ok: false, error: failure, refusal };
          }
          await keepNewest();
          const token: WorkspaceToken = {
            subject: workspaceGrant.subject,
            ...target,
            accessToken: refreshed.accessToken,
            expiresAt: refreshed.expiresAt,
          };
          if (!(await writeToken(ctx, token, path))) {
            return {
              ok: false,
              error: "token_unavailable",
              refusal: { message: "token cookie too large" },
            };
          }
          return { ok: true };
        },
      ),
      identityCheckDue: createAuthEndpoint.serverOnly(
        { method: "GET" },
        async (ctx): Promise<boolean> => {
          const check = await readOwn<IdentityCheck>(ctx, COOKIES.identity);
          return !check || check.until <= Date.now();
        },
      ),
      identityStale: createAuthEndpoint.serverOnly(
        { method: "GET" },
        async (ctx): Promise<boolean> => {
          const check = await readOwn<IdentityCheck>(ctx, COOKIES.identity);
          const confirmedAt = typeof check?.confirmedAt === "number" ? check.confirmedAt : 0;
          return Date.now() - confirmedAt > MAX_UNCHECKED_CALLS_MS;
        },
      ),
      authorizeIdentity: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ returnTo: z.string() }) },
        async (ctx): Promise<AuthorizationStart> => {
          const server = await idp.discover();
          if (!server.authorization_endpoint) {
            throw new Error("the identity provider has no authorization endpoint");
          }
          const state = `${IDENTITY_STATE_PREFIX}${oauth.generateRandomState()}`;
          const codeVerifier = oauth.generateRandomCodeVerifier();
          const url = new URL(server.authorization_endpoint);
          url.search = new URLSearchParams([
            ["response_type", "code"],
            ["client_id", config.clientId],
            ["redirect_uri", redirectUri],
            ["scope", "openid"],
            ["code_challenge", await oauth.calculatePKCECodeChallenge(codeVerifier)],
            ["code_challenge_method", "S256"],
            ["state", state],
            ["prompt", "none"],
          ]).toString();
          const cookie = identityPending(state);
          const pending: PendingIdentityCheck = {
            state,
            codeVerifier,
            returnTo: safeReturnTo(ctx.body.returnTo),
          };
          // A page too long to return to returns to the root.
          if (
            !(await writeCookie(ctx, cookie, pending)) &&
            !(await writeCookie(ctx, cookie, { ...pending, returnTo: "/" }))
          ) {
            return { ok: false, reason: "identity check cookie too large" };
          }
          return { ok: true, url: url.href };
        },
      ),
      completeIdentityCheck: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ search: z.string() }) },
        async (ctx): Promise<IdentityCallback> => {
          const params = new URLSearchParams(ctx.body.search);
          const state = params.get("state");
          if (state === null || !state.startsWith(IDENTITY_STATE_PREFIX)) return { handled: false };
          const cookie = identityPending(state);
          const pending = await readCookie<PendingIdentityCheck>(ctx, cookie);
          if (!pending || pending.state !== state) {
            // Its cookie expired or was lost, or the state was altered.
            return { handled: true, location: "/" };
          }
          expireCookie(ctx, ctx.context.createAuthCookie(cookie.name, { path: cookie.path }));

          const { codeVerifier, returnTo } = pending;
          const signIn = (outcome: IdentityCheckResult): IdentityCallback => ({
            handled: true,
            location: `${SIGN_IN_PATH}?${new URLSearchParams({ returnTo })}`,
            outcome,
          });
          const endSession = (outcome: IdentityCheckResult): IdentityCallback => {
            deleteSessionCookie(ctx);
            expireWorkspaceCookies(ctx);
            return signIn(outcome);
          };
          const account = await getAccountCookie(ctx);
          if (!account) return endSession("signed_out");

          let subject: string | undefined;
          try {
            const server = await idp.discover();
            const callback = oauth.validateAuthResponse(server, client, params, pending.state);
            const response = await oauth.authorizationCodeGrantRequest(
              server,
              client,
              clientAuth,
              callback,
              redirectUri,
              codeVerifier,
              idp.options,
            );
            const result = await oauth.processAuthorizationCodeResponse(server, client, response, {
              requireIdToken: true,
            });
            subject = oauth.getValidatedIdTokenClaims(result)?.sub;
          } catch (error) {
            const refusal = mintRefusal(error);
            if (refusal.oauthError !== undefined && SIGN_IN_ERRORS.has(refusal.oauthError)) {
              // The identity provider has no session: signing in again shows its login form.
              logger.info("the identity provider ended the session; signing the user out");
              return endSession("signed_out");
            }
            const last = await readOwn<IdentityCheck>(ctx, COOKIES.identity);
            const confirmedAt = typeof last?.confirmedAt === "number" ? last.confirmedAt : 0;
            if (isTransient(error) && Date.now() - confirmedAt < MAX_UNCONFIRMED_MS) {
              logger.warn("identity check unavailable", {
                [TelemetryAttributes.ERROR_MESSAGE]: refusal.message,
              });
              await writeIdentity(ctx, account.accountId, IDENTITY_RETRY_MS, confirmedAt);
              return { handled: true, location: returnTo, outcome: "unavailable" };
            }
            logger.warn("identity check failed; signing the user out", {
              [TelemetryAttributes.ERROR_MESSAGE]: refusal.message,
            });
            return endSession("unconfirmed");
          }
          if (subject !== account.accountId) {
            // Signing in picks up the new user.
            logger.info("the identity provider has another user; signing in again");
            return endSession("user_changed");
          }
          await writeIdentity(ctx, subject, IDENTITY_CHECK_INTERVAL_MS);
          return { handled: true, location: returnTo, outcome: "confirmed" };
        },
      ),
      readWorkspaceToken: createAuthEndpoint.serverOnly(
        { method: "GET" },
        async (ctx): Promise<WorkspaceToken | null> => {
          const token = await readOwn<WorkspaceToken>(ctx, COOKIES.token);
          return typeof token?.organizationId === "string" ? token : null;
        },
      ),
      readWorkspaceRefusals: createAuthEndpoint.serverOnly(
        { method: "GET" },
        async (ctx): Promise<string[]> => readRefusals(ctx),
      ),
      forgetWorkspaceToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: z.object({ path: PathSchema }) },
        async (ctx) => {
          const { path } = ctx.body;
          expireCookie(ctx, ctx.context.createAuthCookie(COOKIES.token.name, { path }));
          return null;
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/callback/:id",
          handler: createAuthMiddleware(async (ctx) => {
            const subject: unknown = ctx.context.newSession?.user.subject;
            if (typeof subject !== "string") return;
            for (const cookie of [COOKIES.token, COOKIES.grant, COOKIES.refused]) {
              const value = await readCookie<{ subject?: unknown }>(ctx, cookie);
              if (value && value.subject !== subject) {
                expireCookie(ctx, ctx.context.createAuthCookie(cookie.name));
              }
            }
            // The user just signed in at the identity provider.
            await writeIdentity(ctx, subject, IDENTITY_CHECK_INTERVAL_MS);
          }),
        },
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => expireWorkspaceCookies(ctx)),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}

/**
 * Whether retrying may resolve an identity check's `error`: no answer, a `5xx`, or an OAuth error
 * in {@link TRANSIENT_ERRORS}. An invalid answer is not.
 */
function isTransient(error: unknown): boolean {
  const answered =
    error instanceof oauth.ResponseBodyError || error instanceof oauth.AuthorizationResponseError;
  if (answered && TRANSIENT_ERRORS.has(error.error)) return true;
  const status = oauthErrorStatus(error);
  if (status !== undefined) return status >= 500;
  return !(
    answered ||
    error instanceof oauth.OperationProcessingError ||
    error instanceof oauth.UnsupportedOperationError
  );
}

/**
 * The key of the resource `description` names, as a whole word, among `keys`; `undefined` when it
 * names none.
 */
function namedResource(description: string | undefined, keys: string[]): string | undefined {
  for (const word of description?.split(/\s+/) ?? []) {
    const key = resourceKey(word.replace(/^[("'<[]+|[)"'>\],;:.]+$/g, ""));
    if (keys.includes(key)) return key;
  }
  return undefined;
}

function tokenMaxAge(token: WorkspaceToken): number {
  return Math.max(1, Math.floor((token.expiresAt - Date.now()) / 1000));
}

function grant(tokens: oauth.TokenEndpointResponse): Grant {
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: expiresAt(tokens.access_token, tokens.expires_in),
  };
}

function expiresAt(accessToken: string, expiresIn: number | undefined): number {
  if (expiresIn !== undefined) return Date.now() + expiresIn * 1000;
  const exp = jwtClaim(accessToken, "exp");
  return typeof exp === "number" ? exp * 1000 : Date.now() + DEFAULT_LIFETIME_S * 1000;
}

/** A claim of a JWT's payload, unverified; `undefined` for an opaque token. */
function jwtClaim(token: string, claim: string): unknown {
  try {
    const payload = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString());
    return payload?.[claim];
  } catch {
    return undefined;
  }
}

function mintRefusal(error: unknown): MintRefusal {
  const status = oauthErrorStatus(error);
  if (
    error instanceof oauth.ResponseBodyError ||
    error instanceof oauth.AuthorizationResponseError
  ) {
    return {
      oauthError: error.error,
      ...(error.error_description !== undefined && { description: error.error_description }),
      ...(status !== undefined && { status }),
      message: error.message,
    };
  }
  return { ...(status !== undefined && { status }), message: errorMessage(error) };
}

function mintError(error: unknown): WorkspaceTokenError {
  if (
    error instanceof oauth.ResponseBodyError ||
    error instanceof oauth.AuthorizationResponseError
  ) {
    if (error.error === "invalid_grant") return "unauthenticated";
    if (error.error === "invalid_target" || error.error === "access_denied") {
      return "workspace_forbidden";
    }
    // The studio's own credentials are refused; signing in again cannot fix it.
    if (error.error === "invalid_client" || error.error === "unauthorized_client") {
      return "token_unavailable";
    }
  }
  const status = oauthErrorStatus(error);
  if (status === 401) return "unauthenticated";
  if (status === 403) return "workspace_forbidden";
  return "token_unavailable";
}
