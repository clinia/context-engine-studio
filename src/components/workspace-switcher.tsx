"use client";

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
import { ArrowOutwardIcon } from "@/components/ui/icons/arrow-outward";
import { CheckIcon } from "@/components/ui/icons/check";
import { StacksIcon } from "@/components/ui/icons/stacks";
import { UnfoldMoreIcon } from "@/components/ui/icons/unfold-more";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/ui/sidebar";
import { useWorkspaces } from "@/components/workspace-provider";
import type { Workspace } from "@/core/auth";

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

/** Renders nothing until the workspace list is read, and when sign-in is disabled. */
export function WorkspaceSwitcher() {
  const t = useTranslations("workspaceSwitcher");
  const { isMobile } = useSidebar();
  const directory = useWorkspaces();
  if (directory.status !== "ready") return null;
  const { workspaces, active, select, consoleUrl } = directory;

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
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <StacksIcon className="size-4" />
            </div>
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">
                {active ? active.name : t("selectWorkspace")}
              </span>
              {active && (
                <span className="truncate text-xs text-muted-foreground">{active.org.name}</span>
              )}
            </div>
            <UnfoldMoreIcon className="ml-auto opacity-50" />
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
                    disabled={!workspace.issuable}
                    onClick={() => {
                      if (workspace.id !== active?.id) select(workspace.id);
                    }}
                    className="gap-2 p-2"
                  >
                    <span className="truncate">{workspace.name}</span>
                    {!workspace.issuable && (
                      <span className="text-xs text-muted-foreground">{t("unavailable")}</span>
                    )}
                    {workspace.id === active?.id && <CheckIcon className="ml-auto size-4" />}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 p-2" render={<a href={consoleUrl} />}>
              <span className="text-muted-foreground">{t("manageInConsole")}</span>
              <ArrowOutwardIcon className="ml-auto size-4 opacity-50" />
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
