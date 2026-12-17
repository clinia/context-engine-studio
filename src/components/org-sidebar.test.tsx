// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OrgSidebar } from "@/components/org-sidebar";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { WorkspacesState } from "@/components/workspace-provider";
import messages from "../../messages/en.json";

const navigation = vi.hoisted(() => ({
  pathname: "/acme/workspaces",
  params: { org: "acme" } as { org?: string },
  search: "",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useParams: () => navigation.params,
  useRouter: () => ({ push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(navigation.search),
}));
const state = vi.hoisted(() => ({ value: { status: "disabled" } as WorkspacesState }));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaces: () => state.value,
  useWorkspaceSwitching: () => false,
}));
vi.mock("@/components/nav-user", () => ({ NavUser: () => <p>account menu</p> }));
vi.mock("next/link", () => ({
  default: ({ prefetch, ...props }: React.ComponentProps<"a"> & { prefetch?: boolean | null }) => (
    <a data-prefetch={String(prefetch)} {...props} />
  ),
}));

const t = messages.navWorkspaces;
const ACME = { id: "org1", name: "Acme", slug: "acme" };
const BETA = { id: "org2", name: "Beta", slug: "beta" };
const workspace = (
  id: string,
  name: string,
  org = ACME,
  { status = "active", issuable = true }: { status?: string; issuable?: boolean } = {},
) => ({ id, name, url: `https://${id}.w.example.test`, status, org, issuable });
type Workspace = ReturnType<typeof workspace>;

function ready(workspaces: Workspace[]): WorkspacesState {
  return {
    status: "ready",
    workspaces,
    active: null,
    switching: null,
    select: () => {},
    consoleUrl: "https://console.example.test",
  };
}

function renderSidebar() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <OrgSidebar />
      </SidebarProvider>
    </NextIntlClientProvider>,
  );
}

/** The organization's name above Workspaces, if shown. */
function orgLabel() {
  return document.querySelector('[data-slot="sidebar-group-label"]');
}

function workspacesItem() {
  return screen.getByRole("link", { name: t.workspaces });
}

function subItems() {
  const item = workspacesItem().closest("li");
  return item ? within(item).queryAllByRole("listitem") : [];
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  cleanup();
  navigation.search = "";
  vi.unstubAllGlobals();
  navigation.pathname = "/acme/workspaces";
  navigation.params = { org: "acme" };
  state.value = { status: "disabled" };
});

