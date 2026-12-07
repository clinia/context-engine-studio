/** Where better-auth's routes are mounted. */
export const AUTH_BASE_PATH = "/auth";

/** The Clinia identity provider's id in better-auth; the callback is `<base path>/callback/<id>`. */
export const PROVIDER_ID = "clinia";

/** Prefixes every auth cookie name. */
export const COOKIE_PREFIX = "studio";

/** Starts sign-in; takes an optional `returnTo` path. */
export const SIGN_IN_PATH = "/auth/sign-in";

/** Holds the id of the workspace the user selected. */
export const WORKSPACE_COOKIE = `${COOKIE_PREFIX}.workspace`;

/** {@link WORKSPACE_COOKIE}'s attributes, but `secure`, which follows the studio's URL. */
export const WORKSPACE_COOKIE_ATTRIBUTES = {
  httpOnly: true,
  sameSite: "lax",
  path: "/",
  maxAge: 60 * 60 * 24 * 400,
} as const;

/** {@link WORKSPACE_COOKIE}'s attributes, `secure` when better-auth's cookies are. */
export function workspaceCookieAttributes(options: { advanced?: { useSecureCookies?: boolean } }) {
  return { ...WORKSPACE_COOKIE_ATTRIBUTES, secure: options.advanced?.useSecureCookies === true };
}

export function appendSetCookies(response: Response, setCookies: readonly string[]): void {
  for (const setCookie of setCookies) response.headers.append("set-cookie", setCookie);
}

/** Search param of a link that opens a workspace: `?workspace=<id>`. */
export const WORKSPACE_PARAM = "workspace";

/** Carries {@link WORKSPACE_PARAM} from the proxy to server components, which cannot read the URL. */
export const LINKED_WORKSPACE_HEADER = "x-studio-linked-workspace";

export const SIGN_IN_ERROR_PATH = "/auth/sign-in/error";

/**
 * Requested at sign-in. `workspace:read` lets the login token read the workspace list; it is never
 * refreshed with a `resource`.
 */
export const SCOPES = [
  "openid",
  "email",
  "offline_access",
  "workspace:read",
  "read",
  "write",
] as const;

/** Workspace authorization scopes, with the workspace as `resource`. No `openid`: no ID token. */
export const WORKSPACE_SCOPES = ["offline_access", "read", "write"] as const;

/** Relative to the issuer. */
export const OIDC_DISCOVERY_PATH = ".well-known/openid-configuration";

/**
 * Sent by a server action or route handler call: the workspace its page was rendered for. The
 * proxy rejects the call when the request's token is for another workspace.
 */
export const RENDERED_WORKSPACE_HEADER = "x-studio-rendered-workspace";

/** Marks the proxy's `409` for a call whose page was rendered for another workspace. */
export const WORKSPACE_CHANGED_HEADER = "x-studio-workspace-changed";
