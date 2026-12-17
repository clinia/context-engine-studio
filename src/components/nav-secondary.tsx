"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import React from "react";

import { ExternalLinkIcon } from "@/components/external-link-icon";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import { HelpIcon } from "@/components/ui/icons/help";
import { SmartToyIcon } from "@/components/ui/icons/smart-toy";
import { useWorkspaces } from "@/components/workspace-provider";
import { useOptionalOrg } from "@/hooks/use-org";
import { HELP_URL, isUnderPath, modelsHref } from "@/lib/routes";

export function NavSecondary(
  props: Omit<React.ComponentPropsWithoutRef<typeof SidebarGroup>, "children">,
) {
  const t = useTranslations("navActions");
  const tModels = useTranslations("models");
  const pathname = usePathname();
  const org = useOptionalOrg();
  const workspaces = useWorkspaces();
  const models = org === null ? null : modelsHref(org);
  const hasOrg = workspaces.status !== "ready" || workspaces.workspaces.length > 0;

  return (
    <SidebarGroup {...props}>
      <SidebarSeparator className="mb-2" />
      <SidebarGroupContent>
        <SidebarMenu>
          {models !== null && hasOrg && (
            <SidebarMenuItem>
              <SidebarMenuButton
                render={<Link href={models} />}
                isActive={isUnderPath(pathname, models)}
              >
                <SmartToyIcon />
                <span>{tModels("navLabel")}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )}
          <SidebarMenuItem>
            <SidebarMenuButton render={<a href={HELP_URL} target="_blank" rel="noreferrer" />}>
              <HelpIcon />
              <span>{t("help")}</span>
              <ExternalLinkIcon />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
