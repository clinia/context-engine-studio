// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ShellSkeleton } from "@/components/shell-skeleton";
import { modelsHref } from "@/lib/routes";
import messages from "../../messages/en.json";

vi.mock("@/components/nav-user", () => ({ NavUser: () => <div data-testid="nav-user" /> }));
vi.mock("@/components/workspace-switcher", () => ({
  WorkspaceSwitcher: () => <div data-testid="workspace-switcher" />,
}));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaces: () => ({ status: "loading" }),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme",
  useParams: () => ({ org: "acme" }),
}));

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
});

describe("ShellSkeleton", () => {
  it("keeps the workspace switcher, Models, Help, the user menu and the sidebar trigger", () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ShellSkeleton />
      </NextIntlClientProvider>,
    );

    expect(screen.getByTestId("workspace-switcher")).toBeTruthy();
    expect(screen.getByRole("link", { name: messages.models.navLabel }).getAttribute("href")).toBe(
      modelsHref("acme"),
    );
    expect(
      screen.getByRole("link", {
        name: `${messages.navActions.help} ${messages.externalLink.opensInNewTab}`,
      }),
    ).toBeTruthy();
    expect(screen.getByTestId("nav-user")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Toggle Sidebar" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toBe(messages.loading.label);
  });
});
