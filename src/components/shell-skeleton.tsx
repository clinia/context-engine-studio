import { NavSecondary } from "@/components/nav-secondary";
import { NavUser } from "@/components/nav-user";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarInset,
} from "@/components/ui/sidebar";
import { ContentBars, LoadingStatus, SidebarGroupBars } from "@/components/workspace-skeletons";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";

/**
 * A whole page with its sidebar, while the route's data loads.
 * - Keeps the workspace switcher, Models, Help and the user menu, which do not depend on the route.
 */
export function ShellSkeleton() {
  return (
    <ResizableSidebarProvider>
      <LoadingStatus />
      <Sidebar className="border-r-0">
        <SidebarHeader>
          <WorkspaceSwitcher />
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroupBars rows={5} />
        </SidebarContent>
        <SidebarFooter>
          <NavSecondary className="p-0" />
          <NavUser />
        </SidebarFooter>
      </Sidebar>
      <SidebarInset className="min-w-0">
        <ContentBars />
      </SidebarInset>
    </ResizableSidebarProvider>
  );
}
