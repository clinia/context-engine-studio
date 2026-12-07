import "server-only";

import { createHash } from "node:crypto";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";
import type { BetterAuthPlugin } from "better-auth/types";
import { expireCookie, getAccountCookie, parseCookies } from "better-auth/cookies";
import { LRUCache } from "lru-cache";
import { symmetricDecodeJWT, symmetricEncodeJWT } from "better-auth/crypto";
import * as oauth from "oauth4webapi";
import * as z from "zod";
import type { OAuthConfig } from "@/core/config";
import { errorMessage } from "@/lib/result";
import { TelemetryAttributes } from "@/core/observability/attributes";
import type { LoggerAdapter } from "@clinia/observability/server";
import {
  SIGN_IN_PATH,
  WORKSPACE_COOKIE,
  WORKSPACE_SCOPES,
  workspaceCookieAttributes,
} from "./constants";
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
  /** Holds the workspace token; lives as long as the token. */
  token: { name: "workspace_token", salt: "studio-workspace-token" },
  grant: { name: "workspace_grant", salt: "studio-workspace-grant", maxAge: 60 * 60 * 24 * 7 },
  /** A pending authorization's state and PKCE verifier; one cookie per state, `<name>_<hash>`. */
  authorize: { name: "workspace_authorize", salt: "studio-workspace-authorize", maxAge: 600 },
  /** Resources just refused, so pages skip them; `retryLater` holds off one authorization. */
  refused: { name: "workspace_refused", salt: "studio-workspace-refused", maxAge: 60 },
} as const;

type Cookie = { name: string; salt: string };

/** Browsers drop a larger cookie, name and attributes included, without telling the server. */
const MAX_COOKIE_BYTES = 4096;
const HASH_ALGORITHM = "sha256";
/** Used when the identity provider sends neither `expires_in` nor a JWT `exp`. */
const DEFAULT_LIFETIME_S = 300;
/** Errors of a `prompt=none` authorization that a full sign-in resolves. */
const SIGN_IN_ERRORS = new Set(["login_required", "consent_required", "interaction_required"]);
/** Starts every workspace authorization's state; better-auth's states never contain a `.`. */
const STATE_PREFIX = "ws.";
/** Keeps the authorize URL within the request line limit of common proxies. */
const MAX_AUTHORIZE_URL_BYTES = 6000;
const MAX_AUTHORIZED_RESOURCES = 100;

type Grant = { accessToken: string; refreshToken: string | undefined; expiresAt: number };

/** `resources` holds {@link resourceKey}s. */
type WorkspaceGrant = { subject: string; refreshToken: string; resources: string[] };

/** `resources` holds {@link resourceKey}s; `retryLater` skips the next authorization. */
type Refusals = { resources: string[]; retryLater?: boolean };

const TargetSchema = z.object({
  workspaceId: z.string(),
  organizationId: z.string(),
  resource: z.string(),
});

export type WorkspaceTarget = z.infer<typeof TargetSchema>;

/** `resources` holds {@link resourceKey}s. */
type PendingAuthorization = {
  state: string;
  codeVerifier: string;
  resources: string[];
  target: WorkspaceTarget;
  returnTo: string;
};

/** How long a refresh's grant answers requests that still carry the refresh token it replaced. */
const REFRESHED_REUSE_MS = 30_000;

/** Identifies a resource in the workspace cookies, which would not fit its URL. */
export function resourceKey(resource: string): string {
  return createHash(HASH_ALGORITHM).update(resource).digest().subarray(0, 8).toString("base64url");
}

