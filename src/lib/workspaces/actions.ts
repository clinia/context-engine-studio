"use server";

import { defineAction } from "@/core/request-scope";
import { readWorkspaceList } from "./list";

export type { WorkspaceList, WorkspaceListResult } from "./list";

/** The workspaces the signed-in user can open; `null` when sign-in is disabled. */
export const listWorkspaces = defineAction(readWorkspaceList);
