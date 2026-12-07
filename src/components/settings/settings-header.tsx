"use client";

import { useTranslations } from "next-intl";

import { PageHeader } from "@/components/page-header";
import {
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb";

/** The content header on a settings page: the sidebar trigger and `Settings / {page}`. */
export function SettingsHeader({ page }: { page: string }) {
  const t = useTranslations("settings");
  return (
    <PageHeader
      breadcrumb={
        <BreadcrumbList>
          <BreadcrumbItem>{t("title")}</BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{page}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      }
    />
  );
}
