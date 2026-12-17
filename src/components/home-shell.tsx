import { Suspense } from "react";

import { HomeSidebar } from "@/components/home-sidebar";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { WorkspaceContent, WorkspaceScope } from "@/components/workspace-scope";
import { ShellSkeleton } from "@/components/shell-skeleton";
import { PatientProvider } from "@/contexts/patient-provider";
import { listPatients, type PatientListItem } from "@/lib/context-engine-client/actions";
import { redirectWhenRefused } from "@/lib/context-engine-client/redirect-when-refused";
import type { Result } from "@/lib/result";

/** The pages outside a patient, with the home sidebar; a skeleton shows until the patients load. */
export function HomeShell({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <HomeShellContent patients={listPatients()}>{children}</HomeShellContent>
    </Suspense>
  );
}

async function HomeShellContent({
  patients,
  children,
}: {
  patients: Promise<Result<PatientListItem[]>>;
  children: React.ReactNode;
}) {
  const listed = await patients;
  redirectWhenRefused(listed);

  return (
    <ResizableSidebarProvider>
      <WorkspaceScope>
        <PatientProvider
          initialPatients={listed.ok ? listed.data : []}
          initialUnavailable={!listed.ok}
          activePatientId={null}
        >
          <Suspense>
            <HomeSidebar />
          </Suspense>
          <SidebarInset className="min-w-0">
            <WorkspaceContent>{children}</WorkspaceContent>
          </SidebarInset>
        </PatientProvider>
      </WorkspaceScope>
    </ResizableSidebarProvider>
  );
}
