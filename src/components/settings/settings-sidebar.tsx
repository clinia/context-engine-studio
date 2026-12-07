"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";

import { ResizableSidebarRail } from "@/components/resizable-sidebar";
import { ArrowBackIcon } from "@/components/ui/icons/arrow-back";
import { SmartToyIcon } from "@/components/ui/icons/smart-toy";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";

/** Where the settings were opened from: a studio path in `?from=`, else `/`. */
export function settingsReturnPath(from: string | null): string {
  return from?.startsWith("/") && !from.startsWith("//") && !from.startsWith("/settings")
    ? from
    : "/";
}

/** The settings path `href`, carrying where the settings were opened from. */
export function settingsHref(href: string, from: string | null): string {
  return from ? `${href}?from=${encodeURIComponent(from)}` : href;
}

/** The sidebar while settings are open: a way back to the studio, then each settings page. */
export function SettingsSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const t = useTranslations("settings");
  const pathname = usePathname();
  const from = useSearchParams().get("from");

  const items = [{ title: t("models"), url: "/settings/models", icon: <SmartToyIcon /> }];

  return (
    <Sidebar className="border-r-0" {...props}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton render={<Link href={settingsReturnPath(from)} />}>
              <ArrowBackIcon />
              <span>{t("back")}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>{t("title")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {items.map((item) => (
                <SidebarMenuItem key={item.url}>
                  <SidebarMenuButton
                    isActive={pathname === item.url}
                    render={<Link href={settingsHref(item.url, from)} />}
                  >
                    {item.icon}
                    <span>{item.title}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <ResizableSidebarRail />
    </Sidebar>
  );
}
