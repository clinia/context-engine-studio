import { ModelSettings } from "@/components/models/model-settings";
import { getModelSettings } from "@/lib/models/actions";

// Reads the studio database at render, so it must render per request.
export const dynamic = "force-dynamic";

export default async function ModelSettingsPage() {
  const view = await getModelSettings();
  if (!view.ok) throw new Error(view.error.message);
  return <ModelSettings view={view.data} />;
}
