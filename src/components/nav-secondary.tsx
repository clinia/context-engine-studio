"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import React from "react";

import { settingsHref } from "@/components/settings/settings-sidebar";
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { HelpIcon } from "@/components/ui/icons/help";
import { SettingsIcon } from "@/components/ui/icons/settings";

/** Settings and help, then `children` as extra menu items. */
export function NavSecondary({
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof SidebarGroup>) {
  const t = useTranslations("navActions");
  const pathname = usePathname();

  return (
    <SidebarGroup {...props}>
      <SidebarGroupContent>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href={settingsHref("/settings/models", pathname)} />}>
              <SettingsIcon />
              <span>{t("settings")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton
              render={<a href="https://docs.clinia.com" target="_blank" rel="noreferrer" />}
            >
              <HelpIcon />
              <span>{t("help")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          {children}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
