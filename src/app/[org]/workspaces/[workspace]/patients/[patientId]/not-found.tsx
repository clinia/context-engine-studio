"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { buttonVariants } from "@/components/ui/button";
import { useScope } from "@/hooks/use-scope";
import { patientsHref } from "@/lib/routes";

export default function PatientNotFound() {
  const t = useTranslations("patientNotFound");
  const scope = useScope();

  return (
    <main className="flex min-h-svh items-center justify-center p-6">
      <div className="w-full max-w-md space-y-6 text-center">
        <div className="space-y-1.5">
          <h1 className="font-display text-title-xs">{t("title")}</h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>
        <Link href={patientsHref(scope)} className={buttonVariants()}>
          {t("back")}
        </Link>
      </div>
    </main>
  );
}
