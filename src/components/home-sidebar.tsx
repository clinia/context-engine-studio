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
import { HomeIcon } from "@/components/ui/icons/home";
import { ViewListIcon } from "@/components/ui/icons/view-list";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import { patientLabel, usePatient } from "@/contexts/patient-provider";

/** How many patients the home sidebar lists before "View all". */
export const SIDEBAR_PATIENT_COUNT = 10;

/** The sidebar outside a patient: the first patients, and a way to see or create them all. */
export function HomeSidebar(props: React.ComponentProps<typeof Sidebar>) {
  const t = useTranslations("home");
  const tSwitcher = useTranslations("patientSwitcher");
  const pathname = usePathname();
  const { patients } = usePatient();
  const [createOpen, setCreateOpen] = React.useState(false);

  const navMain = [
    { title: t("navLabel"), url: "/", isActive: pathname === "/", icon: <HomeIcon /> },
    { title: tSwitcher("createPatient"), onClick: () => setCreateOpen(true), icon: <AddIcon /> },
  ];

  return (
    <Sidebar className="border-r-0" {...props}>
      <SidebarHeader>
        <WorkspaceSwitcher />
        <NavMain items={navMain} />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupLabel>{tSwitcher("patients")}</SidebarGroupLabel>
          <SidebarGroupContent>
            <SidebarMenu>
              {patients.slice(0, SIDEBAR_PATIENT_COUNT).map((patient) => (
                <SidebarMenuItem key={patient.registryKey}>
                  <SidebarMenuButton
                    tooltip={patientLabel(patient)}
                    render={<Link href={`/patients/${encodeURIComponent(patient.registryKey)}`} />}
                  >
                    <PatientAvatar item={patient} size="sm" />
                    <span>{patientLabel(patient)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
              <SidebarMenuItem>
                <SidebarMenuButton
                  isActive={pathname === "/patients"}
                  render={<Link href="/patients" />}
                >
                  <ViewListIcon />
                  <span>{tSwitcher("viewAll")}</span>
                </SidebarMenuButton>
                <SidebarMenuBadge>{patients.length}</SidebarMenuBadge>
              </SidebarMenuItem>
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
