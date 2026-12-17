import { Suspense } from "react";

import { OrgShell } from "@/components/org-shell";
import { ModelsPage } from "@/components/models/models-page";
import { ContentSkeleton } from "@/components/workspace-skeletons";
import { getModelSettings } from "@/lib/models/actions";

// Reads the studio database at render, so it must render per request.
export const dynamic = "force-dynamic";

export default function ModelsRoute() {
  const view = getModelSettings();
  return (
    <OrgShell>
      <Suspense fallback={<ContentSkeleton />}>
        <ModelsContent view={view} />
      </Suspense>
    </OrgShell>
  );
}

async function ModelsContent({ view }: { view: ReturnType<typeof getModelSettings> }) {
  const result = await view;
  if (!result.ok) throw new Error(result.error.message);
  return <ModelsPage view={result.data} />;
}