describe("OrgSidebar on an organization's pages", () => {
  it("shows the picker, Workspaces, Models, Help and the account menu", () => {
    state.value = ready([workspace("ws1", "Prod")]);
    renderSidebar();

    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain(
      messages.workspaceSwitcher.selectWorkspace,
    );
    expect(workspacesItem().getAttribute("href")).toBe("/acme/workspaces");
    expect(workspacesItem().getAttribute("data-active")).not.toBeNull();
    const models = screen.getByRole("link", { name: messages.models.navLabel });
    expect(models.getAttribute("href")).toBe("/acme/models");
    expect(models.getAttribute("data-active")).toBeNull();
    expect(screen.getByRole("link", { name: new RegExp(messages.navActions.help) })).toBeTruthy();
    expect(screen.getByText("account menu")).toBeTruthy();
  });

  it("marks Models active on the Models page, and Workspaces not", () => {
    navigation.pathname = "/acme/models";
    state.value = ready([workspace("ws1", "Prod")]);
    renderSidebar();

    expect(
      screen.getByRole("link", { name: messages.models.navLabel }).getAttribute("data-active"),
    ).not.toBeNull();
    expect(workspacesItem().getAttribute("data-active")).toBeNull();
  });

  it("lists the organization's workspaces under Workspaces, without prefetching them", () => {
    state.value = ready([
      workspace("ws1", "Prod"),
      workspace("ws2", "Old", ACME, { status: "disabled" }),
      workspace("ws9", "Elsewhere", BETA),
    ]);
    renderSidebar();

    const items = subItems();
    expect(items.map((item) => item.textContent)).toEqual(["Prod", "Old"]);
    const prod = within(items[0]).getByRole("link", { name: "Prod" });
    expect(prod.getAttribute("href")).toBe("/acme/workspaces/ws1/patients");
    expect(prod.dataset.prefetch).toBe("false");
    expect(within(items[1]).queryByRole("link")).toBeNull();
    expect(within(items[1]).getByText("Old").closest("[aria-disabled]")).not.toBeNull();
  });

  it("keeps the selection page's next in its links", () => {
    navigation.search = "next=%2Fpatients%2Fp1";
    state.value = ready([workspace("ws1", "Prod")]);
    renderSidebar();

    const prod = within(subItems()[0]).getByRole("link", { name: "Prod" });
    expect(prod.getAttribute("href")).toBe("/acme/workspaces/ws1/patients/p1");
    expect(
      screen.getByRole("link", { name: messages.navWorkspaces.workspaces }).getAttribute("href"),
    ).toBe("/acme/workspaces?next=%2Fpatients%2Fp1");
  });

  it("lists five workspaces, then More to the organization's list", () => {
    state.value = ready(
      ["a", "b", "c", "d", "e", "f"].map((id) => workspace(`ws-${id}`, `Workspace ${id}`)),
    );
    renderSidebar();

    const items = subItems();
    expect(items).toHaveLength(6);
    expect(items[4].textContent).toBe("Workspace e");
    const more = within(items[5]).getByRole("link", { name: t.more });
    expect(more.getAttribute("href")).toBe("/acme/workspaces");
  });

  it("shows no More with five workspaces or fewer", () => {
    state.value = ready(
      ["a", "b", "c", "d", "e"].map((id) => workspace(`ws-${id}`, `Workspace ${id}`)),
    );
    renderSidebar();

    expect(subItems()).toHaveLength(5);
    expect(screen.queryByRole("link", { name: t.more })).toBeNull();
  });

  it("says the workspaces could not be loaded", () => {
    state.value = { status: "failed", retry: () => {} };
    renderSidebar();

    expect(subItems().map((item) => item.textContent)).toEqual([t.unavailable]);
  });

  it("lists every organization's workspaces in the picker", async () => {
    state.value = ready([workspace("ws1", "Prod"), workspace("ws9", "Elsewhere", BETA)]);
    renderSidebar();

    fireEvent.click(screen.getByTestId("workspace-switcher-trigger"));

    expect(await screen.findByRole("menuitem", { name: /Prod/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Elsewhere/ })).toBeTruthy();
    expect(subItems().map((item) => item.textContent)).toEqual(["Prod"]);
  });

  it("names the organization above Workspaces", () => {
    state.value = ready([workspace("ws1", "Prod"), workspace("ws9", "Elsewhere", BETA)]);
    renderSidebar();

    const label = orgLabel();
    if (!label) throw new Error("no organization label");
    expect(label.textContent).toBe("Acme");
    expect(
      label.compareDocumentPosition(workspacesItem()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("names the organization by its slug until the list has its name", () => {
    state.value = { status: "loading" };
    renderSidebar();

    expect(orgLabel()?.textContent).toBe("acme");
  });

  it("names the organization by its slug when no workspace belongs to it", () => {
    state.value = ready([workspace("ws9", "Elsewhere", BETA)]);
    renderSidebar();

    expect(orgLabel()?.textContent).toBe("acme");
  });

  it("hides Models when the user has no organization", () => {
    state.value = ready([]);
    renderSidebar();

    expect(screen.queryByRole("link", { name: messages.models.navLabel })).toBeNull();
  });
});

describe("OrgSidebar on the selection page", () => {
  beforeEach(() => {
    navigation.pathname = "/";
    navigation.params = {};
  });

  it("shows the picker, Workspaces to the selection page without a list, Help and the account menu", () => {
    state.value = ready([workspace("ws1", "Prod"), workspace("ws9", "Elsewhere", BETA)]);
    renderSidebar();

    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain(
      messages.workspaceSwitcher.selectWorkspace,
    );
    expect(workspacesItem().getAttribute("href")).toBe("/");
    expect(workspacesItem().getAttribute("data-active")).not.toBeNull();
    expect(subItems()).toHaveLength(0);
    expect(orgLabel()).toBeNull();
    expect(screen.queryByRole("link", { name: messages.models.navLabel })).toBeNull();
    expect(screen.getByRole("link", { name: new RegExp(messages.navActions.help) })).toBeTruthy();
    expect(screen.getByText("account menu")).toBeTruthy();
  });

  it("lists every organization's workspaces in the picker", async () => {
    state.value = ready([workspace("ws1", "Prod"), workspace("ws9", "Elsewhere", BETA)]);
    renderSidebar();

    fireEvent.click(screen.getByTestId("workspace-switcher-trigger"));

    await waitFor(() => expect(screen.getByRole("menuitem", { name: /Elsewhere/ })).toBeTruthy());
    expect(screen.getByRole("menuitem", { name: /Prod/ })).toBeTruthy();
  });
});