/**
 * Gets, refreshes and reads per-workspace access tokens. Every endpoint is server-only, reached
 * through `auth.api`.
 * - One workspace grant covers the workspaces the user could open when it was authorized: a
 *   `prompt=none` authorization with one `resource` per workspace. The login grant is never used
 *   for a workspace.
 * - `authorizeWorkspaces` answers the identity provider's authorize URL, for the target first and
 *   as many other resources as fit, and keeps the state and PKCE verifier in a 10-minute cookie
 *   per authorization. It answers `ok: false` when that cookie does not fit, and once after an
 *   authorization failed for a reason other than a refusal.
 * - `completeWorkspaceAuthorization` handles a callback whose `state` is a workspace
 *   authorization's: it exchanges the code for the page's workspace only, writes the grant
 *   cookie, with every authorized resource, and that workspace's token cookie, and selects it.
 *   An `invalid_target` refusal keeps the resource it names, else every authorized one, in
 *   another cookie for a minute, read by `readWorkspaceRefusals`; so does `access_denied`.
 * - `refreshWorkspaceToken` refreshes the grant for one of its resources and writes that
 *   workspace's token cookie. It drops the grant when it is rejected (`invalid_grant`), failing
 *   with `authorization_required`, and adds a resource the user lost to the refused ones
 *   (`invalid_target`). A grant cookie holding a refresh token this instance already rotated is
 *   refreshed with, and rewritten to, the newest one.
 * - `readWorkspaceToken` returns the token cookie's token, expired or not; `null` without one,
 *   when it was minted for another user than the account cookie's, or when it has no organization.
 * - `readWorkspaceRefusals` returns the {@link resourceKey}s of the refused resources.
 * - `forgetWorkspaceToken` expires the token cookie. Sign-out expires every workspace cookie.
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

  async function readCookie<T>(ctx: Ctx, { name, salt }: Cookie): Promise<T | null> {
    const value = ctx.getCookie(ctx.context.createAuthCookie(name).name);
    if (!value) return null;
    return symmetricDecodeJWT<T>(value, ctx.context.secretConfig, salt).catch(() => null);
  }

  /** Whether the browser keeps the cookie; logs and expires one too large. */
  async function writeCookie(
    ctx: Ctx,
    { name, salt, maxAge }: Cookie & { maxAge: number },
    payload: Record<string, unknown>,
  ): Promise<boolean> {
    const cookie = ctx.context.createAuthCookie(name, { maxAge });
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

  async function readRefusals(ctx: Ctx): Promise<Refusals> {
    return (await readCookie<Refusals>(ctx, COOKIES.refused)) ?? { resources: [] };
  }

  async function writeRefusals(ctx: Ctx, refusals: Refusals): Promise<void> {
    if (refusals.resources.length === 0 && !refusals.retryLater) {
      expireCookie(ctx, ctx.context.createAuthCookie(COOKIES.refused.name));
      return;
    }
    await writeCookie(ctx, COOKIES.refused, refusals);
  }

  /** `keys` are {@link resourceKey}s. */
  async function refuse(ctx: Ctx, keys: string[]): Promise<void> {
    const refusals = await readRefusals(ctx);
    const resources = [...new Set([...refusals.resources, ...keys])].slice(-50);
    await writeRefusals(ctx, { ...refusals, resources });
  }

  /** Makes the next `authorizeWorkspaces` answer `ok: false`, so a failing one cannot loop. */
  async function retryLater(ctx: Ctx): Promise<void> {
    await writeRefusals(ctx, { ...(await readRefusals(ctx)), retryLater: true });
  }

  function pendingCookie(state: string) {
    return { ...COOKIES.authorize, name: `${COOKIES.authorize.name}_${resourceKey(state)}` };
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
          }),
        },
        async (ctx): Promise<AuthorizationStart> => {
          const { target, returnTo } = ctx.body;
          const refusals = await readRefusals(ctx);
          if (refusals.retryLater) {
            await writeRefusals(ctx, { resources: refusals.resources });
            return { ok: false, reason: "the last workspace authorization failed" };
          }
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
          };
          if (!(await writeCookie(ctx, pendingCookie(state), pending))) {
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
          const cookie = pendingCookie(state);
          const pending = await readCookie<PendingAuthorization>(ctx, cookie);
          if (!pending || pending.state !== state) {
            // Its cookie expired or was lost: the home page, without redirecting again at once.
            await retryLater(ctx);
            return { handled: true, location: "/" };
          }
          expireCookie(ctx, ctx.context.createAuthCookie(cookie.name));

          const { codeVerifier, resources, target, returnTo } = pending;
          const signIn = (refusal: MintRefusal): WorkspaceCallback => ({
            handled: true,
            location: `${SIGN_IN_PATH}?${new URLSearchParams({ returnTo })}`,
            result: { ok: false, error: "unauthenticated", refusal },
          });
          const refused = async (
            error: WorkspaceTokenError,
            refusal: MintRefusal,
            keys = resources,
          ): Promise<WorkspaceCallback> => {
            await refuse(ctx, keys);
            return { handled: true, location: returnTo, result: { ok: false, error, refusal } };
          };

          const account = await getAccountCookie(ctx);
          if (!account) return signIn({ message: "no account cookie" });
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
              return refused(mintError(error), refusal, named ? [named] : resources);
            }
            if (refusal.oauthError === "access_denied") return refused(mintError(error), refusal);
            await retryLater(ctx);
            return {
              handled: true,
              location: returnTo,
              result: { ok: false, error: mintError(error), refusal },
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
          await writeCookie(ctx, { ...COOKIES.token, maxAge: tokenMaxAge(token) }, token);
          ctx.setCookie(
            WORKSPACE_COOKIE,
            target.workspaceId,
            workspaceCookieAttributes(ctx.context.options),
          );
          return { handled: true, location: returnTo, result: { ok: true } };
        },
      ),
      refreshWorkspaceToken: createAuthEndpoint.serverOnly(
        { method: "POST", body: TargetSchema },
        async (ctx): Promise<RefreshResult> => {
          const target = ctx.body;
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
              await refuse(ctx, [resourceKey(target.resource)]);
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
          if (!(await writeCookie(ctx, { ...COOKIES.token, maxAge: tokenMaxAge(token) }, token))) {
            return {
              ok: false,
              error: "token_unavailable",
              refusal: { message: "token cookie too large" },
            };
          }
          return { ok: true };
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
        async (ctx): Promise<string[]> => (await readRefusals(ctx)).resources,
      ),
      forgetWorkspaceToken: createAuthEndpoint.serverOnly({ method: "POST" }, async (ctx) => {
        expireCookie(ctx, ctx.context.createAuthCookie(COOKIES.token.name));
        return null;
      }),
    },
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/sign-out",
          handler: createAuthMiddleware(async (ctx) => {
            for (const { name } of Object.values(COOKIES)) {
              expireCookie(ctx, ctx.context.createAuthCookie(name));
            }
            const pending = ctx.context.createAuthCookie(`${COOKIES.authorize.name}_`).name;
            for (const name of parseCookies(ctx.headers?.get("cookie") ?? "").keys()) {
              if (!name.startsWith(pending)) continue;
              const suffix = name.slice(pending.length);
              expireCookie(
                ctx,
                ctx.context.createAuthCookie(`${COOKIES.authorize.name}_${suffix}`),
              );
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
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
