// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { PatientsTable } from "@/components/patients-table";
import { SidebarProvider } from "@/components/ui/sidebar";
import { PatientProvider } from "@/contexts/patient-provider";
import type { PatientListItem } from "@/lib/context-engine-client/actions";
import messages from "../../messages/en.json";

vi.mock("@/lib/context-engine-client/actions", () => ({ listPatients: vi.fn() }));
vi.mock("@/components/create-patient-dialog", () => ({ CreatePatientDialog: () => null }));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaces: () => ({ status: "disabled" }),
}));
const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn(), search: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/workspaces/ws1/patients",
  useParams: () => ({ org: "acme", workspace: "ws1" }),
  useRouter: () => ({ push: navigation.push, refresh: navigation.refresh }),
  useSearchParams: () => new URLSearchParams(navigation.search),
}));

const patient = (id: string, name: string) =>
  ({ registryKey: id, patient: { id, name } }) as PatientListItem;
const PATIENTS = [
  patient("p-2", "Carla Diaz"),
  patient("p-1", "Ada Lovelace"),
  patient("p-3", "Bruno Costa"),
];

function renderTable(patients = PATIENTS, unavailable = false) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PatientProvider
        initialPatients={patients}
        initialUnavailable={unavailable}
        activePatientId={null}
      >
        <SidebarProvider>
          <PatientsTable />
        </SidebarProvider>
      </PatientProvider>
    </NextIntlClientProvider>,
  );
}

/** The patient ID of each body row, in order. */
const ids = () =>
  screen
    .getAllByRole("row")
    .slice(1)
    .map((row) => within(row).getAllByRole("cell")[1].textContent);

const search = () => screen.getByRole("textbox", { name: messages.patientsTable.search });

describe("PatientsTable", () => {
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
    navigation.search = "";
    window.history.replaceState(null, "", "/acme/workspaces/ws1/patients");
  });

  it("lists every patient by name, A to Z, with the count", () => {
    renderTable();

    expect(ids()).toEqual(["p-1", "p-3", "p-2"]);
    expect(screen.getByText("3 patients")).toBeTruthy();
  });

  it("filters by name or ID, marks the match, and keeps the query in the URL", () => {
    renderTable();

    fireEvent.change(search(), { target: { value: "cost" } });
    expect(ids()).toEqual(["p-3"]);
    expect(screen.getByText("Cost").tagName).toBe("MARK");
    expect(screen.getByText("1 of 3 patients")).toBeTruthy();
    expect(window.location.search).toBe("?q=cost");

    fireEvent.change(search(), { target: { value: "P-3" } });
    expect(ids()).toEqual(["p-3"]);
  });

  it("starts from the query in the URL", () => {
    navigation.search = "q=ada";
    renderTable();

    expect(ids()).toEqual(["p-1"]);
  });

  it("says what matched nothing, in the table", () => {
    renderTable();

    fireEvent.change(search(), { target: { value: "nobody" } });

    expect(screen.getByRole("status").textContent).toBe("No patients match “nobody”.");
  });

  it("focuses the search with /, clears it with Esc, and opens the first match with Enter", () => {
    renderTable();

    fireEvent.keyDown(window, { key: "/" });
    expect(document.activeElement).toBe(search());

    fireEvent.change(search(), { target: { value: "carla" } });
    fireEvent.keyDown(search(), { key: "Escape" });
    expect((search() as HTMLInputElement).value).toBe("");

    fireEvent.change(search(), { target: { value: "carla" } });
    fireEvent.keyDown(search(), { key: "Enter" });
    expect(navigation.push).toHaveBeenCalledWith("/acme/workspaces/ws1/patients/p-2");
  });

  it("moves between the search and the rows with the arrow keys", () => {
    renderTable();
    const [, first, second] = screen.getAllByRole("row");

    fireEvent.keyDown(search(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: "ArrowUp" });
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(search());
  });

  it("opens a patient from its row", () => {
    renderTable();

    fireEvent.click(screen.getByText("Carla Diaz"));
    expect(navigation.push).toHaveBeenCalledWith("/acme/workspaces/ws1/patients/p-2");
  });

  it("offers to create the first patient when there are none", () => {
    renderTable([]);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(messages.home.emptyTitleNoWorkspace)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Create patient" })).toHaveLength(1);
    expect(screen.queryByRole("textbox", { name: messages.patientsTable.search })).toBeNull();
  });

  it("offers a retry instead when the patients could not be read", () => {
    renderTable([], true);

    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getByText(messages.home.unavailableTitle)).toBeTruthy();
    expect(screen.queryByText(messages.home.emptyTitleNoWorkspace)).toBeNull();
    expect(screen.queryByRole("button", { name: "Create patient" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: messages.home.retry }));
    expect(navigation.refresh).toHaveBeenCalled();
  });
});
