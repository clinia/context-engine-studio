import { CliniaError } from "@clinia/errorx";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { PatientProvider } from "@/contexts/patient-provider";
import { VfsListingProvider } from "@/contexts/vfs-listing-provider";
import { listPatients } from "@/lib/context-engine-client/actions";

export default async function PatientLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ patientId: string }>;
}) {
  const { patientId } = await params;
  const id = decodeURIComponent(patientId);

  const listed = await listPatients();
  // Throws rather than redirects, so a reload retries this patient's URL.
  if (!listed.ok) {
    throw new CliniaError("INTERNAL", "patients unavailable", { cause: listed.error });
  }
  const patients = listed.data;
  if (patients.length === 0) redirect("/");
  if (!patients.some((patient) => patient.registryKey === id)) notFound();

  return (
    <PatientProvider initialPatients={patients} activePatientId={id}>
      <VfsListingProvider>
        <ResizableSidebarProvider>
          <Suspense>
            <AppSidebar />
          </Suspense>
          {/* min-w-0: without it a wide table's minimum width grows the page past the viewport
            instead of scrolling inside its own pane. */}
          <SidebarInset className="min-w-0">{children}</SidebarInset>
        </ResizableSidebarProvider>
      </VfsListingProvider>
    </PatientProvider>
  );
}
