import { NextResponse, type NextRequest } from "next/server";
import { PREFETCH_HEADER } from "@/core/auth/constants";
import { isPageRequest } from "@/core/auth/login-token";
import {
  decodeSegment,
  isUnderPath,
  MODELS_PATH,
  modelsHref,
  parseOrgPath,
  parseScopedPath,
  renamePatientPage,
  RESERVED_SECOND_SEGMENTS,
  type Scope,
  scopeHref,
  UNAVAILABLE_PARAM,
  type UnavailableCause,
} from "@/lib/routes";

/** The search param Next adds to a client navigation's request; the proxy sees it as sent. */
const RSC_PARAM = "_rsc";

/** A prefetch by Next's router. */
export function isPrefetch(request: NextRequest): boolean {
  return request.headers.has(PREFETCH_HEADER);
}

/** A page load the proxy may redirect: a page request, but not a prefetch. */
export function isRedirectablePage(request: NextRequest): boolean {
  return isPageRequest(request) && !isPrefetch(request);
}

/** The request's search params, without the one Next adds to a client navigation. */
export function pageSearchParams(request: NextRequest): URLSearchParams {
  const search = new URLSearchParams(request.nextUrl.searchParams);
  search.delete(RSC_PARAM);
  return search;
}

/** The request's path and search, as a page links to it. */
export function pagePath(request: NextRequest): string {
  return `${request.nextUrl.pathname}${searchString(pageSearchParams(request))}`;
}

/** `?` and `search`; empty when `search` is. */
export function searchString(search: URLSearchParams): string {
  return search.size > 0 ? `?${search}` : "";
}

/**
 * What a page path opens; `undefined` for any other path.
 * - `root`: `/`. `legacy`: `/patients/**`. `legacyModels`: `/models`, `/settings/models`.
 * - `org`: `/<org>`, its workspaces with `rest` `/workspaces`, or its Models under `/models`.
 * - `workspace`: `/<org>/workspaces/<ws>/**`, but its `/models`.
 * - `moved`: `/<org>/<ws>/**`, a workspace's `/models`, or a patient page at `chat/…` or `resolution`
 *   (see {@link renamePatientPage}), with its canonical path in `to`.
 * - A `legacy` path's `rest` already carries a patient page's current name.
 */
export type PagePath =
  | { kind: "root" }
  | { kind: "legacy"; rest: string }
  | { kind: "legacyModels" }
  | { kind: "org"; org: string; rest: string }
  | { kind: "workspace"; scope: Scope; rest: string }
  | { kind: "moved"; to: string };

export function classifyPath(pathname: string): PagePath | undefined {
  if (pathname === "/") return { kind: "root" };
  if (pathname === "/models" || pathname === "/settings/models") return { kind: "legacyModels" };
  if (isUnderPath(pathname, "/patients")) {
    return { kind: "legacy", rest: renamePatientPage(pathname) ?? pathname };
  }
  const scoped = parseScopedPath(pathname);
  if (scoped) {
    const { scope, rest } = scoped;
    if (isUnderPath(rest, MODELS_PATH)) return { kind: "moved", to: modelsHref(scope.org) };
    const renamed = renamePatientPage(rest);
    if (renamed !== null) return { kind: "moved", to: scopeHref(scope, renamed) };
    return { kind: "workspace", scope, rest };
  }
  const org = parseOrgPath(pathname);
  if (org) return { kind: "org", ...org };
  const match = /^\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname);
  const owner = match && parseOrgPath(`/${match[1]}`);
  const workspace = match && decodeSegment(match[2]);
  if (!owner || workspace === undefined || workspace === null) return undefined;
  if (RESERVED_SECOND_SEGMENTS.includes(workspace)) return undefined;
  const rest = renamePatientPage(match[3] ?? "") ?? match[3] ?? "";
  if (isUnderPath(rest, MODELS_PATH)) return { kind: "moved", to: modelsHref(owner.org) };
  return { kind: "moved", to: scopeHref({ org: owner.org, workspace }, rest === "/" ? "" : rest) };
}

/** The request's URL with path `pathname`; keeps the page's search unless given. */
export function pageUrl(
  request: NextRequest,
  pathname: string,
  search: string = searchString(pageSearchParams(request)),
): URL {
  const url = new URL(request.nextUrl.href);
  url.pathname = pathname;
  url.search = search;
  return url;
}

/** The request's URL with the path `rest` under `scope`; keeps the page's search unless given. */
export function scopedUrl(request: NextRequest, scope: Scope, rest: string, search?: string): URL {
  return pageUrl(request, scopeHref(scope, rest), search);
}

/**
 * A page's redirect with sign-in off, which opens one scope; `undefined` to go on.
 * - `/`, `/<org>`, `/<org>/workspaces` and `/patients/**` open that page under `scope`; `/models`
 *   its organization's.
 * - A `moved` path goes to its `to`.
 * - Another organization or workspace goes to `scope`'s home with `org_not_found` or `not_found`.
 * - Calls `resolve` only for a page that may need a redirect.
 */
export async function redirectToResolvedScope(
  request: NextRequest,
  resolve: () => Promise<Scope>,
): Promise<NextResponse | undefined> {
  if (!isRedirectablePage(request)) return undefined;
  const path = classifyPath(request.nextUrl.pathname);
  if (!path) return undefined;
  if (path.kind === "moved") return NextResponse.redirect(pageUrl(request, path.to));

  const scope = await resolve();
  const unavailable = (cause: UnavailableCause) =>
    NextResponse.redirect(
      scopedUrl(
        request,
        scope,
        "",
        searchString(new URLSearchParams([[UNAVAILABLE_PARAM, cause]])),
      ),
    );
  switch (path.kind) {
    case "root":
      return NextResponse.redirect(scopedUrl(request, scope, ""));
    case "legacy":
      return NextResponse.redirect(scopedUrl(request, scope, path.rest));
    case "legacyModels":
      return NextResponse.redirect(pageUrl(request, modelsHref(scope.org)));
    case "org":
      if (path.org !== scope.org) return unavailable("org_not_found");
      return isUnderPath(path.rest, MODELS_PATH)
        ? undefined
        : NextResponse.redirect(scopedUrl(request, scope, ""));
    case "workspace":
      if (path.scope.workspace !== scope.workspace) return unavailable("not_found");
      if (path.scope.org !== scope.org) {
        return NextResponse.redirect(scopedUrl(request, scope, path.rest));
      }
      return undefined;
  }
}
