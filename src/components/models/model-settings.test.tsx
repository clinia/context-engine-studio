// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ConnectionFormDialog } from "@/components/models/connection-form-dialog";
import { ModelSettings } from "@/components/models/model-settings";
import { SidebarProvider } from "@/components/ui/sidebar";
import type { ConnectionView, ModelSettingsView } from "@/lib/models/types";
import messages from "../../../messages/en.json";

const actions = vi.hoisted(() => ({
  saveConnection: vi.fn(async () => ({ ok: true, data: "a" })),
  deleteConnection: vi.fn(async () => ({ ok: true, data: true })),
  testConnection: vi.fn(),
  getModelSettings: vi.fn(),
}));
vi.mock("@/lib/models/actions", () => actions);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

const t = messages.modelSettings;

const connection: ConnectionView = {
  connectionId: "a",
  kind: "anthropic",
  label: "Team key",
  values: {},
  secrets: { api_key: "0001" },
  lastTest: { status: "failed", reason: "auth", testedAt: "2026-11-01T00:00:00.000Z" },
  opens: true,
  usedBy: ["chat"],
};

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

// The select measures its trigger and the sidebar reads the viewport; jsdom has neither.
beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("ModelSettings", () => {
  it("asks for a first connection when there is none", () => {
    renderWithIntl(
      <SidebarProvider>
        <ModelSettings view={{ connections: [], defaultChoice: null }} />
      </SidebarProvider>,
    );

    expect(screen.getByText(t.emptyTitle)).toBeTruthy();
    expect(screen.getByRole("button", { name: t.addConnection })).toBeTruthy();
  });

  it("lists a connection with its key hint, last test and whether new chats start on it", () => {
    const view: ModelSettingsView = {
      connections: [connection],
      defaultChoice: { connectionId: "a", model: "claude-opus-4-8" },
    };
    renderWithIntl(
      <SidebarProvider>
        <ModelSettings view={view} />
      </SidebarProvider>,
    );
    const table = within(screen.getByRole("table"));

    expect(table.getByText("Team key")).toBeTruthy();
    expect(table.getByText("ends in 0001")).toBeTruthy();
    expect(table.getByText(t.status.failed)).toBeTruthy();
    expect(table.getByText(t.reason.auth)).toBeTruthy();
    expect(table.getByText(t.defaultForNewChats)).toBeTruthy();
  });
});

describe("ConnectionFormDialog", () => {
  it("leaves the stored key out of an edit unless one is typed", async () => {
    renderWithIntl(<ConnectionFormDialog open onOpenChange={() => {}} existing={connection} />);
    const key = screen.getByLabelText(t.fields.api_key) as HTMLInputElement;

    expect(key.type).toBe("password");
    expect(key.value).toBe("");
    expect(screen.getByText("Leave empty to keep the key ending in 0001")).toBeTruthy();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.save })));

    expect(actions.saveConnection).toHaveBeenCalledWith("a", {
      kind: "anthropic",
      label: "Team key",
      values: {},
    });
  });

  it("shows a field error from the save next to its field", async () => {
    actions.saveConnection.mockResolvedValueOnce({
      ok: false,
      error: { message: "invalid", fields: [{ field: "api_key", message: "key is required" }] },
    } as never);
    renderWithIntl(<ConnectionFormDialog open onOpenChange={() => {}} />);

    await act(async () => fireEvent.click(screen.getByRole("button", { name: t.save })));

    expect(screen.getByText("key is required")).toBeTruthy();
  });
});
