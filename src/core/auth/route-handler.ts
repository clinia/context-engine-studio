import "server-only";

import { TelemetryAttributes } from "@/core/observability/attributes";
import { signInErrorType, SliOutcome } from "@/core/observability/metrics";
import type { Auth } from "./auth";
import { AUTH_BASE_PATH, appendSetCookies, PROVIDER_ID, SIGN_IN_ERROR_PATH } from "./constants";
import { recordWorkspaceTokenMint } from "./ensure-workspace-token";
import type { AuthTelemetry } from "./telemetry";

const CALLBACK_ROUTE = `GET /callback/${PROVIDER_ID}`;

/**
 * The better-auth routes a browser may reach. The others, such as `get-access-token`, would
 * hand OAuth tokens to the browser; server code reaches them through `auth.api`.
 */
const BROWSER_ROUTES = new Set([CALLBACK_ROUTE, "POST /sign-out"]);

/**
 * Handles a request under {@link AUTH_BASE_PATH}.
 * - Answers 404 for a route outside {@link BROWSER_ROUTES}, and for every route when `auth`
 *   is `undefined` (sign-in disabled).
 * - A callback whose `state` is a workspace authorization's completes it, and is recorded as a
 *   workspace token mint; one whose `state` is an identity check's completes that; any other
 *   callback is better-auth's sign-in.
 * - Redirects a workspace authorization's or identity check's callback to a path, so the browser
 *   stays on the origin it used.
 */
export async function handleAuthRequest(
  auth:
    | (Pick<Auth, "handler"> & {
        api?: Pick<Auth["api"], "completeWorkspaceAuthorization" | "completeIdentityCheck">;
      })
    | undefined,
  req: Request,
  telemetry: AuthTelemetry,
): Promise<Response> {
  const { pathname, search } = new URL(req.url);
  const route = `${req.method} ${pathname.slice(AUTH_BASE_PATH.length)}`;
  if (!auth || !pathname.startsWith(`${AUTH_BASE_PATH}/`) || !BROWSER_ROUTES.has(route)) {
    return new Response(null, { status: 404 });
  }
  if (route !== CALLBACK_ROUTE) return auth.handler(req);

  if (auth.api) {
    const workspace = await auth.api.completeWorkspaceAuthorization({
      body: { search },
      headers: req.headers,
      returnHeaders: true,
    });
    const callback = workspace.response;
    if (callback.handled) {
      // The grant covers several workspaces, so the mint names none.
      if (callback.result) {
        recordWorkspaceTokenMint(telemetry, { mint: "authorize" }, callback.result);
      }
      const response = new Response(null, {
        status: 302,
        headers: { Location: callback.location },
      });
      appendSetCookies(response, workspace.headers.getSetCookie());
      return response;
    }

    const identity = await auth.api.completeIdentityCheck({
      body: { search },
      headers: req.headers,
      returnHeaders: true,
    });
    if (identity.response.handled) {
      const { outcome } = identity.response;
      if (outcome) telemetry.sli.recordIdentityCheck({ result: outcome });
      const response = new Response(null, {
        status: 302,
        headers: { Location: identity.response.location },
      });
      appendSetCookies(response, identity.headers.getSetCookie());
      return response;
    }
  }

  let response: Response;
  try {
    response = await auth.handler(req);
  } catch (error) {
    telemetry.sli.recordSignInCompletion({ outcome: SliOutcome.FAILED, errorType: "other" });
    throw error;
  }
  const location = response.headers.get("Location");
  const redirect = location === null ? undefined : new URL(location, req.url);
  if (redirect && redirect.pathname !== SIGN_IN_ERROR_PATH) {
    telemetry.sli.recordSignInCompletion({ outcome: SliOutcome.SERVED });
  } else {
    recordCallbackFailure(telemetry, redirect?.searchParams.get("error") ?? null);
  }
  return response;
}

/** `error` is the sign-in error page's `error` value; `null` when there is none. */
function recordCallbackFailure({ sli, logger }: AuthTelemetry, error: string | null): void {
  const errorType = signInErrorType(error);
  sli.recordSignInCompletion({ outcome: SliOutcome.FAILED, errorType });
  logger.warn("sign-in callback failed", { [TelemetryAttributes.ERROR_TYPE]: errorType });
}
