"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { AddIcon } from "@/components/ui/icons/add";
import { PersonAddIcon } from "@/components/ui/icons/person-add";
import { useWorkspaces } from "@/components/workspace-provider";

/** The empty state of a workspace with no patients, naming the selected workspace. */
export function NoPatients({ onCreate }: { onCreate: () => void }) {
  const t = useTranslations("home");
  const tSwitcher = useTranslations("patientSwitcher");
  const workspaces = useWorkspaces();
  const workspace = workspaces.status === "ready" ? workspaces.active?.name : undefined;

  return (
    <Empty className="max-w-md">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <PersonAddIcon />
        </EmptyMedia>
        <EmptyTitle>
          {workspace ? t("emptyTitle", { workspace }) : t("emptyTitleNoWorkspace")}
        </EmptyTitle>
        <EmptyDescription>{t("emptyDescription")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={onCreate}>
          <AddIcon />
          {tSwitcher("createPatient")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
