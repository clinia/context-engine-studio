import "server-only";

import { cookies, headers } from "next/headers";
import {
  activeWorkspace,
  consoleUrl,
  LINKED_WORKSPACE_HEADER,
  WORKSPACE_COOKIE,
  type Workspace,
  type WorkspaceListError,
} from "@/core/auth";
import type { Driver } from "@/core/driver";
import { ok, type Result } from "@/lib/result";

export interface WorkspaceList {
  workspaces: Workspace[];
  /**
   * The workspace of the request's token, which the engine calls reach; without one, the linked
   * workspace, else the selected one, else the first issuable one; `null` when none is issuable.
   */
  activeId: string | null;
  consoleUrl: string;
  /** The workspace the page's `?workspace=` names; `available` when it is listed and issuable. */
  linked: { id: string; available: boolean } | null;
}

/** `null` when sign-in is disabled. */
export type WorkspaceListResult = Result<WorkspaceList | null, WorkspaceListError>;

/**
 * The workspaces the request's user can open.
 * - Fails with `unauthenticated` without a session, such as on the sign-in pages.
 */
export async function readWorkspaceList(driver: Driver): Promise<WorkspaceListResult> {
  const directory = driver.getWorkspaceDirectory();
  const { auth } = driver.getConfig();
  if (!directory || !auth.enabled) return ok(null);
  const requestHeaders = await headers();
  const listed = await directory.list(requestHeaders);
  if (!listed.ok) return listed;
  const linkedId = requestHeaders.get(LINKED_WORKSPACE_HEADER);
  const linked = linkedId
    ? { id: linkedId, available: activeWorkspace(listed.data, linkedId)?.id === linkedId }
    : null;
  const token = await driver.getAuth()?.api.readWorkspaceToken({ headers: requestHeaders });
  const selectedId =
    token?.workspaceId ??
    (linked?.available ? linked.id : (await cookies()).get(WORKSPACE_COOKIE)?.value);
  return ok({
    workspaces: listed.data,
    activeId: activeWorkspace(listed.data, selectedId)?.id ?? null,
    consoleUrl: consoleUrl(auth.oauth.issuer),
    linked,
  });
}
