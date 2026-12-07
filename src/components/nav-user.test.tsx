// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NavUser } from "@/components/nav-user";
import { SidebarProvider } from "@/components/ui/sidebar";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ getAccount: vi.fn(), signOut: vi.fn() }));
vi.mock("@/lib/account/actions", () => actions);
const toast = vi.hoisted(() => ({ error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const t = messages.navUser;
const ACCOUNT = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  image: null,
  profileUrl: "https://console.example.test/account",
  securityUrl: "https://console.example.test/account/security",
};

function renderNavUser() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <NavUser />
      </SidebarProvider>
    </NextIntlClientProvider>,
  );
}

async function openMenu() {
  fireEvent.click(await screen.findByTestId("nav-user-trigger"));
}

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  actions.getAccount.mockResolvedValue(ACCOUNT);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("NavUser", () => {
  it("shows the user's name, email and initials", async () => {
    renderNavUser();

    const trigger = await screen.findByTestId("nav-user-trigger");
    expect(trigger.textContent).toContain("Ada Lovelace");
    expect(trigger.textContent).toContain("ada@example.com");
    expect(trigger.textContent).toContain("AL");
  });

  it("shows the email alone when the user has no name", async () => {
    actions.getAccount.mockResolvedValue({ ...ACCOUNT, name: "" });
    renderNavUser();

    const trigger = await screen.findByTestId("nav-user-trigger");
    expect(trigger.textContent).toContain("ada@example.com");
    expect(trigger.textContent).toContain("AE");
  });

  it("links the profile and security pages to the console", async () => {
    renderNavUser();
    await openMenu();

    expect((await screen.findByRole("menuitem", { name: t.profile })).getAttribute("href")).toBe(
      ACCOUNT.profileUrl,
    );
    expect(screen.getByRole("menuitem", { name: t.security }).getAttribute("href")).toBe(
      ACCOUNT.securityUrl,
    );
  });

  it("signs out, then goes to the page the action returns", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    actions.signOut.mockResolvedValue({
      ok: true,
      data: "https://console.example.test/auth/sign-out",
    });
    renderNavUser();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: t.signOut }));

    await waitFor(() =>
      expect(assign).toHaveBeenCalledWith("https://console.example.test/auth/sign-out"),
    );
  });

  it("stays on the studio when the studio sign-out fails", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    actions.signOut.mockResolvedValue({ ok: false, error: "sign_out_failed" });
    renderNavUser();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: t.signOut }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t.signOutFailed));
    expect(assign).not.toHaveBeenCalled();
  });

  it("renders nothing when sign-in is disabled", async () => {
    actions.getAccount.mockResolvedValue(null);
    renderNavUser();

    await waitFor(() => expect(actions.getAccount).toHaveBeenCalled());
    expect(screen.queryByTestId("nav-user-trigger")).toBeNull();
  });
});
