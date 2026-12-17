"use client";

import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { BlockIcon } from "@/components/ui/icons/block";
import type { Workspace } from "@/core/auth";
import { isLinkable } from "@/lib/routes";
import { cn } from "@/lib/utils";

/** Whether a link can open the workspace: it is active, and the studio can open it at a path. */
export function isOpenable(workspace: Workspace): boolean {
  return workspace.status === "active" && isLinkable(workspace);
}

/** Why a workspace cannot be opened; nothing for one that can. */
export function WorkspaceStatusBadge({
  workspace,
  className,
}: {
  workspace: Workspace;
  className?: string;
}) {
  const t = useTranslations("workspaceSelection");
  if (isOpenable(workspace)) return null;
  if (workspace.status === "disabled") {
    return (
      <Badge variant="destructive" className={cn("gap-1", className)}>
        <BlockIcon aria-hidden className="size-3" />
        {t("statusDisabled")}
      </Badge>
    );
  }
  return (
    <Badge variant="outline" className={className}>
      {workspace.status === "active" ? t("notInStudio") : t("statusUnavailable")}
    </Badge>
  );
}
