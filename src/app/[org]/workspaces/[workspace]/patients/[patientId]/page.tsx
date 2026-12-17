import { Suspense } from "react";

import { PatientPageActions } from "@/components/patient-page-actions";
import { PageHeader } from "@/components/page-header";
import { PatientBreadcrumb } from "@/components/patient-breadcrumb";
import { VfsFileViewer } from "@/components/vfs-file-viewer";

export default function PatientPage() {
  return (
    <div className="flex h-svh min-h-0 flex-col">
      <PageHeader breadcrumb={<PatientBreadcrumb />} actions={<PatientPageActions />} />
      <Suspense>
        <VfsFileViewer />
      </Suspense>
    </div>
  );
}
