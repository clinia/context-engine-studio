import "server-only";

import * as React from "react";
import { headers } from "next/headers";

import { WorkspaceProvider } from "@/components/workspace-provider";
import { getDriver } from "@/core/driver";
import { readWorkspaceList } from "@/lib/workspaces/list";

/**
 * Reads the user's workspaces while the request renders, for {@link WorkspaceProvider}.
 * - Expects the proxy to have refreshed an expired login token: a server component cannot write
 *   the refreshed cookie.
 */
export async function WorkspaceGate({ children }: { children: React.ReactNode }) {
  // Before getDriver(): makes this request-time only, so a build never creates the driver.
  await headers();
  const listed = await readWorkspaceList(getDriver());
  return <WorkspaceProvider initial={listed}>{children}</WorkspaceProvider>;
}
