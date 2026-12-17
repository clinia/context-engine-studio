"use client";

import { useTranslations } from "next-intl";

import { ModelSettings } from "@/components/models/model-settings";
import { ModelsTabs } from "@/components/models/models-tabs";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { PageHeader } from "@/components/page-header";
import type { ModelSettingsView } from "@/lib/models/types";

export function ModelsPage({ view }: { view: ModelSettingsView }) {
  const t = useTranslations("models");
  return (
    <div className="flex h-svh min-h-0 flex-col">
      <PageHeader breadcrumb={<PageBreadcrumb title={t("navLabel")} />} />
      <ModelsTabs />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <ModelSettings view={view} />
      </div>
    </div>
  );
}
