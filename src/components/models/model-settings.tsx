"use client";

import { useTranslations } from "next-intl";
import * as React from "react";

import { ConnectionFormDialog } from "@/components/models/connection-form-dialog";
import { ConnectionsList } from "@/components/models/connections-list";
import { SettingsHeader } from "@/components/settings/settings-header";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { KeyIcon } from "@/components/ui/icons/key";
import type { ModelSettingsView } from "@/lib/models/types";

/** The models settings page: the connections, or an empty state without any. */
export function ModelSettings({ view }: { view: ModelSettingsView }) {
  const t = useTranslations("modelSettings");
  const [adding, setAdding] = React.useState(false);

  return (
    <>
      <SettingsHeader page={t("title")} />
      <div className="mx-auto w-full max-w-4xl space-y-10 p-6">
        <div className="space-y-1.5">
          <h1 className="font-display text-title-xs">{t("title")}</h1>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>

        {view.connections.length === 0 ? (
          <Empty className="border">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <KeyIcon />
              </EmptyMedia>
              <EmptyTitle>{t("emptyTitle")}</EmptyTitle>
              <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button onClick={() => setAdding(true)}>{t("addConnection")}</Button>
            </EmptyContent>
          </Empty>
        ) : (
          <section className="space-y-4">
            <div className="flex items-center justify-between gap-4">
              <h2 className="font-medium">{t("connectionsTitle")}</h2>
              <Button size="sm" onClick={() => setAdding(true)}>
                {t("addConnection")}
              </Button>
            </div>
            <ConnectionsList connections={view.connections} />
          </section>
        )}

        <ConnectionFormDialog open={adding} onOpenChange={setAdding} />
      </div>
    </>
  );
}
