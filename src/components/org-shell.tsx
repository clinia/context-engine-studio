import { OrgSidebar } from "@/components/org-sidebar";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";

/** The pages outside a workspace, `/` and an organization's pages, with {@link OrgSidebar}. */
export function OrgShell({ children }: { children: React.ReactNode }) {
  return (
    <ResizableSidebarProvider>
      <OrgSidebar />
      <SidebarInset className="min-w-0">{children}</SidebarInset>
    </ResizableSidebarProvider>
  );
}
