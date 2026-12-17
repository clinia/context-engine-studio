/** The organization and workspace a page belongs to: the first two segments of its path. */
export type Scope = { org: string; workspace: string };

export type PatientPage = "ingestions" | "resolutions" | `chats/${string}`;

/** The Models page's path under its organization. */
export const MODELS_PATH = "/models";

/** The second path segment that workspace paths start with, as in the console. */
export const WORKSPACES_SEGMENT = "workspaces";

export const HELP_URL = "https://docs.clinia.com/studio";

export function isUnderPath(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

/**
 * First path segments that are not an organization: routes at the root, Next's internals, static
 * assets, and the unscoped `/models`, `/patients` and `/settings` paths, which redirect.
 */
export const RESERVED_FIRST_SEGMENTS: readonly string[] = [
  ".well-known",
  "_next",
  "api",
  "auth",
  "healthz",
  "livez",
  "onboarding",
  "fonts",
  "favicon",
  "favicon.ico",
  "site.webmanifest",
  "icon.svg",
  "apple-icon.png",
  "models",
  "patients",
  "settings",
];

/** Second path segments under an organization that are not a workspace id in `/<org>/<ws>/…`. */
export const RESERVED_SECOND_SEGMENTS: readonly string[] = [WORKSPACES_SEGMENT, "models"];

/** `/<org>`, which redirects to the organization's workspaces. */
export function orgHref(org: string): string {
  return `/${encodeURIComponent(org)}`;
}

/** The organization's page, `/<org>/workspaces`, listing its workspaces. */
export function orgWorkspacesHref(org: string): string {
  return `${orgHref(org)}/${WORKSPACES_SEGMENT}`;
}

/** `/<org>/workspaces/<workspace>` followed by `path`, which starts with `/` when given. */
export function scopeHref(scope: Scope, path = ""): string {
  return `${orgHref(scope.org)}/${WORKSPACES_SEGMENT}/${encodeURIComponent(scope.workspace)}${path}`;
}

export function patientsHref(scope: Scope): string {
  return scopeHref(scope, "/patients");
}

export function patientHref(scope: Scope, registryKey: string, page?: PatientPage): string {
  const base = `/patients/${encodeURIComponent(registryKey)}`;
  return scopeHref(scope, page ? `${base}/${page}` : base);
}

/** Patient page segments still arriving as `chat` or `resolution`, mapped to their paths. */
const RENAMED_PATIENT_PAGES: Record<string, string> = { chat: "chats", resolution: "resolutions" };

/**
 * Maps `/patients/<id>/chat/…` to `…/chats/…` and `/patients/<id>/resolution` to `…/resolutions`;
 * `null` for any other `rest`.
 */
export function renamePatientPage(rest: string): string | null {
  const match = /^(\/patients\/[^/]+\/)(chat|resolution)(\/.*)?$/.exec(rest);
  return match ? `${match[1]}${RENAMED_PATIENT_PAGES[match[2]]}${match[3] ?? ""}` : null;
}

/** The organization's Models page; its data is the same for every organization. */
export function modelsHref(org: string): string {
  return `${orgHref(org)}${MODELS_PATH}`;
}

/**
 * Splits `/<org>/workspaces/<workspace>/…` into its scope and the rest, `""` or starting with `/`.
 * - `null` for any other shape, or when the organization is reserved or starts with a `.`.
 */
export function parseScopedPath(pathname: string): { scope: Scope; rest: string } | null {
  const match = /^\/([^/]+)\/workspaces\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return null;
  const [, rawOrg, rawWorkspace, rest = ""] = match;
  const org = parseOrgSegment(rawOrg);
  const workspace = decodeSegment(rawWorkspace);
  if (org === undefined || workspace === undefined) return null;
  return { scope: { org, workspace }, rest: rest === "/" ? "" : rest };
}

/**
 * Splits an organization-level pathname, `/<org>`, `/<org>/workspaces` or `/<org>/models/…`, into
 * its organization and the rest. `null` for a workspace path or any other shape.
 */
export function parseOrgPath(pathname: string): { org: string; rest: string } | null {
  const match = /^\/([^/]+)(\/workspaces|\/models(?:\/.*)?)?\/?$/.exec(pathname);
  if (!match) return null;
  const org = parseOrgSegment(match[1]);
  return org === undefined ? null : { org, rest: match[2] ?? "" };
}

/** A first path segment, decoded, when it can be an organization; else `undefined`. */
function parseOrgSegment(segment: string): string | undefined {
  const org = decodeSegment(segment);
  if (org === undefined || org.includes(".") || RESERVED_FIRST_SEGMENTS.includes(org)) {
    return undefined;
  }
  return org;
}

/**
 * The path a `next` search param asks to open in the picked workspace; `""` when it is missing or
 * unsafe: not a relative path, an organization or workspace path, or one carrying a scheme or a
 * backslash.
 */
export function continuePath(next: string | undefined): string {
  if (!next || next === "/" || !next.startsWith("/") || next.startsWith("//")) return "";
  if (next.includes("\\") || next.includes("://")) return "";
  const pathname = next.split(/[?#]/)[0];
  return parseScopedPath(pathname) || parseOrgPath(pathname) ? "" : next;
}

/** A path segment, percent-decoded; `undefined` when its encoding is malformed. */
export function decodeSegment(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}

/** A workspace a path can open: issuable, under an organization slug a path can start with. */
export function isLinkable(workspace: { issuable: boolean; org: { slug: string } }): boolean {
  const { slug } = workspace.org;
  return (
    workspace.issuable &&
    slug !== "" &&
    !slug.includes(".") &&
    !RESERVED_FIRST_SEGMENTS.includes(slug)
  );
}

/** Why the selection page was opened from a workspace URL; one toast message each. */
export const UNAVAILABLE_CAUSES = [
  "not_found",
  "org_not_found",
  "inactive",
  "not_issuable",
  "refused",
  "sign_in_failed",
  "forbidden",
] as const;

export type UnavailableCause = (typeof UNAVAILABLE_CAUSES)[number];

/** Search param of the selection page naming why a workspace could not be opened. */
export const UNAVAILABLE_PARAM = "unavailable";

/** Search param of the selection page holding the path to open in the picked workspace. */
export const NEXT_PARAM = "next";

/** The workspace selection page, `/`, with an optional cause and a path to continue to. */
export function selectionHref(options: { cause?: UnavailableCause; next?: string } = {}): string {
  const search = new URLSearchParams();
  if (options.cause) search.set(UNAVAILABLE_PARAM, options.cause);
  if (options.next) search.set(NEXT_PARAM, options.next);
  return search.size > 0 ? `/?${search}` : "/";
}

/** `href` with `?next=`, when `next` is a path the selection page can continue to. */
export function withNext(href: string, next: string | null | undefined): string {
  const path = continuePath(next ?? undefined);
  return path ? `${href}?${new URLSearchParams([[NEXT_PARAM, path]])}` : href;
}

/** The chat API of a patient, under its scope. */
export function patientChatHref(scope: Scope, registryKey: string): string {
  return scopeHref(scope, `/api/patients/${encodeURIComponent(registryKey)}/chat`);
}

/** Whether the path shows the workspace selection page: `/` or an organization's workspaces page. */
export function isSelectionPath(pathname: string): boolean {
  return pathname === "/" || parseOrgPath(pathname)?.rest === "/workspaces";
}
