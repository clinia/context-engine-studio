"use server";

import { cookies, headers } from "next/headers";
import {
  activeWorkspace,
  WORKSPACE_COOKIE,
  WORKSPACE_COOKIE_ATTRIBUTES,
  type WorkspaceListError,
} from "@/core/auth";
import type { Driver } from "@/core/driver";
import { SliOutcome } from "@/core/observability/metrics";
import { defineAction } from "@/core/request-scope";
import { err, ok, type Result } from "@/lib/result";
import { readWorkspaceList } from "./list";

export type { WorkspaceList, WorkspaceListResult } from "./list";

/** The workspaces the signed-in user can open; `null` when sign-in is disabled. */
export const listWorkspaces = defineAction(readWorkspaceList);

type SelectWorkspaceResult = Result<void, WorkspaceListError | "workspace_not_found">;

/**
 * Remembers `workspaceId` as the user's workspace; it must be listed and issuable. The proxy mints
 * its token on the next request.
 */
export const selectWorkspace = defineAction(
  async (driver, workspaceId: string): Promise<SelectWorkspaceResult> => {
    const { sli } = driver.getMetrics();
    let result: SelectWorkspaceResult;
    try {
      result = await rememberWorkspace(driver, workspaceId);
    } catch (error) {
      sli.recordWorkspaceSwitch({ outcome: SliOutcome.FAILED, errorType: "other" });
      throw error;
    }
    if (result.ok) {
      sli.recordWorkspaceSwitch({ outcome: SliOutcome.SERVED, tenantId: workspaceId });
    } else if (result.error === "workspace_not_found" || result.error === "unauthenticated") {
      sli.recordWorkspaceSwitch({ outcome: SliOutcome.SERVED });
    } else {
      sli.recordWorkspaceSwitch({ outcome: SliOutcome.FAILED, errorType: result.error });
    }
    return result;
  },
);

async function rememberWorkspace(
  driver: Driver,
  workspaceId: string,
): Promise<SelectWorkspaceResult> {
  const directory = driver.getWorkspaceDirectory();
  const { auth: authConfig } = driver.getConfig();
  if (!directory || !authConfig.enabled) return err("workspace_not_found");
  const listed = await directory.list(await headers());
  if (!listed.ok) return listed;
  if (activeWorkspace(listed.data, workspaceId)?.id !== workspaceId) {
    return err("workspace_not_found");
  }
  (await cookies()).set(WORKSPACE_COOKIE, workspaceId, {
    ...WORKSPACE_COOKIE_ATTRIBUTES,
    secure: new URL(authConfig.baseUrl).protocol === "https:",
  });
  return ok(undefined);
}
