import { applySetCookies } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { errorMessage } from "@/lib/result";
import type { Auth } from "./auth";
import {
  appendSetCookies,
  LINKED_WORKSPACE_HEADER,
  RENDERED_WORKSPACE_HEADER,
  WORKSPACE_CHANGED_HEADER,
  WORKSPACE_COOKIE,
  WORKSPACE_PARAM,
  workspaceCookieAttributes,
} from "./constants";
import { type EnsuredWorkspaceToken, ensureWorkspaceToken } from "./ensure-workspace-token";
import { gate, redirectToSignIn } from "./gate";
import { isPageRequest, refreshLoginToken } from "./login-token";
import type { AuthTelemetry } from "./telemetry";
import type { WorkspaceDirectory } from "./workspaces";

/** Set by Next's router on a prefetch. */
const PREFETCH_HEADER = "next-router-prefetch";

const WORKSPACE_CHANGED_MESSAGE =
  "The workspace changed in another tab. Reload the page to continue.";

/**
 * The proxy with sign-in enabled: sends a request without a session to sign-in; otherwise forwards
 * it with a refreshed login token ({@link refreshLoginToken}), the workspace its URL links to in
 * {@link LINKED_WORKSPACE_HEADER}, and a fresh workspace token.
 * - A page gets a token for the linked workspace when it is issuable, else the selected one; a
 *   linked workspace it gets a token for becomes the selected one.
 * - A page, but a prefetch, for a workspace no workspace grant covers is redirected to the
 *   identity provider's authorize endpoint, which comes back to the sign-in callback
 *   (`completeWorkspaceAuthorization`).
 * - A server action or route handler keeps the workspace of the token it carries, and otherwise
 *   gets one from the workspace grant like a page, without a redirect. When it names
 *   the workspace its page was rendered for in {@link RENDERED_WORKSPACE_HEADER} and the token is
 *   for another one, such as after a switch in another tab, it is answered `409` with
 *   {@link WORKSPACE_CHANGED_HEADER} and a `text/plain` message, without reaching the app.
 * - Sends a page to sign-in when the session can no longer be refreshed.
 * - Forwards without a workspace token when the user has no issuable workspace, the workspace was
 *   just refused, the request is not a page and needs a new grant, the identity provider is
 *   unavailable, or the last authorization just failed; engine calls then fail. A token for
 *   another workspace than the one asked for is never forwarded.
 */
export async function handleProxyRequest(
  auth: Pick<Auth, "api" | "options" | "$context">,
  directory: WorkspaceDirectory,
  request: NextRequest,
  telemetry: AuthTelemetry,
): Promise<NextResponse> {
  const signIn = gate(request);
  if (signIn) return signIn;

  const headers = new Headers(request.headers);
  headers.delete(LINKED_WORKSPACE_HEADER);
  const linked = request.nextUrl.searchParams.get(WORKSPACE_PARAM) ?? undefined;
  if (linked) headers.set(LINKED_WORKSPACE_HEADER, linked);

  const setCookies = await refreshLoginToken(auth, request, telemetry);
  applySetCookies(headers, setCookies);

  const page = isPageRequest(request);
  const selected = request.cookies.get(WORKSPACE_COOKIE)?.value;
  const ensured = await ensureWorkspaceToken(auth, directory, headers, [linked, selected], {
    logger: telemetry.logger,
    sli: telemetry.sli,
    keepCurrent: !page,
  });
  setCookies.push(...ensured.setCookies);
  let select: string | undefined;
  if (ensured.ok) {
    if (page && linked && ensured.data.workspaceId === linked && selected !== linked) {
      select = linked;
    }
  } else {
    // A prefetch cannot follow a redirect to another origin, and would replace the authorize cookie
    // of a navigation in progress.
    const prefetch = request.headers.has(PREFETCH_HEADER);
    const authorized =
      page && !prefetch ? await authorizeWorkspace(auth, request, ensured, telemetry) : undefined;
    if (authorized instanceof NextResponse) {
      appendSetCookies(authorized, setCookies);
      return authorized;
    }
    setCookies.push(...(authorized ?? []));
    telemetry.logger.warn("forwarding without a workspace token", {
      [TelemetryAttributes.ERROR_TYPE]: authorized ? "token_unavailable" : ensured.error,
      [TelemetryAttributes.HTTP_REQUEST_METHOD]: request.method,
      [TelemetryAttributes.URL_PATH]: request.nextUrl.pathname,
    });
    if (ensured.error === "unauthenticated" && page) return redirectToSignIn(request);
  }

  const rendered = page ? null : request.headers.get(RENDERED_WORKSPACE_HEADER);
  if (rendered && ensured.ok && ensured.data.workspaceId !== rendered) {
    telemetry.logger.info("rejecting a call rendered for another workspace", {
      [TelemetryAttributes.HTTP_REQUEST_METHOD]: request.method,
      [TelemetryAttributes.URL_PATH]: request.nextUrl.pathname,
    });
    const conflict = new NextResponse(WORKSPACE_CHANGED_MESSAGE, {
      status: 409,
      // Next's server action client reads a `text/plain` body, matched exactly, as the error.
      headers: { "content-type": "text/plain", [WORKSPACE_CHANGED_HEADER]: "1" },
    });
    appendSetCookies(conflict, setCookies);
    return conflict;
  }

  const response = NextResponse.next({ request: { headers: ensured.headers } });
  // Before the appends: setting a cookie rewrites `set-cookie` from the cookies it has parsed.
  if (select) {
    response.cookies.set(WORKSPACE_COOKIE, select, workspaceCookieAttributes(auth.options));
  }
  appendSetCookies(response, setCookies);
  return response;
}

/**
 * The redirect to the identity provider for `ensured.authorize`, back to the requested page.
 * - `undefined` without `ensured.authorize`.
 * - The cookies to send instead, logged at `warn`, when the identity provider is unavailable or
 *   the authorization cannot start now; the page then loads without a token.
 */
async function authorizeWorkspace(
  auth: Pick<Auth, "api">,
  request: NextRequest,
  ensured: EnsuredWorkspaceToken,
  { logger }: AuthTelemetry,
): Promise<NextResponse | string[] | undefined> {
  if (!ensured.authorize) return undefined;
  try {
    const started = await auth.api.authorizeWorkspaces({
      body: {
        ...ensured.authorize,
        returnTo: `${request.nextUrl.pathname}${request.nextUrl.search}`,
      },
      headers: ensured.headers,
      returnHeaders: true,
    });
    if (!started.response.ok) {
      logger.warn("workspace authorization unavailable", {
        [TelemetryAttributes.TENANT_ID]: ensured.authorize.target.workspaceId,
        [TelemetryAttributes.ERROR_MESSAGE]: started.response.reason,
      });
      return started.headers.getSetCookie();
    }
    const redirect = NextResponse.redirect(started.response.url);
    appendSetCookies(redirect, started.headers.getSetCookie());
    return redirect;
  } catch (error) {
    logger.warn("workspace authorization unavailable", {
      [TelemetryAttributes.TENANT_ID]: ensured.authorize.target.workspaceId,
      [TelemetryAttributes.ERROR_MESSAGE]: errorMessage(error),
    });
    return [];
  }
}
