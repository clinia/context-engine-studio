"use client";

import { AddPatientDataButton } from "@/components/add-patient-data-dialog";
import { CopyLinkButton } from "@/components/copy-link-button";
import { usePatient } from "@/contexts/patient-provider";

export function PatientPageActions() {
  const { activePatient } = usePatient();
  return (
    <>
      {activePatient && <AddPatientDataButton patientId={activePatient.registryKey} size="sm" />}
      <CopyLinkButton />
    </>
  );
}
