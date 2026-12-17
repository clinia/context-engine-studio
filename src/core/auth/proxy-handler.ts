import { applySetCookies } from "better-auth/cookies";
import { NextResponse, type NextRequest } from "next/server";
import { TelemetryAttributes } from "@/core/observability/attributes";
import {
  classifyPath,
  isPrefetch,
  pagePath,
  pageUrl,
  pageSearchParams,
  scopedUrl,
  searchString,
} from "@/core/scope-resolution/scope-redirect";
import { errorMessage } from "@/lib/result";
import {
  continuePath,
  isLinkable,
  isUnderPath,
  modelsHref,
  NEXT_PARAM,
  parseScopedPath,
  type Scope,
  scopeHref,
  selectionHref,
  type UnavailableCause,
  UNAVAILABLE_PARAM,
} from "@/lib/routes";
import type { Auth } from "./auth";
import {
  appendSetCookies,
  COOKIE_PREFIX,
  LINKED_WORKSPACE_HEADER,
  RENDERED_WORKSPACE_HEADER,
  SESSION_UNCONFIRMED_HEADER,
  WORKSPACE_CHANGED_HEADER,
  WORKSPACE_PARAM,
  WORKSPACE_TOKEN_COOKIE,
} from "./constants";
import {
  type EnsuredWorkspaceToken,
  type EnsureWorkspaceTokenError,
  ensureWorkspaceToken,
} from "./ensure-workspace-token";
import { gate, redirectToSignIn } from "./gate";
import { isPageRequest, refreshLoginToken } from "./login-token";
import type { AuthTelemetry } from "./telemetry";
import type { Workspace, WorkspaceDirectory } from "./workspaces";

const WORKSPACE_CHANGED_MESSAGE =
  "The workspace changed in another tab. Reload the page to continue.";
const SESSION_UNCONFIRMED_MESSAGE =
  "Studio needs to confirm you are still signed in. Reload the page to continue.";

/** A leftover selected-workspace cookie; expired when a request carries it. */
const SELECTED_WORKSPACE_COOKIE = `${COOKIE_PREFIX}.workspace`;

/**
 * The proxy with sign-in on: refreshes the login token, and under `/<org>/workspaces/<ws>` puts
 * the workspace in {@link LINKED_WORKSPACE_HEADER} and a fresh token for it only.
 * - Only a page load is redirected: to its canonical path, to authorize, to sign-in, or to the
 *   selection page with the cause; `/` only with `?workspace=`, and gets no workspace token.
 * - A page load also confirms the user at the identity provider when the last check is older than 5
 *   minutes, before a workspace token is minted. Any other request gets `401` when the user was
 *   last confirmed more than an hour ago.
 * - A call naming another workspace in {@link RENDERED_WORKSPACE_HEADER} than its path gets `409`.
 */
