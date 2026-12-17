import "server-only";

import { headers } from "next/headers";
import {
  consoleUrl,
  LINKED_WORKSPACE_HEADER,
  type Workspace,
  type WorkspaceListError,
} from "@/core/auth";
import type { Driver } from "@/core/driver";
import { ok, type Result } from "@/lib/result";

export interface WorkspaceList {
  workspaces: Workspace[];
  /** The workspace the page's path names, when it is listed and issuable; else `null`. */
  activeId: string | null;
  consoleUrl: string;
  /** The workspace the page's path names; `available` when it is listed and issuable. */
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
  const available =
    linkedId !== null && listed.data.some(({ id, issuable }) => id === linkedId && issuable);
  const linked = linkedId ? { id: linkedId, available } : null;
  return ok({
    workspaces: listed.data,
    activeId: available ? linkedId : null,
    consoleUrl: consoleUrl(auth.oauth.issuer),
    linked,
  });
}
