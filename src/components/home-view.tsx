"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import * as React from "react";

import { CreatePatientDialog } from "@/components/create-patient-dialog";
import { NoPatients } from "@/components/no-patients";
import { PatientsUnavailable } from "@/components/patients-unavailable";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { PageHeader } from "@/components/page-header";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { AddIcon } from "@/components/ui/icons/add";
import { PersonIcon } from "@/components/ui/icons/person";
import { usePatient } from "@/contexts/patient-provider";

/**
 * Points to the patients, offers to create the first one in an empty workspace, or offers a retry
 * when the list could not be read.
 */
export function HomeView() {
  const t = useTranslations("home");
  const tSwitcher = useTranslations("patientSwitcher");
  const { patients, unavailable } = usePatient();
  const [createOpen, setCreateOpen] = React.useState(false);

  return (
    <div className="flex h-svh min-h-0 flex-col">
      <PageHeader breadcrumb={<PageBreadcrumb title={t("navLabel")} />} />
      <main className="flex flex-1 items-center justify-center p-6">
        {patients.length === 0 && unavailable ? (
          <PatientsUnavailable />
        ) : patients.length === 0 ? (
          <NoPatients onCreate={() => setCreateOpen(true)} />
        ) : (
          <Empty className="max-w-md">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <PersonIcon />
              </EmptyMedia>
              <EmptyTitle>{t("title")}</EmptyTitle>
              <EmptyDescription>{t("description")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent className="flex-row justify-center">
              <Link href="/patients" className={buttonVariants({ variant: "outline" })}>
                {tSwitcher("viewAll")}
              </Link>
              <Button onClick={() => setCreateOpen(true)}>
                <AddIcon />
                {tSwitcher("createPatient")}
              </Button>
            </EmptyContent>
          </Empty>
        )}
      </main>
      <CreatePatientDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
