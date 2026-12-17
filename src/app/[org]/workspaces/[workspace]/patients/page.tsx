import { HomeShell } from "@/components/home-shell";
import { PatientsTable } from "@/components/patients-table";

// Reads live patient data at render, so it must render per request.
export const dynamic = "force-dynamic";

export default function PatientsPage() {
  return (
    <HomeShell>
      <PatientsTable />
    </HomeShell>
  );
}