export async function handleProxyRequest(
  auth: Pick<Auth, "api" | "options" | "$context">,
  directory: WorkspaceDirectory,
  request: NextRequest,
  telemetry: AuthTelemetry,
): Promise<NextResponse> {
  const signIn = gate(request);
  if (signIn) return signIn;

  const scoped = parseScopedPath(request.nextUrl.pathname);
  const page = isPageRequest(request) && !(scoped && isUnderPath(scoped.rest, "/api"));
  // A prefetch cannot follow a redirect to another origin, and would replace the authorize cookie
  // of a navigation in progress.
  const redirectable = page && !isPrefetch(request);
  if (!redirectable && (await identityStale(auth, request, telemetry))) {
    return new NextResponse(SESSION_UNCONFIRMED_MESSAGE, {
      status: 401,
      // Next's server action client reads a `text/plain` body, matched exactly, as the error.
      headers: { "content-type": "text/plain", [SESSION_UNCONFIRMED_HEADER]: "1" },
    });
  }

  const headers = new Headers(request.headers);
  headers.delete(LINKED_WORKSPACE_HEADER);
  const scope = scoped?.scope;
  if (scope) headers.set(LINKED_WORKSPACE_HEADER, scope.workspace);

  // Before the login token's cookies are applied, which keep one value per name.
  const rootToken = scope ? await dropRootToken(auth, headers) : [];
  const setCookies = await refreshLoginToken(auth, request, telemetry);
  applySetCookies(headers, setCookies);
  setCookies.push(...rootToken);
  if (request.cookies.has(SELECTED_WORKSPACE_COOKIE)) {
    const secure = auth.options.advanced?.useSecureCookies === true ? "; Secure" : "";
    setCookies.push(
      `${SELECTED_WORKSPACE_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
    );
  }

  if (redirectable) {
    // Before a workspace token is minted, so a user the console no longer has never mints one.
    const identity = await checkIdentity(auth, request, headers, telemetry);
    if (identity) {
      appendSetCookies(identity, setCookies);
      return identity;
    }
    const redirect = await redirectToCanonicalScope(directory, headers, request);
    if (redirect) {
      appendSetCookies(redirect, setCookies);
      return redirect;
    }
  }
  if (!scope) return forward(headers, setCookies);

  const rendered = page ? null : request.headers.get(RENDERED_WORKSPACE_HEADER);
  if (rendered && rendered !== scope.workspace) {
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

  const path = rawScopePath(request.nextUrl.pathname);
  const ensured = await ensureWorkspaceToken(auth, directory, headers, scope, path, {
    logger: telemetry.logger,
    sli: telemetry.sli,
  });
  setCookies.push(...ensured.setCookies);
  if (!ensured.ok) {
    const authorized = redirectable
      ? await authorizeWorkspace(auth, request, ensured, path, telemetry)
      : undefined;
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
    const cause = authorized ? "sign_in_failed" : tokenFailureCause(ensured.error);
    if (redirectable && cause) {
      const redirect = NextResponse.redirect(new URL(selectionHref({ cause }), request.url));
      appendSetCookies(redirect, setCookies);
      return redirect;
    }
  }
  return forward(ensured.headers, setCookies);
}

function forward(headers: Headers, setCookies: readonly string[]): NextResponse {
  const response = NextResponse.next({ request: { headers } });
  appendSetCookies(response, setCookies);
  return response;
}

/** The selection page's cause for a token a scoped page could not get; `undefined` to render it. */
function tokenFailureCause(error: EnsureWorkspaceTokenError): UnavailableCause | undefined {
  switch (error) {
    case "workspace_forbidden":
      return "refused";
    case "workspace_not_found":
      return "not_found";
    case "token_unavailable":
    case "authorization_required":
      return "sign_in_failed";
    default:
      return undefined;
  }
}

/**
 * A page's redirect to its canonical path or to `/`; `undefined` to go on, as when the list fails.
 * - `/patients/**` keeps its path in `next`; `/?workspace=<id>` opens it at its `next` path.
 * - An organization none of the user's workspaces is in: `org_not_found`.
 * - A workspace that cannot be opened: `not_found`, `inactive` or `not_issuable`.
 * - A workspace path encoded another way: the canonical encoding, which the token cookie uses.
 */
async function redirectToCanonicalScope(
  directory: WorkspaceDirectory,
  headers: Headers,
  request: NextRequest,
): Promise<NextResponse | undefined> {
  const { pathname, searchParams } = request.nextUrl;
  const param = searchParams.get(WORKSPACE_PARAM) || null;
  const path = classifyPath(pathname);
  if (!path) return undefined;
  const search = pageSearchParams(request);
  search.delete(WORKSPACE_PARAM);
  const kept = searchString(search);
  const selection = (options: Parameters<typeof selectionHref>[0]) =>
    NextResponse.redirect(new URL(selectionHref(options), request.url));
  if (path.kind === "moved") return NextResponse.redirect(pageUrl(request, path.to, kept));
  if (!param) {
    if (path.kind === "root") return undefined;
    if (path.kind === "legacy") return selection({ next: `${path.rest}${kept}` });
  }

  const listed = await directory.list(headers);
  if (!listed.ok) return undefined;
  if (!param && path.kind === "legacyModels") {
    const orgs = new Set(listed.data.map(({ org }) => org.slug).filter(isOrgSlug));
    const [org] = orgs;
    return orgs.size === 1
      ? NextResponse.redirect(pageUrl(request, modelsHref(org), kept))
      : selection({});
  }
  if (!param && path.kind === "org") {
    const known = listed.data.some((workspace) => workspace.org.slug === path.org);
    return known ? undefined : selection({ cause: "org_not_found" });
  }

  const scoped = path.kind === "workspace" ? path : undefined;
  const linked = param ?? scoped?.scope.workspace;
  if (!linked) return undefined;
  const workspace = listed.data.find(({ id }) => id === linked);
  const cause = workspace ? unopenableCause(workspace) : "not_found";
  if (!workspace || cause) return selection({ cause });
  if (
    !searchParams.has(WORKSPACE_PARAM) &&
    scoped?.scope.org === workspace.org.slug &&
    rawScopePath(pathname) === scopeHref(scoped.scope)
  ) {
    return undefined;
  }
  if (path.kind === "root") {
    const next = continuePath(searchParams.get(NEXT_PARAM) ?? undefined);
    const url = new URL(scopeHref(scopeOf(workspace), next), request.url);
    search.delete(NEXT_PARAM);
    search.delete(UNAVAILABLE_PARAM);
    for (const [key, value] of search) url.searchParams.append(key, value);
    return NextResponse.redirect(url);
  }
  const rest = path.kind === "workspace" || path.kind === "legacy" ? path.rest : "";
  return NextResponse.redirect(scopedUrl(request, scopeOf(workspace), rest, kept));
}

/**
 * Keeps only the first workspace token cookie in `headers` when the request carries several, and
 * expires the one at `/`.
 * - Browsers send the cookie on the longest path first; the auth cookie parser keeps the last.
 */
async function dropRootToken(auth: Pick<Auth, "$context">, headers: Headers): Promise<string[]> {
  const { name, attributes } = (await auth.$context).createAuthCookie(WORKSPACE_TOKEN_COOKIE);
  const pairs = (headers.get("cookie") ?? "")
    .split(";")
    .map((pair) => pair.trim())
    .filter(Boolean);
  const isToken = (pair: string) => pair.startsWith(`${name}=`);
  const first = pairs.findIndex(isToken);
  if (pairs.findLastIndex(isToken) === first) return [];
  headers.set("cookie", pairs.filter((pair, i) => i === first || !isToken(pair)).join("; "));
  const secure = attributes.secure ? "; Secure" : "";
  return [`${name}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secure}`];
}

/** The `/<org>/workspaces/<ws>` prefix of a workspace path, encoded as the browser sent it. */
function rawScopePath(pathname: string): string {
  return /^\/[^/]+\/workspaces\/[^/]+/.exec(pathname)?.[0] ?? pathname;
}

/** An organization slug a path can start with. */
function isOrgSlug(slug: string): boolean {
  return isLinkable({ issuable: true, org: { slug } });
}

/** Why a listed workspace cannot be opened; `undefined` when it can. */
function unopenableCause(workspace: Workspace): UnavailableCause | undefined {
  if (!isOrgSlug(workspace.org.slug)) return "not_found";
  if (workspace.status !== "active") return "inactive";
  if (!workspace.issuable) return "not_issuable";
  return undefined;
}

function scopeOf(workspace: Workspace): Scope {
  return { org: workspace.org.slug, workspace: workspace.id };
}

/** Whether the user was last confirmed too long ago for a call; `false` when that cannot be read. */
async function identityStale(
  auth: Pick<Auth, "api">,
  request: NextRequest,
  { logger }: AuthTelemetry,
): Promise<boolean> {
  try {
    return await auth.api.identityStale({ headers: request.headers });
  } catch (error) {
    logger.warn("identity check unavailable", {
      [TelemetryAttributes.ERROR_MESSAGE]: errorMessage(error),
    });
    return false;
  }
}

/**
 * The redirect to the identity provider that confirms the signed-in user is still the one it has;
 * `undefined` when the last check is recent, or when the check cannot start now: the page then
 * loads, and the next one tries again.
 */
async function checkIdentity(
  auth: Pick<Auth, "api">,
  request: NextRequest,
  headers: Headers,
  { logger, sli }: AuthTelemetry,
): Promise<NextResponse | undefined> {
  try {
    if (!(await auth.api.identityCheckDue({ headers }))) return undefined;
    const started = await auth.api.authorizeIdentity({
      body: { returnTo: pagePath(request) },
      headers,
      returnHeaders: true,
    });
    if (!started.response.ok) {
      sli.recordIdentityCheck({ result: "unavailable" });
      logger.warn("identity check unavailable", {
        [TelemetryAttributes.ERROR_MESSAGE]: started.response.reason,
      });
      return undefined;
    }
    const redirect = NextResponse.redirect(started.response.url);
    appendSetCookies(redirect, started.headers.getSetCookie());
    return redirect;
  } catch (error) {
    sli.recordIdentityCheck({ result: "unavailable" });
    logger.warn("identity check unavailable", {
      [TelemetryAttributes.ERROR_MESSAGE]: errorMessage(error),
    });
    return undefined;
  }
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
  path: string,
  { logger }: AuthTelemetry,
): Promise<NextResponse | string[] | undefined> {
  if (!ensured.authorize) return undefined;
  try {
    const started = await auth.api.authorizeWorkspaces({
      body: {
        ...ensured.authorize,
        returnTo: pagePath(request),
        path,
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
