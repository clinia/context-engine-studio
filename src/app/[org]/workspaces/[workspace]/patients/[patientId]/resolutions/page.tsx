import { Suspense } from "react";

import { PatientPageActions } from "@/components/patient-page-actions";
import { PageHeader } from "@/components/page-header";
import { PatientBreadcrumb } from "@/components/patient-breadcrumb";
import { ResolutionView } from "@/components/resolution/resolution-view";

export default function ResolutionPage() {
  return (
    <div className="flex h-svh min-h-0 flex-col">
      <PageHeader breadcrumb={<PatientBreadcrumb />} actions={<PatientPageActions />} />
      <Suspense>
        <ResolutionView />
      </Suspense>
    </div>
  );
}
