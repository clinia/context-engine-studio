"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";

import { AddPatientDataButton } from "@/components/add-patient-data-dialog";
import { NavChats } from "@/components/nav-chats";
import { NavMain } from "@/components/nav-main";
import { NavSecondary } from "@/components/nav-secondary";
import { NavUser } from "@/components/nav-user";
import { NavVfs } from "@/components/nav-vfs";
import { NavDeletePatient } from "@/components/nav-delete-patient";
import { useWorkspaceSwitching } from "@/components/workspace-provider";
import { PatientHeaderSkeleton, SidebarGroupSkeleton } from "@/components/workspace-skeletons";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { PatientAvatar } from "@/components/patient-switcher";
import { ResizableSidebarRail } from "@/components/resizable-sidebar";
import { GroupIcon } from "@/components/ui/icons/group";
import { StacksIcon } from "@/components/ui/icons/stacks";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import { patientLabel, usePatient } from "@/contexts/patient-provider";
import { useVfsRoute } from "@/hooks/use-vfs-route";
import { useScope } from "@/hooks/use-scope";
import { recordPatientVisit } from "@/lib/recent-patients";
import { patientHref, patientsHref } from "@/lib/routes";
import { UploadIcon } from "@/components/ui/icons/upload";
import { AddCommentIcon } from "@/components/ui/icons/add-comment";

export function AppSidebar({ ...props }: React.ComponentProps<typeof Sidebar>) {
  const t = useTranslations("ingestions");
  const tResolution = useTranslations("resolution");
  const tChat = useTranslations("chat");
  const tSwitcher = useTranslations("patientSwitcher");
  const { activePatient } = usePatient();
  const switching = useWorkspaceSwitching();
  const { selectedPath, selectFile } = useVfsRoute();
  const router = useRouter();
  const pathname = usePathname();
  const scope = useScope();
  const activePatientKey = activePatient?.registryKey;

  React.useEffect(() => {
    if (activePatientKey) recordPatientVisit(scope, activePatientKey);
  }, [scope, activePatientKey]);

  // Each click starts a fresh chat — generated client-side now, mapping to a
  // engine session later. The id is minted on click (not at render) to avoid a
  // hydration mismatch from a server/client id divergence.
  const startChat = React.useCallback(() => {
    const patientId = activePatient?.registryKey;
    if (!patientId) return;
    router.push(patientHref(scope, patientId, `chats/${crypto.randomUUID()}`));
  }, [activePatient?.registryKey, router, scope]);

  const patientPath = activePatient ? patientHref(scope, activePatient.registryKey) : undefined;
  const ingestionsUrl = activePatient
    ? patientHref(scope, activePatient.registryKey, "ingestions")
    : undefined;
  const resolutionUrl = activePatient
    ? patientHref(scope, activePatient.registryKey, "resolutions")
    : undefined;

  const patientsList = patientsHref(scope);
  const navMain = [
    {
      title: tSwitcher("patients"),
      url: patientsList,
      isActive: pathname === patientsList,
      icon: <GroupIcon />,
    },
  ];

  const navPatient = [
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
        <NavMain items={navMain} />
        {switching && activePatient && (
          <>
            <SidebarSeparator />
            <PatientHeaderSkeleton className="h-8 px-2" />
          </>
        )}
        {!switching && activePatient && patientPath && (
          <>
            <SidebarSeparator />
            <SidebarGroup className="p-0">
              <SidebarGroupLabel
                className="h-auto gap-2 py-1 hover:bg-sidebar-foreground/4 hover:text-sidebar-foreground"
                render={
                  <Link
                    href={patientPath}
                    aria-current={pathname === patientPath ? "page" : undefined}
                  />
                }
              >
                <PatientAvatar item={activePatient} size="sm" />
                <span className="truncate">{patientLabel(activePatient)}</span>
              </SidebarGroupLabel>
              <AddPatientDataButton
                patientId={activePatient.registryKey}
                variant="secondary"
                size="sm"
                className="w-full justify-start gap-2 hover:bg-[color-mix(in_srgb,var(--secondary),var(--foreground)_4%)] [&_svg]:text-accent"
              />
              <NavMain items={navPatient} />
              <SidebarMenu>
                <NavDeletePatient />
              </SidebarMenu>
            </SidebarGroup>
            <SidebarSeparator />
          </>
        )}
      </SidebarHeader>
      <SidebarContent className="scrollbar-visible">
        {switching ? (
          <>
            <SidebarGroupSkeleton />
            <SidebarGroupSkeleton rows={5} />
          </>
        ) : (
          <>
            <NavChats key={`chats-${activePatient?.registryKey ?? "none"}`} />
            <NavVfs
              key={activePatient?.registryKey ?? "none"}
              selectedPath={selectedPath}
              onSelectFile={selectFile}
            />
          </>
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavSecondary className="p-0" />
        <NavUser />
      </SidebarFooter>
      <ResizableSidebarRail />
    </Sidebar>
  );
}
