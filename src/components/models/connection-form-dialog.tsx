"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import * as React from "react";

import { ConnectionFields, emptyConnectionInput } from "@/components/models/connection-fields";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { saveConnection } from "@/lib/models/actions";
import { attempt, errorMessage } from "@/lib/result";
import { modelSettingsError, type ConnectionView, type FieldError } from "@/lib/models/types";

/** Adds a connection, or edits `existing`. Refreshes the page on save. */
export function ConnectionFormDialog({
  open,
  onOpenChange,
  existing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existing?: ConnectionView;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        {open && <ConnectionForm existing={existing} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ConnectionForm({ existing, onDone }: { existing?: ConnectionView; onDone: () => void }) {
  const t = useTranslations("modelSettings");
  const router = useRouter();
  const [value, setValue] = React.useState(() => emptyConnectionInput(existing));
  const [errors, setErrors] = React.useState<FieldError[]>([]);
  const [message, setMessage] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    const result = await attempt(saveConnection(existing?.connectionId ?? null, value), (error) =>
      modelSettingsError(errorMessage(error)),
    );
    setSaving(false);
    if (!result.ok) {
      setErrors(result.error.fields);
      setMessage(result.error.fields.length === 0 ? result.error.message : null);
      return;
    }
    onDone();
    router.refresh();
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      <DialogHeader>
        <DialogTitle>
          {existing ? t("editTitle", { label: existing.label }) : t("addTitle")}
        </DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <FieldGroup>
        <ConnectionFields
          idPrefix="connection"
          value={value}
          onChange={setValue}
          errors={errors}
          existing={existing}
          disabled={saving}
        />
      </FieldGroup>
      {message && <p className="text-sm text-destructive">{message}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={saving}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={saving}>
          {saving ? t("saving") : t("save")}
        </Button>
      </DialogFooter>
    </form>
  );
}
