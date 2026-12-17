// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SidebarProvider } from "@/components/ui/sidebar";
import { WorkspaceContent } from "@/components/workspace-scope";
import messages from "../../messages/en.json";

const workspace = vi.hoisted(() => ({ switching: false }));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaceKey: () => "w1",
  useWorkspaceSwitching: () => workspace.switching,
}));

function renderContent() {
  const tree = () => (
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <WorkspaceContent>
          <div data-testid="page">
            <input aria-label="Draft" />
          </div>
        </WorkspaceContent>
      </SidebarProvider>
    </NextIntlClientProvider>
  );
  const view = render(tree());
  return {
    setSwitching(switching: boolean) {
      workspace.switching = switching;
      act(() => view.rerender(tree()));
    },
  };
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
  vi.unstubAllGlobals();
  workspace.switching = false;
});

describe("WorkspaceContent", () => {
  it("hides the page behind a skeleton while switching", () => {
    const { setSwitching } = renderContent();
    expect(screen.queryByRole("status")).toBeNull();

    setSwitching(true);

    expect(screen.getByTestId("page").style.display).toBe("none");
    expect(screen.getByRole("status").textContent).toBe(messages.loading.label);
    expect(screen.getByRole("button", { name: "Toggle Sidebar" })).toBeTruthy();
  });

  it("keeps the page's state when a switch fails", () => {
    const { setSwitching } = renderContent();
    fireEvent.change(screen.getByLabelText("Draft"), { target: { value: "half-written note" } });

    setSwitching(true);
    setSwitching(false);

    expect(screen.getByTestId("page").style.display).not.toBe("none");
    expect((screen.getByLabelText("Draft") as HTMLInputElement).value).toBe("half-written note");
    expect(screen.queryByRole("status")).toBeNull();
  });
});
