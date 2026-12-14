"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import * as React from "react";

import { PatientIngestForm } from "@/components/patient-ingest-form";
import { Button } from "@/components/ui/button";
import { CloudUploadIcon } from "@/components/ui/icons/cloud-upload";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useIngestionStartedToast } from "@/hooks/use-ingestion-started-toast";

/** A button that opens {@link AddPatientDataDialog} for `patientId`. */
export function AddPatientDataButton({
  patientId,
  ...buttonProps
}: { patientId: string } & Pick<
  React.ComponentProps<typeof Button>,
  "variant" | "size" | "className"
>) {
  const t = useTranslations("patientIngest");
  const [open, setOpen] = React.useState(false);
  return (
    <>
      <Button {...buttonProps} onClick={() => setOpen(true)}>
        <CloudUploadIcon />
        {t("addSubmit")}
      </Button>
      <AddPatientDataDialog patientId={patientId} open={open} onOpenChange={setOpen} />
    </>
  );
}

/** Sends files to an existing patient, then stays on the current page. */
export function AddPatientDataDialog({
  patientId,
  open,
  onOpenChange,
}: {
  patientId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("patientIngest");
  const router = useRouter();
  // The form is sending, or waiting for the user to continue: closing would lose its marks.
  const [formLocked, setFormLocked] = React.useState(false);
  const notifyIngestionStarted = useIngestionStartedToast();

  const handleAdded = (id: string, accepted: number) => {
    onOpenChange(false);
    notifyIngestionStarted(id, accepted);
    router.refresh();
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
          <DialogTitle>{t("addTitle", { id: patientId })}</DialogTitle>
          <DialogDescription>{t("addDescription")}</DialogDescription>
        </DialogHeader>
        {/* Keyed by patient, so switching patients never carries another one's files over. */}
        <PatientIngestForm
          key={patientId}
          existingPatientId={patientId}
          onSuccess={handleAdded}
          onLockedChange={setFormLocked}
        />
      </DialogContent>
    </Dialog>
  );
}
