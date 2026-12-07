// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeSidebar, SIDEBAR_PATIENT_COUNT } from "@/components/home-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { PatientProvider } from "@/contexts/patient-provider";
import messages from "../../messages/en.json";

vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients: vi.fn() }));
vi.mock("@/components/nav-user", () => ({ NavUser: () => null }));
vi.mock("@/components/workspace-switcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("@/components/create-patient-dialog", () => ({ CreatePatientDialog: () => null }));
const navigation = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => new URLSearchParams(),
}));

const PATIENTS = Array.from({ length: SIDEBAR_PATIENT_COUNT + 2 }, (_, i) => ({
  registryKey: `p-${i}`,
  patient: { id: `p-${i}`, name: `Patient ${i}` },
}));

function renderWith(children: React.ReactNode) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PatientProvider initialPatients={PATIENTS} activePatientId={null}>
        <SidebarProvider>{children}</SidebarProvider>
      </PatientProvider>
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  navigation.pathname = "/";
});

describe("HomeSidebar", () => {
  it("lists the first patients, then a link to all of them with their count", () => {
    renderWith(<HomeSidebar />);

    expect(screen.getByRole("link", { name: /Patient 0/ }).getAttribute("href")).toBe(
      "/patients/p-0",
    );
    expect(screen.queryByText(`Patient ${SIDEBAR_PATIENT_COUNT}`)).toBeNull();
    const viewAll = screen.getByRole("link", { name: messages.patientSwitcher.viewAll });
    expect(viewAll.getAttribute("href")).toBe("/patients");
    expect(screen.getByText(String(PATIENTS.length))).toBeTruthy();
  });
});
