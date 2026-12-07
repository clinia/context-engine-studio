// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HomeView } from "@/components/home-view";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { WorkspacesState } from "@/components/workspace-provider";
import { PatientProvider } from "@/contexts/patient-provider";
import type { PatientListItem } from "@/lib/context-engine-client/actions";
import messages from "../../messages/en.json";

vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients: vi.fn() }));
vi.mock("@/components/create-patient-dialog", () => ({ CreatePatientDialog: () => null }));
const workspaces = vi.hoisted(() => ({ state: { status: "disabled" } as WorkspacesState }));
vi.mock("@/components/workspace-provider", () => ({ useWorkspaces: () => workspaces.state }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));

function renderHome(patients: PatientListItem[], unavailable = false) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PatientProvider
        initialPatients={patients}
        initialUnavailable={unavailable}
        activePatientId={null}
      >
        <SidebarProvider>
          <HomeView />
        </SidebarProvider>
      </PatientProvider>
    </NextIntlClientProvider>,
  );
}

const ACME = {
  id: "ws1",
  name: "Acme dev",
  url: "https://ws1.w.example.test",
  status: "ready",
  org: { id: "org1", name: "Acme", slug: "acme" },
  issuable: true,
};

describe("HomeView", () => {
  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    workspaces.state = { status: "disabled" };
  });

  it("offers to create the first patient of the selected workspace", () => {
    workspaces.state = {
      status: "ready",
      workspaces: [ACME],
      active: ACME,
      select: vi.fn(),
      consoleUrl: "https://console.example.test",
    };

    renderHome([]);

    expect(screen.getByText("No patients in Acme dev yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create patient" })).toBeTruthy();
  });

  it("offers to create the first patient without sign-in", () => {
    renderHome([]);

    expect(screen.getByText("No patients yet")).toBeTruthy();
  });

  it("points to the patients when there are some", () => {
    renderHome([
      { registryKey: "p-1", patient: { id: "p-1", name: "Patient 1" } } as PatientListItem,
    ]);

    expect(screen.getByText("Open a patient")).toBeTruthy();
  });

  it("offers a retry instead of creating a patient when the list could not be read", () => {
    renderHome([], true);

    expect(screen.getByText(messages.home.unavailableTitle)).toBeTruthy();
    expect(screen.getByRole("button", { name: messages.home.retry })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create patient" })).toBeNull();
  });
});
