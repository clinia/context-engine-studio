// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NavChats } from "@/components/nav-chats";
import { SidebarProvider } from "@/components/ui/sidebar";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({
  listChats: vi.fn(),
  deleteChat: vi.fn(),
  renameChat: vi.fn(),
}));
vi.mock("@/lib/chat/actions", () => actions);
const navigation = vi.hoisted(() => ({ chatId: "c2", push: vi.fn() }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ org: "acme", workspace: "ws1", id: navigation.chatId }),
  useRouter: () => ({ push: navigation.push }),
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/contexts/patient-provider", () => ({
  usePatient: () => ({ activePatient: { registryKey: "p1" } }),
}));

const t = messages.navChats;
const CHATS = [
  { chatId: "c1", title: "Current medications", updatedAt: "2026-11-26T10:00:00Z" },
  { chatId: "c2", title: "Allergies", updatedAt: "2026-11-25T10:00:00Z" },
];

function renderNavChats() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <NavChats />
      </SidebarProvider>
    </NextIntlClientProvider>,
  );
}

async function deleteFromMenu(title: string) {
  fireEvent.contextMenu(await screen.findByRole("link", { name: title }));
  fireEvent.click(await screen.findByRole("menuitem", { name: t.delete }));
  const dialog = await screen.findByRole("alertdialog");
  fireEvent.click(within(dialog).getByRole("button", { name: t.confirmDelete }));
  return dialog;
}

async function startRename(title: string) {
  fireEvent.contextMenu(await screen.findByRole("link", { name: title }));
  fireEvent.click(await screen.findByRole("menuitem", { name: t.rename }));
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  actions.listChats.mockResolvedValue({ ok: true, data: CHATS });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  navigation.chatId = "c2";
});

describe("NavChats", () => {
  it("deletes a chat from its right-click menu, after confirming", async () => {
    actions.deleteChat.mockResolvedValue({ ok: true, data: true });
    renderNavChats();

    await deleteFromMenu("Current medications");

    await waitFor(() =>
      expect(screen.queryByRole("link", { name: "Current medications" })).toBeNull(),
    );
    expect(actions.deleteChat).toHaveBeenCalledWith("p1", "c1");
    expect(screen.getByRole("link", { name: "Allergies" })).toBeTruthy();
    expect(navigation.push).not.toHaveBeenCalled();
  });

  it("leaves the open chat once it is deleted", async () => {
    actions.deleteChat.mockResolvedValue({ ok: true, data: true });
    renderNavChats();

    await deleteFromMenu("Allergies");

    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith("/acme/workspaces/ws1/patients/p1"),
    );
  });

  it("keeps the chat and says so when the delete fails", async () => {
    actions.deleteChat.mockResolvedValue({ ok: false, error: "boom" });
    renderNavChats();

    const dialog = await deleteFromMenu("Current medications");

    expect(await within(dialog).findByText(t.deleteFailed)).toBeTruthy();
    // The open dialog hides the sidebar from the accessibility tree.
    expect(screen.getByRole("link", { name: "Current medications", hidden: true })).toBeTruthy();
  });

  it("offers the same menu from the chat's more-actions button", async () => {
    actions.deleteChat.mockResolvedValue({ ok: true, data: true });
    renderNavChats();

    fireEvent.click(
      await screen.findByRole("button", {
        name: t.actions.replace("{title}", "Current medications"),
      }),
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: t.delete }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: t.confirmDelete }));

    await waitFor(() => expect(actions.deleteChat).toHaveBeenCalledWith("p1", "c1"));
  });

  it("renames a chat in place, saving on Enter", async () => {
    actions.renameChat.mockResolvedValue({ ok: true, data: "Medication review" });
    renderNavChats();

    await startRename("Current medications");
    const input = screen.getByRole("textbox", { name: t.renameLabel });
    expect((input as HTMLInputElement).value).toBe("Current medications");
    fireEvent.change(input, { target: { value: "  Medication review " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByRole("link", { name: "Medication review" })).toBeTruthy();
    expect(actions.renameChat).toHaveBeenCalledTimes(1);
    expect(actions.renameChat).toHaveBeenCalledWith("p1", "c1", "Medication review");
  });

  it.each([
    ["Escape", (input: HTMLElement) => fireEvent.keyDown(input, { key: "Escape" }), "New name"],
    ["an empty title", (input: HTMLElement) => fireEvent.keyDown(input, { key: "Enter" }), "  "],
    ["an unchanged title", (input: HTMLElement) => fireEvent.blur(input), "Current medications"],
  ])("cancels a rename on %s", async (_, finish, typed) => {
    renderNavChats();

    await startRename("Current medications");
    const input = screen.getByRole("textbox", { name: t.renameLabel });
    fireEvent.change(input, { target: { value: typed } });
    finish(input);

    expect(await screen.findByRole("link", { name: "Current medications" })).toBeTruthy();
    expect(actions.renameChat).not.toHaveBeenCalled();
  });

  it("restores the title and says so when a rename fails", async () => {
    actions.renameChat.mockResolvedValue({ ok: false, error: "boom" });
    renderNavChats();

    await startRename("Current medications");
    const input = screen.getByRole("textbox", { name: t.renameLabel });
    fireEvent.change(input, { target: { value: "Medication review" } });
    fireEvent.blur(input);

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t.renameFailed));
    expect(screen.getByRole("link", { name: "Current medications" })).toBeTruthy();
  });

  it("opens a chat in a new tab from its right-click menu", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    renderNavChats();

    fireEvent.contextMenu(await screen.findByRole("link", { name: "Allergies" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: t.openInNewTab }));

    expect(open).toHaveBeenCalledWith(
      "/acme/workspaces/ws1/patients/p1/chats/c2",
      "_blank",
      "noopener",
    );
  });
});
