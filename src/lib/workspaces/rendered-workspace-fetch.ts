import {
  RENDERED_WORKSPACE_HEADER,
  SESSION_UNCONFIRMED_HEADER,
  WORKSPACE_CHANGED_HEADER,
} from "@/core/auth/constants";
import { parseScopedPath } from "@/lib/routes";

/** Dispatched on `window` when the proxy rejects a call rendered for another workspace. */
export const WORKSPACE_CHANGED_EVENT = "studio:workspace-changed";

/** Dispatched on `window` when the proxy refuses a call until the page is reloaded. */
export const SESSION_UNCONFIRMED_EVENT = "studio:session-unconfirmed";

/** Next's server action request header. */
const ACTION_HEADER = "next-action";

let renderedWorkspaceId: string | null = null;
let installed = false;

/** The workspace the page was rendered for; `null` sends no header. */
export function setRenderedWorkspace(workspaceId: string | null): void {
  renderedWorkspaceId = workspaceId;
}

/**
 * Wraps `window.fetch`, once, so server action calls and same-origin calls under a workspace's
 * `/api/` carry {@link RENDERED_WORKSPACE_HEADER}; page and RSC requests are left alone.
 * - Dispatches {@link WORKSPACE_CHANGED_EVENT} when the proxy rejects one, and
 *   {@link SESSION_UNCONFIRMED_EVENT} when it refuses one, with or without a rendered workspace;
 *   the caller still gets the response.
 */
export function installRenderedWorkspaceFetch(): void {
  if (installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const workspaceId = renderedWorkspaceId;
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
    if (!headers.has(ACTION_HEADER) && !isApiCall(input)) return original(input, init);
    if (workspaceId) headers.set(RENDERED_WORKSPACE_HEADER, workspaceId);
    const response = await original(input, workspaceId ? { ...init, headers } : init);
    if (response.status === 409 && response.headers.has(WORKSPACE_CHANGED_HEADER)) {
      window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
    }
    if (response.status === 401 && response.headers.has(SESSION_UNCONFIRMED_HEADER)) {
      window.dispatchEvent(new Event(SESSION_UNCONFIRMED_EVENT));
    }
    return response;
  };
}

function isApiCall(input: RequestInfo | URL): boolean {
  const url = new URL(
    input instanceof Request ? input.url : input.toString(),
    window.location.href,
  );
  return (
    url.origin === window.location.origin &&
    (parseScopedPath(url.pathname)?.rest.startsWith("/api/") ?? false)
  );
}
