import { CliniaError } from "@clinia/errorx";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";

import { AppSidebar } from "@/components/app-sidebar";
import { ResizableSidebarProvider } from "@/components/resizable-sidebar";
import { SidebarInset } from "@/components/ui/sidebar";
import { WorkspaceContent, WorkspaceScope } from "@/components/workspace-scope";
import { ShellSkeleton } from "@/components/shell-skeleton";
import { PatientProvider } from "@/contexts/patient-provider";
import { VfsListingProvider } from "@/contexts/vfs-listing-provider";
import { listPatients, type PatientListItem } from "@/lib/context-engine-client/actions";
import { redirectWhenRefused } from "@/lib/context-engine-client/redirect-when-refused";
import type { Result } from "@/lib/result";
import { decodeSegment, patientsHref, type Scope } from "@/lib/routes";

export default async function PatientLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ org: string; workspace: string; patientId: string }>;
}) {
  const raw = await params;
  const org = decodeSegment(raw.org);
  const workspace = decodeSegment(raw.workspace);
  const id = decodeSegment(raw.patientId);
  if (org === undefined || workspace === undefined || id === undefined) notFound();

  return (
    <Suspense fallback={<ShellSkeleton />}>
      <PatientShell scope={{ org, workspace }} id={id} patients={listPatients()}>
        {children}
      </PatientShell>
    </Suspense>
  );
}

async function PatientShell({
  scope,
  id,
  patients,
  children,
}: {
  scope: Scope;
  id: string;
  patients: Promise<Result<PatientListItem[]>>;
  children: React.ReactNode;
}) {
  const listed = await patients;
  redirectWhenRefused(listed);
  // Throws rather than redirects, so a reload retries this patient's URL.
  if (!listed.ok) {
    throw new CliniaError("INTERNAL", "patients unavailable", { cause: listed.error });
  }
  if (listed.data.length === 0) redirect(patientsHref(scope));
  if (!listed.data.some((patient) => patient.registryKey === id)) notFound();

  return (
    <ResizableSidebarProvider>
      <WorkspaceScope>
        <PatientProvider initialPatients={listed.data} activePatientId={id}>
          <VfsListingProvider>
            <Suspense>
              <AppSidebar />
            </Suspense>
            {/* min-w-0: without it a wide table's minimum width grows the page past the viewport
              instead of scrolling inside its own pane. */}
            <SidebarInset className="min-w-0">
              <WorkspaceContent>{children}</WorkspaceContent>
            </SidebarInset>
          </VfsListingProvider>
        </PatientProvider>
      </WorkspaceScope>
    </ResizableSidebarProvider>
  );
}
