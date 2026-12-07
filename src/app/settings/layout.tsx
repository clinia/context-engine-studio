import { Suspense } from "react";

import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SettingsSidebar } from "@/components/settings/settings-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";

export default function SettingsLayout({ children }: { children: React.ReactNode }) {
  return (
    <ResizableSidebarProvider>
      <Suspense>
        <SettingsSidebar />
      </Suspense>
      <SidebarInset className="min-w-0">{children}</SidebarInset>
    </ResizableSidebarProvider>
  );
}
