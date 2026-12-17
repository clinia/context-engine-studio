"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { CloudOffIcon } from "@/components/ui/icons/cloud-off";
import { GridViewIcon } from "@/components/ui/icons/grid-view";
import { MoreHorizIcon } from "@/components/ui/icons/more-horiz";
import {
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from "@/components/ui/sidebar";
import { useWorkspaces } from "@/components/workspace-provider";
import { isOpenable } from "@/components/workspace-status";
import {
  continuePath,
  isSelectionPath,
  isUnderPath,
  NEXT_PARAM,
  orgWorkspacesHref,
  patientsHref,
  scopeHref,
  withNext,
} from "@/lib/routes";

/** How many of the organization's workspaces the sidebar lists before "More". */
export const SIDEBAR_WORKSPACE_COUNT = 5;

/**
 * The Workspaces item: the organization's workspace list, with its first workspaces under it.
 * - Names the organization above it, by its slug until the list has its name.
 * - Without `org`, links to the selection page, and names and lists none.
 * - On the selection page, its links keep the page's `?next=`.
 */
export function NavWorkspaces({ org }: { org: string | null }) {
  const t = useTranslations("navWorkspaces");
  const pathname = usePathname();
  const state = useWorkspaces();
  const search = useSearchParams();
  const next = isSelectionPath(pathname) ? continuePath(search.get(NEXT_PARAM) ?? undefined) : "";
  const listHref = org === null ? "/" : orgWorkspacesHref(org);
  const workspaces =
    org !== null && state.status === "ready"
      ? state.workspaces.filter((workspace) => workspace.org.slug === org)
      : [];
  const orgName = workspaces[0]?.org.name ?? org;

  return (
    <>
      {orgName !== null && <SidebarGroupLabel className="truncate">{orgName}</SidebarGroupLabel>}
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={pathname === listHref}
            tooltip={t("workspaces")}
            render={<Link href={withNext(listHref, next)} prefetch={false} />}
          >
            <GridViewIcon />
            <span>{t("workspaces")}</span>
          </SidebarMenuButton>
          {org !== null && state.status === "failed" && (
            <SidebarMenuSub>
              <SidebarMenuSubItem>
                <SidebarMenuSubButton aria-disabled render={<span />}>
                  <CloudOffIcon />
                  <span>{t("unavailable")}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            </SidebarMenuSub>
          )}
          {workspaces.length > 0 && (
            <SidebarMenuSub>
              {workspaces.slice(0, SIDEBAR_WORKSPACE_COUNT).map((workspace) => {
                const scope = { org: workspace.org.slug, workspace: workspace.id };
                return (
                  <SidebarMenuSubItem key={workspace.id}>
                    {isOpenable(workspace) ? (
                      <SidebarMenuSubButton
                        isActive={isUnderPath(pathname, scopeHref(scope))}
                        className="data-active:font-medium"
                        // A prefetch would make the proxy sign in to the workspace.
                        render={
                          <Link
                            href={next ? scopeHref(scope, next) : patientsHref(scope)}
                            prefetch={false}
                          />
                        }
                      >
                        <span>{workspace.name}</span>
                      </SidebarMenuSubButton>
                    ) : (
                      <SidebarMenuSubButton aria-disabled render={<span />}>
                        <span>{workspace.name}</span>
                      </SidebarMenuSubButton>
                    )}
                  </SidebarMenuSubItem>
                );
              })}
              {workspaces.length > SIDEBAR_WORKSPACE_COUNT && (
                <SidebarMenuSubItem>
                  <SidebarMenuSubButton
                    render={<Link href={withNext(listHref, next)} prefetch={false} />}
                  >
                    <MoreHorizIcon />
                    <span>{t("more")}</span>
                  </SidebarMenuSubButton>
                </SidebarMenuSubItem>
              )}
            </SidebarMenuSub>
          )}
        </SidebarMenuItem>
      </SidebarMenu>
    </>
  );
}
