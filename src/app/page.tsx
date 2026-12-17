import { headers } from "next/headers";
import { notFound } from "next/navigation";

import { WorkspaceSelection } from "@/components/workspace-selection";
import { getDriver } from "@/core/driver";
import { NEXT_PARAM } from "@/lib/routes";
import { readWorkspaceList } from "@/lib/workspaces/list";

/**
 * The workspace selection page, with sign-in on.
 * - Not found with sign-in off: the proxy sends `/` to the one workspace instead.
 */
export default async function RootPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // First, so a build never creates the driver.
  await headers();
  const [listed, search] = await Promise.all([readWorkspaceList(getDriver()), searchParams]);
  const next = typeof search[NEXT_PARAM] === "string" ? search[NEXT_PARAM] : undefined;
  if (!listed.ok) return <WorkspaceSelection list={listed} next={next} />;
  if (!listed.data) notFound();
  return <WorkspaceSelection list={{ ok: true, data: listed.data }} next={next} />;
}
