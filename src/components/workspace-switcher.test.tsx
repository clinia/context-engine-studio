// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceProvider } from "@/components/workspace-provider";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ listWorkspaces: vi.fn() }));
vi.mock("@/lib/workspaces/actions", () => actions);
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const navigation = vi.hoisted(() => ({ pathname: "/acme/workspaces/ws1/patients" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => router,
}));
const { toast } = vi.hoisted(() => ({ toast: { error: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));

const t = messages.workspaceSwitcher;
const ACME = { id: "org1", name: "Acme", slug: "acme" };
const BETA = { id: "org2", name: "Beta", slug: "beta" };
const workspace = (id: string, name: string, org = ACME, issuable = true) => ({
  id,
  name,
  url: `https://${id}.w.example.test`,
  status: "active",
  org,
  issuable,
});
const WORKSPACES = [
  workspace("ws1", "Prod"),
  workspace("ws2", "Sandbox", ACME, false),
  workspace("ws3", "Main", BETA),
  { ...workspace("ws4", "Archive", BETA), status: "disabled" },
];

const LISTED = {
  ok: true,
  data: {
    workspaces: WORKSPACES,
    activeId: "ws1",
    consoleUrl: "https://console.example.test",
    linked: null,
  },
} as const;

function renderSwitcher(
  initial: React.ComponentProps<typeof WorkspaceProvider>["initial"] = LISTED,
) {
  const tree = () => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <WorkspaceProvider initial={initial}>
        <SidebarProvider>
          <WorkspaceSwitcher />
        </SidebarProvider>
      </WorkspaceProvider>
    </NextIntlClientProvider>
  );
  const view = render(tree());
  return { rerender: () => view.rerender(tree()) };
}

async function openMenu() {
  fireEvent.click(await screen.findByTestId("workspace-switcher-trigger"));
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
  navigation.pathname = "/acme/workspaces/ws1/patients";
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("WorkspaceSwitcher", () => {
  it("shows the active workspace and its organization", async () => {
    renderSwitcher();

    const trigger = await screen.findByTestId("workspace-switcher-trigger");
    expect(trigger.textContent).toContain("Prod");
    expect(trigger.textContent).toContain("Acme");
  });

  it("shows the active workspace's initials in the trigger, and a glyph without one", async () => {
    renderSwitcher();
    expect((await screen.findByTestId("workspace-switcher-avatar")).textContent).toBe("P");

    cleanup();
    navigation.pathname = "/acme/models";
    renderSwitcher();
    const avatar = await screen.findByTestId("workspace-switcher-avatar");
    expect(avatar.textContent).toBe("");
    expect(avatar.querySelector("svg")).not.toBeNull();
  });

  it("shows each workspace's initials in a square before its name", async () => {
    renderSwitcher();
    await openMenu();

    const item = await screen.findByRole("menuitem", { name: /Sandbox/ });
    const avatar = item.querySelector('[data-testid="workspace-avatar"]');
    expect(avatar?.textContent).toBe("S");
    expect(avatar?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.getAllByTestId("workspace-avatar").map((square) => square.textContent)).toEqual([
      "P",
      "S",
      "M",
      "A",
    ]);
  });

  it("lists the workspaces under their organization, with the console link", async () => {
    renderSwitcher();
    await openMenu();

    expect(await screen.findByText("Beta")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Main/ })).toBeTruthy();
    const link = screen.getByRole("menuitem", { name: t.manageInConsole });
    expect(link.getAttribute("href")).toBe("https://console.example.test");
    expect(link.getAttribute("target")).toBeNull();
    expect(link.querySelector("svg")).toBeNull();
  });

  it("marks a workspace that cannot be issued as unavailable", async () => {
    renderSwitcher();
    await openMenu();

    const sandbox = await screen.findByRole("menuitem", { name: /Sandbox/ });
    expect(sandbox.textContent).toContain(t.unavailable);
    expect(sandbox.getAttribute("aria-disabled")).toBe("true");
  });

  it("marks a disabled workspace as disabled", async () => {
    renderSwitcher();
    await openMenu();

    const archive = await screen.findByRole("menuitem", { name: /Archive/ });
    expect(archive.textContent).toContain(t.disabled);
    expect(archive.getAttribute("aria-disabled")).toBe("true");
  });

  it("opens another workspace by its path", async () => {
    renderSwitcher();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: /Main/ }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/beta/workspaces/ws3/patients"));
  });

  it("shows the workspace the browser navigated to", async () => {
    const view = renderSwitcher();
    const trigger = await screen.findByTestId("workspace-switcher-trigger");
    expect(trigger.textContent).toContain("Prod");

    navigation.pathname = "/beta/workspaces/ws3";
    view.rerender();

    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain("Main");
    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain("Beta");
  });

  it("asks to select a workspace outside a workspace path", async () => {
    navigation.pathname = "/acme";
    renderSwitcher();

    const trigger = await screen.findByTestId("workspace-switcher-trigger");
    expect(trigger.textContent).toContain(t.selectWorkspace);
  });

  it("lists every organization's workspaces on an organization's page and opens one by its path", async () => {
    navigation.pathname = "/acme/models";
    renderSwitcher();
    await openMenu();

    expect(await screen.findByRole("menuitem", { name: /Prod/ })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Main/ })).toBeTruthy();
    expect(screen.getByText("Beta")).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: /Prod/ }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith("/acme/workspaces/ws1/patients"));
  });

  it("opens the selection page from All workspaces, in the same tab", async () => {
    renderSwitcher();
    await openMenu();

    const item = await screen.findByRole("menuitem", { name: t.allWorkspaces });
    expect(item.getAttribute("href")).toBeNull();
    fireEvent.click(item);

    expect(router.push).toHaveBeenCalledWith("/");
  });

  it.each(["/", "/acme/workspaces"])(
    "hides All workspaces on the selection page at %s",
    async (path) => {
      navigation.pathname = path;
      renderSwitcher();
      await openMenu();

      expect(await screen.findByRole("menuitem", { name: t.manageInConsole })).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: t.allWorkspaces })).toBeNull();
    },
  );

  it("marks a workspace whose organization has no usable path as unavailable", async () => {
    const reserved = workspace("ws5", "Lab", { id: "org3", name: "Models Inc", slug: "models" });
    renderSwitcher({ ok: true, data: { ...LISTED.data, workspaces: [...WORKSPACES, reserved] } });
    await openMenu();

    const lab = await screen.findByRole("menuitem", { name: /Lab/ });
    expect(lab.textContent).toContain(t.unavailable);
    expect(lab.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows a glyph in the square of a workspace without initials", async () => {
    const blank = workspace("ws6", " ", BETA);
    renderSwitcher({ ok: true, data: { ...LISTED.data, workspaces: [...WORKSPACES, blank] } });
    await openMenu();

    const squares = await screen.findAllByTestId("workspace-avatar");
    const square = squares[squares.length - 1];
    expect(square.textContent).toBe("");
    expect(square.querySelector("svg")).not.toBeNull();
  });

  it("renders nothing when the list could not be read", () => {
    renderSwitcher({ ok: false, error: "workspaces_unavailable" });

    expect(screen.queryByTestId("workspace-switcher-trigger")).toBeNull();
  });
});
