"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import * as React from "react";

import { PatientIngestForm } from "@/components/patient-ingest-form";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useIngestionStartedToast } from "@/hooks/use-ingestion-started-toast";
import { useScope } from "@/hooks/use-scope";
import { patientHref } from "@/lib/routes";

/** Creates a patient from a folder of files, then opens it. */
export function CreatePatientDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("patientIngest");
  const router = useRouter();
  const scope = useScope();
  // The form is sending, or waiting for the user to continue: closing would lose its marks.
  const [formLocked, setFormLocked] = React.useState(false);
  const notifyIngestionStarted = useIngestionStartedToast();

  const handleCreated = (patientId: string, accepted: number) => {
    onOpenChange(false);
    notifyIngestionStarted(patientId, accepted);
    router.push(patientHref(scope, patientId));
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next || !formLocked) onOpenChange(next);
      }}
    >
      {/* A long file list scrolls inside the dialog rather than past the viewport. */}
      <DialogContent className="max-h-[90vh] overflow-y-auto" showCloseButton={!formLocked}>
        <DialogHeader>
          <DialogTitle>{t("createTitle")}</DialogTitle>
          <DialogDescription>{t("createDescription")}</DialogDescription>
        </DialogHeader>
        <PatientIngestForm onSuccess={handleCreated} onLockedChange={setFormLocked} />
      </DialogContent>
    </Dialog>
  );
}
