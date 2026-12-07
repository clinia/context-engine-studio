"use client";

import * as React from "react";

import { listPatients, type PatientListItem } from "@/lib/context-engine-client/actions";
import { attempt } from "@/lib/result";

type PatientContextProps = {
  patients: PatientListItem[];
  /** The list could not be read; `patients` is then empty or the last list read. */
  unavailable: boolean;
  /** The patient addressed by the current URL, or `null` when unknown. */
  activePatient: PatientListItem | null;
  /** Re-fetches the patient list from the server; returns the last list read when that fails. */
  refresh: () => Promise<PatientListItem[]>;
};

const PatientContext = React.createContext<PatientContextProps | null>(null);

export function usePatient() {
  const context = React.useContext(PatientContext);
  if (!context) {
    throw new Error("usePatient must be used within a PatientProvider.");
  }

  return context;
}

/** Display label for a patient, falling back to its registry key. */
export function patientLabel(item: PatientListItem): string {
  return item.patient?.name ?? item.registryKey ?? "Unnamed patient";
}

export function PatientProvider({
  initialPatients,
  initialUnavailable = false,
  activePatientId,
  children,
}: {
  initialPatients: PatientListItem[];
  initialUnavailable?: boolean;
  /** Registry key of the patient addressed by the current route; `null` outside a patient. */
  activePatientId: string | null;
  children: React.ReactNode;
}) {
  const [patients, setPatients] = React.useState(initialPatients);
  const [unavailable, setUnavailable] = React.useState(initialUnavailable);

  // Keep local state in sync when the server re-seeds the provider (e.g. the
  // layout refetches the list on navigation between patients).
  React.useEffect(() => {
    setPatients(initialPatients);
    setUnavailable(initialUnavailable);
  }, [initialPatients, initialUnavailable]);

  const refresh = React.useCallback(async () => {
    const next = await attempt(listPatients());
    setUnavailable(!next.ok);
    if (!next.ok) return patients;
    setPatients(next.data);
    return next.data;
  }, [patients]);

  const activePatient = React.useMemo(
    () => patients.find((patient) => patient.registryKey === activePatientId) ?? null,
    [patients, activePatientId],
  );

  const contextValue = React.useMemo<PatientContextProps>(
    () => ({ patients, unavailable, activePatient, refresh }),
    [patients, unavailable, activePatient, refresh],
  );

  return <PatientContext.Provider value={contextValue}>{children}</PatientContext.Provider>;
}
