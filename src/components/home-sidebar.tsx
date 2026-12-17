"use client";

import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";

import { CreatePatientDialog } from "@/components/create-patient-dialog";
import { NavMain } from "@/components/nav-main";
import { NavSecondary } from "@/components/nav-secondary";
import { NavUser } from "@/components/nav-user";
import { PatientAvatar } from "@/components/patient-switcher";
import { ResizableSidebarRail } from "@/components/resizable-sidebar";
import { AddIcon } from "@/components/ui/icons/add";
import { GroupIcon } from "@/components/ui/icons/group";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
} from "@/components/ui/sidebar";
import { useWorkspaceSwitching } from "@/components/workspace-provider";
import { PatientListSkeleton } from "@/components/workspace-skeletons";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { patientLabel, usePatient } from "@/contexts/patient-provider";
import { useRecentPatients } from "@/hooks/use-recent-patients";
import { useScope } from "@/hooks/use-scope";
import { recentFirst } from "@/lib/recent-patients";
import { patientHref, patientsHref } from "@/lib/routes";

/** How many patients the sidebar lists under Recent patients. */
export const SIDEBAR_PATIENT_COUNT = 5;

/** The sidebar outside a patient: Patients, Create patient, and the recent patients. */
export function HomeSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const tSwitcher = useTranslations("patientSwitcher");
  const pathname = usePathname();
  const scope = useScope();
  const patientsList = patientsHref(scope);
  const { patients } = usePatient();
  const switching = useWorkspaceSwitching();
  const [createOpen, setCreateOpen] = React.useState(false);
  const recentKeys = useRecentPatients(scope);
  const loading = switching || recentKeys === null;
  const shown = loading ? [] : recentFirst(patients, recentKeys, SIDEBAR_PATIENT_COUNT);

  const navMain = [
    {
      title: tSwitcher("patients"),
      url: patientsList,
      isActive: pathname === patientsList,
      icon: <GroupIcon />,
    },
  ];
  const navCreate = [
    {
      title: tSwitcher("createPatient"),
      onClick: () => setCreateOpen(true),
      icon: <AddIcon />,
      disabled: switching,
    },
  ];

  return (
    <Sidebar className="border-r-0" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher />
        <NavMain items={navMain} />
        <SidebarSeparator />
        <NavMain items={navCreate} />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>{tSwitcher("recentPatients")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {loading && (
                <li>
                  <PatientListSkeleton />
                </li>
              )}
              {shown.map((patient) => (
                <SidebarMenuItem key={patient.registryKey}>
                  <SidebarMenuButton
                    tooltip={patientLabel(patient)}
                    render={<Link href={patientHref(scope, patient.registryKey)} />}
                  >
                    <PatientAvatar item={patient} size="sm" />
                    <span>{patientLabel(patient)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <NavSecondary className="p-0" />
        <NavUser />
      </SidebarFooter>
      <ResizableSidebarRail />
      <CreatePatientDialog open={createOpen} onOpenChange={setCreateOpen} />
    </Sidebar>
  );
}
