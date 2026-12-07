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

/** By a hash of the request's `Cookie` header. */
const refreshes = new Map<string, Promise<string[]>>();

/**
 * Refreshes the login token when it has expired, before the request reaches the app, so server
 * components read a valid one; they cannot write the refreshed cookie themselves. Returns the
 * `Set-Cookie` values for the browser and the forwarded request; empty when there is nothing to
 * change.
 * - Concurrent requests with the same cookies share one refresh, and requests that still carry the
 *   replaced cookies reuse its result: the identity provider rotates refresh tokens and revokes
 *   every token of the user when a rotated one is used again.
 * - A refused refresh changes nothing; the session then reads as signed out downstream.
 * - Records each shared refresh once; logs a refused one at `warn`.
 */
export async function refreshLoginToken(
  auth: Pick<Auth, "api" | "$context">,
  request: NextRequest,
  telemetry: AuthTelemetry,
): Promise<string[]> {
  return sharedRefresh(auth, request.headers, telemetry);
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
function sharedRefresh(
  auth: Pick<Auth, "api" | "$context">,
  headers: Headers,
  { sli, logger }: AuthTelemetry,
): Promise<string[]> {
  const key = createHash("sha256")
    .update(headers.get("cookie") ?? "")
    .digest("hex");
  const shared = refreshes.get(key);
  if (shared) return shared;

  const refresh = refreshDue(auth, headers)
    .then((due) =>
      // Not due: skip the call, which fails with a span for a dead session.
      !due
        ? []
        : auth.api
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
            }),
    )
    .catch((): string[] => []);
  refreshes.set(key, refresh);
  void refresh.then((setCookies) => {
    // A token still valid is checked again on the next request, in case it expires meanwhile.
    if (setCookies.length === 0) refreshes.delete(key);
    else setTimeout(() => refreshes.delete(key), REFRESHED_REUSE_MS);
  });
  return refresh;
}

/**
 * Whether `auth.api.getAccessToken` refreshes the account in the request's account cookie: it has
 * a refresh token and its access token expires within {@link EXPIRY_MARGIN_MS}.
 * - False when the cookie is missing or cannot be decrypted.
 */
async function refreshDue(auth: Pick<Auth, "$context">, headers: Headers): Promise<boolean> {
  const context = await auth.$context;
  const cookies = parseCookies(headers.get("cookie") ?? "");
  const account = await getAccountCookie({
    context,
    headers,
    getCookie: (name: string) => cookies.get(name) ?? null,
  } as unknown as Parameters<typeof getAccountCookie>[0]).catch(() => null);
  if (!account?.refreshToken || !account.accessTokenExpiresAt) return false;
  return new Date(account.accessTokenExpiresAt).getTime() - Date.now() < EXPIRY_MARGIN_MS;
}
