"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { AddPatientDataButton } from "@/components/add-patient-data-dialog";
import { NavChats } from "@/components/nav-chats";
import { NavMain } from "@/components/nav-main";
import { NavSecondary } from "@/components/nav-secondary";
import { NavUser } from "@/components/nav-user";
import { NavVfs } from "@/components/nav-vfs";
import { NavDeletePatient } from "@/components/nav-delete-patient";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { ResizableSidebarRail } from "@/components/resizable-sidebar";
import { HomeIcon } from "@/components/ui/icons/home";
import { StacksIcon } from "@/components/ui/icons/stacks";
import { Sidebar, SidebarContent, SidebarFooter, SidebarHeader } from "@/components/ui/sidebar";
import { usePatient } from "@/contexts/patient-provider";
import { useVfsRoute } from "@/hooks/use-vfs-route";
import { UploadIcon } from "@/components/ui/icons/upload";
import { AddCommentIcon } from "@/components/ui/icons/add-comment";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const t = useTranslations("ingestions");
  const tResolution = useTranslations("resolution");
  const tChat = useTranslations("chat");
  const tHome = useTranslations("home");
  const { activePatient } = usePatient();
  const { selectedPath, selectFile } = useVfsRoute();
  const router = useRouter();
  const pathname = usePathname();

  // Each click starts a fresh chat — generated client-side now, mapping to a
  // engine session later. The id is minted on click (not at render) to avoid a
  // hydration mismatch from a server/client id divergence.
  const startChat = React.useCallback(() => {
    const patientId = activePatient?.registryKey;
    if (!patientId) return;
    router.push(`/patients/${encodeURIComponent(patientId)}/chat/${crypto.randomUUID()}`);
  }, [activePatient?.registryKey, router]);

  const patientPath = activePatient
    ? `/patients/${encodeURIComponent(activePatient.registryKey)}`
    : undefined;
  const ingestionsUrl = patientPath && `${patientPath}/ingestions`;
  const resolutionUrl = patientPath && `${patientPath}/resolution`;

  const navMain = [
    { title: tHome("navLabel"), url: "/", icon: <HomeIcon /> },
    {
      title: tChat("newChat"),
      onClick: startChat,
      icon: <AddCommentIcon />,
    },
    {
      title: t("navLabel"),
      url: ingestionsUrl,
      isActive: ingestionsUrl !== undefined && pathname === ingestionsUrl,
      icon: <UploadIcon />,
    },
    {
      title: tResolution("navLabel"),
      url: resolutionUrl,
      isActive: resolutionUrl !== undefined && pathname === resolutionUrl,
      icon: <StacksIcon />,
    },
  ];

  return (
    <Sidebar className="border-r-0" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher />
        {activePatient && (
          <AddPatientDataButton
            patientId={activePatient.registryKey}
            variant="secondary"
            size="sm"
            className="w-full justify-start gap-2 hover:bg-[color-mix(in_srgb,var(--secondary),var(--foreground)_4%)] [&_svg]:text-accent"
          />
        )}
        <NavMain items={navMain} />
      </SidebarHeader>
      <SidebarContent>
        <NavChats key={`chats-${activePatient?.registryKey ?? "none"}`} />
        <NavVfs
          key={activePatient?.registryKey ?? "none"}
          selectedPath={selectedPath}
          onSelectFile={selectFile}
        />
      </SidebarContent>
      <SidebarFooter>
        <NavSecondary className="p-0">
          <NavDeletePatient />
        </NavSecondary>
        <NavUser />
      </SidebarFooter>
      <ResizableSidebarRail />
    </Sidebar>
  );
}
