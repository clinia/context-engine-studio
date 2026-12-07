"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { CloudOffIcon } from "@/components/ui/icons/cloud-off";
import { RefreshIcon } from "@/components/ui/icons/refresh";

/** Shown when the patient list could not be read; the retry renders the page again. */
export function PatientsUnavailable() {
  const t = useTranslations("home");
  const router = useRouter();

  return (
    <Empty className="max-w-md">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <CloudOffIcon />
        </EmptyMedia>
        <EmptyTitle>{t("unavailableTitle")}</EmptyTitle>
        <EmptyDescription>{t("unavailableDescription")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" onClick={() => router.refresh()}>
          <RefreshIcon />
          {t("retry")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
