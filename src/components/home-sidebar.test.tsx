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
const workspace = vi.hoisted(() => ({ switching: false }));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaceSwitching: () => workspace.switching,
  useWorkspaces: () => ({ status: "disabled" }),
}));
vi.mock("@/components/create-patient-dialog", () => ({ CreatePatientDialog: () => null }));
const navigation = vi.hoisted(() => ({ pathname: "/", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useParams: () => ({ org: "acme", workspace: "ws1" }),
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => new URLSearchParams(),
}));

const PATIENTS = Array.from({ length: SIDEBAR_PATIENT_COUNT + 2 }, (_, i) => ({
  registryKey: `p-${i}`,
  patient: { id: `p-${i}`, name: `Patient ${i}` },
}));

function renderWith(children: React.ReactNode) {
  return render(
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
  workspace.switching = false;
  window.localStorage.clear();
});

describe("HomeSidebar", () => {
  it("lists the first five patients, without a link to all of them", () => {
    renderWith(<HomeSidebar />);

    expect(SIDEBAR_PATIENT_COUNT).toBe(5);
    expect(screen.getByRole("link", { name: /Patient 0/ }).getAttribute("href")).toBe(
      "/acme/workspaces/ws1/patients/p-0",
    );
    expect(screen.getByRole("link", { name: /Patient 4/ })).toBeTruthy();
    expect(screen.queryByText("Patient 5")).toBeNull();
    expect(screen.queryByText(messages.patientSwitcher.viewAll)).toBeNull();
    expect(screen.queryByText(String(PATIENTS.length))).toBeNull();
  });

  it("lists recently opened patients first under Recent patients", async () => {
    window.localStorage.setItem("recentPatients.acme/ws1", JSON.stringify(["p-6", "p-2"]));
    renderWith(<HomeSidebar />);

    expect(screen.getByText(messages.patientSwitcher.recentPatients)).toBeTruthy();
    await screen.findByRole("link", { name: /Patient 6/ });
    const names = screen.getAllByText(/^Patient \d$/).map((label) => label.textContent);
    expect(names).toEqual(["Patient 6", "Patient 2", "Patient 0", "Patient 1", "Patient 3"]);
  });

  it("separates Patients from Create patient", () => {
    const { container } = renderWith(<HomeSidebar />);

    const patients = screen.getByRole("link", { name: messages.patientSwitcher.patients });
    const separator = container.querySelector(
      '[data-slot="sidebar-header"] [data-slot="sidebar-separator"]',
    );
    const create = screen.getByRole("button", { name: messages.patientSwitcher.createPatient });
    if (!separator) throw new Error("no separator");
    expect(
      patients.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      separator.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("links Patients to the list, active there", () => {
    navigation.pathname = "/acme/workspaces/ws1/patients";
    renderWith(<HomeSidebar />);

    const patients = screen.getByRole("link", { name: messages.patientSwitcher.patients });
    expect(patients.getAttribute("href")).toBe("/acme/workspaces/ws1/patients");
    expect(patients.getAttribute("data-active")).not.toBeNull();
  });

  it("leaves Patients inactive elsewhere", () => {
    navigation.pathname = "/acme/models";
    renderWith(<HomeSidebar />);

    const patients = screen.getByRole("link", { name: messages.patientSwitcher.patients });
    expect(patients.getAttribute("data-active")).toBeNull();
  });

  it("shows a skeleton instead of the patients while a workspace switch is in flight", () => {
    workspace.switching = true;
    const { container } = renderWith(<HomeSidebar />);

    expect(container.querySelector('[data-slot="patient-list-skeleton"]')).not.toBeNull();
    expect(screen.queryByText("Patient 0")).toBeNull();
    expect(screen.queryByText(String(PATIENTS.length))).toBeNull();
  });

  it("disables creating a patient while a workspace switch is in flight", () => {
    const createButton = () =>
      screen.getByRole("button", { name: messages.patientSwitcher.createPatient });
    renderWith(<HomeSidebar />);
    expect(createButton().hasAttribute("disabled")).toBe(false);
    cleanup();

    workspace.switching = true;
    renderWith(<HomeSidebar />);

    expect(createButton().hasAttribute("disabled")).toBe(true);
  });

  it("lists Patients and Create patient, with Models above Help in the footer", () => {
    renderWith(<HomeSidebar />);

    const labels = [
      messages.patientSwitcher.patients,
      messages.patientSwitcher.createPatient,
      messages.models.navLabel,
      messages.navActions.help,
    ];
    const [home, create, models, help] = labels.map((label) => screen.getAllByText(label)[0]);
    expect(home.compareDocumentPosition(create) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(create.compareDocumentPosition(models) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(models.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByRole("link", { name: messages.models.navLabel }).getAttribute("href")).toBe(
      "/acme/models",
    );
    expect(
      screen
        .getByRole("link", {
          name: `${messages.navActions.help} ${messages.externalLink.opensInNewTab}`,
        })
        .getAttribute("target"),
    ).toBe("_blank");
  });
});
