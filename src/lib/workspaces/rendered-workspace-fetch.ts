import { RENDERED_WORKSPACE_HEADER, WORKSPACE_CHANGED_HEADER } from "@/core/auth/constants";

/** Dispatched on `window` when the proxy rejects a call rendered for another workspace. */
export const WORKSPACE_CHANGED_EVENT = "studio:workspace-changed";

/** Next's server action request header. */
const ACTION_HEADER = "next-action";

let renderedWorkspaceId: string | null = null;
let installed = false;

/** The workspace the page was rendered for; `null` sends no header. */
export function setRenderedWorkspace(workspaceId: string | null): void {
  renderedWorkspaceId = workspaceId;
}

/**
 * Wraps `window.fetch`, once, so server action and `/api/` calls carry
 * {@link RENDERED_WORKSPACE_HEADER}; page and RSC requests are left alone.
 * - Dispatches {@link WORKSPACE_CHANGED_EVENT} when the proxy rejects one; the caller still gets
 *   the `409`.
 */
export function installRenderedWorkspaceFetch(): void {
  if (installed) return;
  installed = true;
  const original = window.fetch.bind(window);
  window.fetch = async (input, init) => {
    const workspaceId = renderedWorkspaceId;
    if (!workspaceId) return original(input, init);
    const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : {}));
    if (!headers.has(ACTION_HEADER) && !isApiCall(input)) return original(input, init);
    headers.set(RENDERED_WORKSPACE_HEADER, workspaceId);
    const response = await original(input, { ...init, headers });
    if (response.status === 409 && response.headers.has(WORKSPACE_CHANGED_HEADER)) {
      window.dispatchEvent(new Event(WORKSPACE_CHANGED_EVENT));
    }
    return response;
  };
}

function isApiCall(input: RequestInfo | URL): boolean {
  const url = new URL(
    input instanceof Request ? input.url : input.toString(),
    window.location.href,
  );
  return url.origin === window.location.origin && url.pathname.startsWith("/api/");
}
