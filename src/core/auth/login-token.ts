import { createHash } from "node:crypto";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { SliOutcome } from "@/core/observability/metrics";
import { isAPIError } from "better-auth/api";
import { getAccountCookie, parseCookies } from "better-auth/cookies";
import type { NextRequest } from "next/server";
import type { Auth } from "./auth";
import type { AuthTelemetry } from "./telemetry";

/** How long a refresh's cookies answer requests that still carry the cookies it replaced. */
const REFRESHED_REUSE_MS = 30_000;

/** The code `auth.api.getAccessToken` fails with, whether or not it attempted a refresh. */
const TOKEN_FAILED = "FAILED_TO_GET_ACCESS_TOKEN";

/** `auth.api.getAccessToken` refreshes a token that expires within this margin. */
const EXPIRY_MARGIN_MS = 5_000;

/** By a hash of the account cookie's refresh token. */
const refreshes = new Map<string, Promise<string[]>>();

/**
 * Refreshes the login token when it has expired, before the request reaches the app, so server
 * components read a valid one; they cannot write the refreshed cookie themselves. Returns the
 * `Set-Cookie` values for the browser and the forwarded request, in an array the caller owns; empty
 * when there is nothing to change.
 * - Concurrent requests with the same refresh token share one refresh, whatever other cookies they
 *   carry, and requests that still carry the replaced cookies reuse its result: the identity
 *   provider rotates refresh tokens and revokes every token of the user when a rotated one is
 *   used again.
 * - A refused refresh changes nothing; the session then reads as signed out downstream.
 * - Records each shared refresh once; logs a refused one at `warn`.
 */
export async function refreshLoginToken(
  auth: Pick<Auth, "api" | "$context">,
  request: NextRequest,
  telemetry: AuthTelemetry,
): Promise<string[]> {
  return [...(await sharedRefresh(auth, request.headers, telemetry))];
}

/** A page render: `GET` or `HEAD`, and not a server action. */
export function isPageRequest(request: NextRequest): boolean {
  return (
    (request.method === "GET" || request.method === "HEAD") && !request.headers.has("next-action")
  );
}

/**
 * The `Set-Cookie` values of a refresh; empty when the token is still valid or the refresh fails.
 * - Never rejects: when whether a refresh is due cannot be read, nothing is refreshed.
 */
async function sharedRefresh(
  auth: Pick<Auth, "api" | "$context">,
  headers: Headers,
  { sli, logger }: AuthTelemetry,
): Promise<string[]> {
  const account = await readAccount(auth, headers);
  // Not due: skip the call, which fails with a span for a dead session.
  if (!account?.refreshToken || !isDue(account)) return [];
  const key = createHash("sha256").update(account.refreshToken).digest("hex");
  const shared = refreshes.get(key);
  if (shared) return shared;

  const refresh = auth.api
    .getAccessToken({ body: { useAccountCookie: true }, headers, returnHeaders: true })
    .then((result) => {
      sli.recordTokenRefresh({ outcome: SliOutcome.SERVED });
      return result.headers.getSetCookie();
    })
    .catch((error: unknown) => {
      // The OAuth error never reaches here, hence `refused`.
      if (isAPIError(error) && error.body?.code === TOKEN_FAILED) {
        sli.recordTokenRefresh({ outcome: SliOutcome.FAILED, errorType: "refused" });
        logger.warn("login token refresh failed", {
          [TelemetryAttributes.ERROR_TYPE]: "refused",
        });
      }
      return [];
    });
  refreshes.set(key, refresh);
  void refresh.then((setCookies) => {
    // A token still valid is checked again on the next request, in case it expires meanwhile.
    const forget = () => {
      if (refreshes.get(key) === refresh) refreshes.delete(key);
    };
    if (setCookies.length === 0) forget();
    else setTimeout(forget, REFRESHED_REUSE_MS);
  });
  return refresh;
}

/** Drops every shared refresh, for tests whose identity provider reissues the same tokens. */
export function forgetSharedRefreshes(): void {
  refreshes.clear();
}

/** The request's account cookie; `undefined` when it is missing, cannot be decrypted or read. */
async function readAccount(auth: Pick<Auth, "$context">, headers: Headers) {
  try {
    const context = await auth.$context;
    const cookies = parseCookies(headers.get("cookie") ?? "");
    return await getAccountCookie({
      context,
      headers,
      getCookie: (name: string) => cookies.get(name) ?? null,
    } as unknown as Parameters<typeof getAccountCookie>[0]);
  } catch {
    return undefined;
  }
}

/** Whether `auth.api.getAccessToken` refreshes `account`: its token expires within {@link EXPIRY_MARGIN_MS}. */
function isDue(account: NonNullable<Awaited<ReturnType<typeof readAccount>>>): boolean {
  if (!account.accessTokenExpiresAt) return false;
  return new Date(account.accessTokenExpiresAt).getTime() - Date.now() < EXPIRY_MARGIN_MS;
}
