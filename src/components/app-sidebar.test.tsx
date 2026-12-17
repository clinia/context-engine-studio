// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AppSidebar } from "@/components/app-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import { PatientProvider } from "@/contexts/patient-provider";
import { readRecentPatients } from "@/lib/recent-patients";
import { HELP_URL } from "@/lib/routes";
import messages from "../../messages/en.json";

vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients: vi.fn() }));
const workspace = vi.hoisted(() => ({ switching: false }));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaceSwitching: () => workspace.switching,
  useWorkspaces: () => ({ status: "disabled" }),
}));
vi.mock("@/components/nav-user", () => ({ NavUser: () => null }));
vi.mock("@/components/nav-chats", () => ({ NavChats: () => <p>chats</p> }));
vi.mock("@/components/nav-vfs", () => ({ NavVfs: () => null }));
vi.mock("@/components/workspace-switcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("@/components/delete-patient-dialog", () => ({ DeletePatientDialog: () => null }));
vi.mock("@/components/add-patient-data-dialog", () => ({
  AddPatientDataButton: () => <button type="button">{messages.patientIngest.addSubmit}</button>,
}));
vi.mock("@/hooks/use-vfs-route", () => ({
  useVfsRoute: () => ({ selectedPath: null, selectFile: vi.fn() }),
}));
const navigation = vi.hoisted(() => ({
  pathname: "/acme/workspaces/ws1/patients/p-1",
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useRouter: () => ({ push: navigation.push }),
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ org: "acme", workspace: "ws1" }),
}));

const PATIENTS = [{ registryKey: "p-1", patient: { id: "p-1", name: "Ada Lovelace" } }];

function renderSidebar() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PatientProvider initialPatients={PATIENTS} activePatientId="p-1">
        <SidebarProvider>
          <AppSidebar />
        </SidebarProvider>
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
  window.localStorage.clear();
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  navigation.pathname = "/acme/workspaces/ws1/patients/p-1";
  workspace.switching = false;
});

describe("AppSidebar", () => {
  it("orders the navigation: Patients, the patient items, then Models above Help", () => {
    renderSidebar();

    const labels = [
      messages.patientSwitcher.patients,
      "Ada Lovelace",
      messages.patientIngest.addSubmit,
      messages.chat.newChat,
      messages.ingestions.navLabel,
      messages.resolution.navLabel,
      messages.navActions.deletePatient,
      messages.models.navLabel,
      messages.navActions.help,
    ];
    const elements = labels.map((label) => screen.getByText(label));
    elements.slice(1).forEach((element, i) => {
      const previous = elements[i];
      expect(
        previous.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
        `${labels[i + 1]} follows ${labels[i]}`,
      ).toBeTruthy();
    });
  });

  it("links the patient name to the patient root and Models to its page", () => {
    renderSidebar();

    expect(screen.getByRole("link", { name: /Ada Lovelace/ }).getAttribute("href")).toBe(
      "/acme/workspaces/ws1/patients/p-1",
    );
    expect(screen.getByRole("link", { name: messages.models.navLabel }).getAttribute("href")).toBe(
      "/acme/models",
    );
  });

  it("links Patients to the workspace's list, inactive on a patient's page", () => {
    renderSidebar();

    const patients = screen.getByRole("link", { name: messages.patientSwitcher.patients });
    expect(patients.getAttribute("href")).toBe("/acme/workspaces/ws1/patients");
    expect(patients.getAttribute("data-active")).toBeNull();
  });

  it("sets Delete patient apart from the chats and files below it", () => {
    const { container } = renderSidebar();

    const remove = screen.getByText(messages.navActions.deletePatient);
    const separator = [...container.querySelectorAll('[data-slot="sidebar-separator"]')].find(
      (element) => remove.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    if (!separator) throw new Error("no separator after Delete patient");
    expect(
      separator.compareDocumentPosition(screen.getByText("chats")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shows a scrollbar on the chats and files when they overflow", () => {
    const { container } = renderSidebar();

    const content = container.querySelector('[data-slot="sidebar-content"]');
    expect(content?.classList.contains("scrollbar-visible")).toBe(true);
  });

  it("remembers the open patient as recently opened in its workspace", () => {
    renderSidebar();

    expect(readRecentPatients({ org: "acme", workspace: "ws1" })).toEqual(["p-1"]);
  });

  it("opens Help in a new tab", () => {
    renderSidebar();

    const help = screen.getByRole("link", {
      name: `${messages.navActions.help} ${messages.externalLink.opensInNewTab}`,
    });
    expect(help.getAttribute("href")).toBe(HELP_URL);
    expect(help.getAttribute("target")).toBe("_blank");
  });

  it("shows no patient and no patient actions while a workspace switch is in flight", () => {
    workspace.switching = true;
    renderSidebar();

    expect(screen.queryByText("Ada Lovelace")).toBeNull();
    expect(screen.queryByText(messages.chat.newChat)).toBeNull();
    expect(screen.queryByText(messages.ingestions.navLabel)).toBeNull();
    expect(screen.queryByText(messages.resolution.navLabel)).toBeNull();
    expect(screen.getByRole("link", { name: messages.patientSwitcher.patients })).toBeTruthy();
    expect(screen.getByRole("link", { name: messages.models.navLabel })).toBeTruthy();
  });
});
