"use client";

import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { CheckIcon } from "@/components/ui/icons/check";
import { GridViewIcon } from "@/components/ui/icons/grid-view";
import { StacksIcon } from "@/components/ui/icons/stacks";
import { UnfoldMoreIcon } from "@/components/ui/icons/unfold-more";
import { Spinner } from "@/components/ui/spinner";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useWorkspaces, useWorkspaceSwitching } from "@/components/workspace-provider";
import { isOpenable } from "@/components/workspace-status";
import type { Workspace } from "@/core/auth";
import { initials } from "@/lib/initials";
import { isSelectionPath } from "@/lib/routes";

/** Workspaces grouped by organization, in list order. */
function byOrganization(workspaces: Workspace[]): Workspace[][] {
  const groups = new Map<string, Workspace[]>();
  for (const workspace of workspaces) {
    const group = groups.get(workspace.org.id);
    if (group) group.push(workspace);
    else groups.set(workspace.org.id, [workspace]);
  }
  return [...groups.values()];
}

/**
 * Lists every organization's workspaces, on every page.
 * - Renders nothing until the workspace list is read, and when sign-in is disabled.
 * - "All workspaces" opens the selection page, and is hidden on it.
 */
export function WorkspaceSwitcher() {
  const t = useTranslations("workspaceSwitcher");
  const { isMobile } = useSidebar();
  const directory = useWorkspaces();
  const switching = useWorkspaceSwitching();
  const router = useRouter();
  const pathname = usePathname();
  if (directory.status !== "ready") return null;
  const { active, select, consoleUrl } = directory;
  const workspaces = directory.workspaces;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarMenuButton
                size="lg"
                data-testid="workspace-switcher-trigger"
                className="data-open:bg-sidebar-accent data-open:text-sidebar-accent-foreground"
              />
            }
          >
            <div
              aria-hidden
              data-testid="workspace-switcher-avatar"
              className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground"
            >
              {active && initials(active.name) ? (
                <span className="text-xs font-medium">{initials(active.name)}</span>
              ) : (
                <StacksIcon className="size-4" />
              )}
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">
                {active ? active.name : t("selectWorkspace")}
              </span>
              {active && (
                <span className="truncate text-xs text-muted-foreground">{active.org.name}</span>
              )}
            </div>
            {switching ? (
              <Spinner className="ml-auto" />
            ) : (
              <UnfoldMoreIcon className="ml-auto opacity-50" />
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="min-w-56 rounded-lg"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            {byOrganization(workspaces).map((group) => (
              <DropdownMenuGroup key={group[0].org.id}>
                <DropdownMenuLabel className="text-xs text-muted-foreground">
                  {group[0].org.name}
                </DropdownMenuLabel>
                {group.map((workspace) => (
                  <DropdownMenuItem
                    key={workspace.id}
                    disabled={!isOpenable(workspace)}
                    onClick={() => {
                      if (workspace.id !== active?.id) select(workspace.id);
                    }}
                    className="gap-2 p-2"
                  >
                    <div
                      aria-hidden
                      data-testid="workspace-avatar"
                      className="flex size-6 shrink-0 items-center justify-center rounded-md border"
                    >
                      {initials(workspace.name) ? (
                        <span className="text-xs font-medium">{initials(workspace.name)}</span>
                      ) : (
                        <StacksIcon className="size-3.5" />
                      )}
                    </div>
                    <span className="truncate">{workspace.name}</span>
                    {!isOpenable(workspace) && (
                      <span className="text-xs text-muted-foreground">
                        {t(workspace.status === "disabled" ? "disabled" : "unavailable")}
                      </span>
                    )}
                    {workspace.id === active?.id && <CheckIcon className="ml-auto size-4" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
            <DropdownMenuSeparator />
            {!isSelectionPath(pathname) && (
              <DropdownMenuItem className="gap-2 p-2" onClick={() => router.push("/")}>
                <GridViewIcon className="size-4 text-muted-foreground" />
                <span className="text-muted-foreground">{t("allWorkspaces")}</span>
              </DropdownMenuItem>
            )}
            <DropdownMenuItem className="gap-2 p-2" render={<a href={consoleUrl} />}>
              <span className="text-muted-foreground">{t("manageInConsole")}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
