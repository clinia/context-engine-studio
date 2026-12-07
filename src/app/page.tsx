import { HomeShell } from "@/components/home-shell";
import { HomeView } from "@/components/home-view";

// Reads live patient data, so it must render per request — never be statically prerendered at
// build time (which would hit the engine API with no server running).
export const dynamic = "force-dynamic";

export default function Page() {
  return (
    <HomeShell>
      <HomeView />
    </HomeShell>
  );
}
