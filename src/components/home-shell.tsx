import { Suspense } from "react";

import { HomeSidebar } from "@/components/home-sidebar";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { PatientProvider } from "@/contexts/patient-provider";
import { listPatients } from "@/lib/context-engine-client/actions";

/** The pages outside a patient, with the home sidebar. */
export async function HomeShell({ children }: { children: React.ReactNode }) {
  const patients = await listPatients();

  return (
    <PatientProvider
      initialPatients={patients.ok ? patients.data : []}
      initialUnavailable={!patients.ok}
      activePatientId={null}
    >
      <ResizableSidebarProvider>
        <Suspense>
          <HomeSidebar />
        </Suspense>
        <SidebarInset className="min-w-0">{children}</SidebarInset>
      </ResizableSidebarProvider>
    </PatientProvider>
  );
}
