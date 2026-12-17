"use client";

import { NavSecondary } from "@/components/nav-secondary";
import { NavUser } from "@/components/nav-user";
import { NavWorkspaces } from "@/components/nav-workspaces";
import { ResizableSidebarRail } from "@/components/resizable-sidebar";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { useOptionalOrg } from "@/hooks/use-org";

/**
 * The sidebar outside a workspace: the workspace picker, Workspaces, Models, Help and the account
 * menu.
 * - The picker lists every organization's workspaces; Workspaces lists only the organization's.
 * - Outside an organization, such as on `/`, Models is hidden.
 */
export function OrgSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const org = useOptionalOrg();

  return (
    <Sidebar className="border-r-0" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher />
        <NavWorkspaces org={org} />
      </SidebarHeader>
      <SidebarContent />
      <SidebarFooter>
        <NavSecondary className="p-0" />
        <NavUser />
      </SidebarFooter>
      <ResizableSidebarRail />
    </Sidebar>
  );
}
