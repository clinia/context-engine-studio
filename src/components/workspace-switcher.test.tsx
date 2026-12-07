// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceProvider } from "@/components/workspace-provider";
import { WorkspaceSwitcher } from "@/components/workspace-switcher";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ listWorkspaces: vi.fn(), selectWorkspace: vi.fn() }));
vi.mock("@/lib/workspaces/actions", () => actions);
const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ usePathname: () => "/", useRouter: () => router }));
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
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <WorkspaceProvider initial={initial}>
        <SidebarProvider>
          <WorkspaceSwitcher />
        </SidebarProvider>
      </WorkspaceProvider>
    </NextIntlClientProvider>,
  );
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
  actions.selectWorkspace.mockResolvedValue({ ok: true, data: undefined });
});

afterEach(() => {
  cleanup();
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

  it("lists the workspaces under their organization, with the console link", async () => {
    renderSwitcher();
    await openMenu();

    expect(await screen.findByText("Beta")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: /Main/ })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: new RegExp(t.manageInConsole) }).getAttribute("href"),
    ).toBe("https://console.example.test");
  });

  it("marks a workspace that cannot be issued as unavailable", async () => {
    renderSwitcher();
    await openMenu();

    const sandbox = await screen.findByRole("menuitem", { name: /Sandbox/ });
    expect(sandbox.textContent).toContain(t.unavailable);
    expect(sandbox.getAttribute("aria-disabled")).toBe("true");
  });

  it("selects another workspace", async () => {
    renderSwitcher();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: /Main/ }));

    await waitFor(() => expect(actions.selectWorkspace).toHaveBeenCalledWith("ws3"));
    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain("Main");
    await waitFor(() => expect(router.refresh).toHaveBeenCalled());
  });

  it("goes back to the previous workspace when the selection fails", async () => {
    actions.selectWorkspace.mockResolvedValue({ ok: false, error: "workspace_not_found" });
    renderSwitcher();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: /Main/ }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t.selectFailed));
    expect(screen.getByTestId("workspace-switcher-trigger").textContent).toContain("Prod");
    expect(router.refresh).not.toHaveBeenCalled();
  });

  it("renders nothing when the list could not be read", () => {
    renderSwitcher({ ok: false, error: "workspaces_unavailable" });

    expect(screen.queryByTestId("workspace-switcher-trigger")).toBeNull();
  });
});
