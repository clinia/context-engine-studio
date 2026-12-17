import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";

import { WorkspaceSelection } from "@/components/workspace-selection";
import { getDriver } from "@/core/driver";
import { decodeSegment, NEXT_PARAM, selectionHref } from "@/lib/routes";
import { readWorkspaceList } from "@/lib/workspaces/list";

/**
 * An organization's workspaces page: the selection page, with the organization in the sidebar.
 * - Redirects to the selection page when the user has no workspace in the organization.
 * - Not found with sign-in off: the proxy sends the page to the one workspace instead.
 */
export default async function OrgWorkspacesPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // First, so a build never creates the driver.
  await headers();
  const [listed, { org: segment }, search] = await Promise.all([
    readWorkspaceList(getDriver()),
    params,
    searchParams,
  ]);
  const next = typeof search[NEXT_PARAM] === "string" ? search[NEXT_PARAM] : undefined;
  if (!listed.ok) return <WorkspaceSelection list={listed} next={next} />;
  if (!listed.data) notFound();
  const org = decodeSegment(segment);
  if (!listed.data.workspaces.some((workspace) => workspace.org.slug === org)) {
    redirect(selectionHref({ cause: "org_not_found", next }));
  }
  return <WorkspaceSelection list={{ ok: true, data: listed.data }} next={next} />;
}
