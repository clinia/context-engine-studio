"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as React from "react";

import { CreatePatientDialog } from "@/components/create-patient-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AddIcon } from "@/components/ui/icons/add";
import { CheckIcon } from "@/components/ui/icons/check";
import { KeyboardArrowDownIcon } from "@/components/ui/icons/keyboard-arrow-down";
import { PersonIcon } from "@/components/ui/icons/person";
import { ViewListIcon } from "@/components/ui/icons/view-list";
import { patientLabel, usePatient } from "@/contexts/patient-provider";
import type { PatientListItem } from "@/lib/context-engine-client/actions";
import { useScope } from "@/hooks/use-scope";
import { patientHref, patientsHref } from "@/lib/routes";

/** The patient's up-to-two-letter initials, or the patient glyph when unnamed. */
export function PatientAvatar({ item, size }: { item?: PatientListItem; size?: "sm" | "default" }) {
  const initials = item?.patient?.name
    ?.split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

  return (
    <Avatar size={size}>
      <AvatarFallback className="font-medium">
        {initials || <PersonIcon className="size-4" />}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The active patient as a breadcrumb item that opens a menu to switch patients, see them all, or
 * create one. Picking the active patient returns to its overview.
 */
export function PatientSwitcher() {
  const t = useTranslations("patientSwitcher");
  const router = useRouter();
  const scope = useScope();
  const { patients, activePatient } = usePatient();
  const [createOpen, setCreateOpen] = React.useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          data-testid="patient-switcher-trigger"
          className="-mx-1 inline-flex items-center gap-1 rounded-md px-1 font-medium text-foreground transition-colors hover:bg-foreground/4 data-popup-open:bg-foreground/4"
        >
          <span className="line-clamp-1">
            {activePatient ? patientLabel(activePatient) : t("selectPatient")}
          </span>
          <KeyboardArrowDownIcon className="size-4 opacity-50" />
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-96 min-w-64 rounded-lg" align="start" sideOffset={4}>
          <DropdownMenuGroup>
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t("patients")}
            </DropdownMenuLabel>
            {patients.map((patient) => (
              <DropdownMenuItem
                key={patient.registryKey}
                onClick={() => router.push(patientHref(scope, patient.registryKey))}
                className="gap-2 p-2"
              >
                <PatientAvatar item={patient} size="sm" />
                <div className="grid flex-1 leading-tight">
                  <span className="truncate">{patientLabel(patient)}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {patient.registryKey}
                  </span>
                </div>
                {patient.registryKey === activePatient?.registryKey && (
                  <CheckIcon className="ml-auto size-4" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="gap-2 p-2" render={<Link href={patientsHref(scope)} />}>
            <ViewListIcon className="size-4" />
            <span>{t("viewAll")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2 p-2" onClick={() => setCreateOpen(true)}>
            <AddIcon className="size-4" />
            <span>{t("createPatient")}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <CreatePatientDialog open={createOpen} onOpenChange={setCreateOpen} />
    </>
  );
}
