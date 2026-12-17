// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NavUser } from "@/components/nav-user";
import { SidebarProvider } from "@/components/ui/sidebar";
import messages from "../../messages/en.json";

const actions = vi.hoisted(() => ({ getAccount: vi.fn() }));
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
  signOutUrl: "https://console.example.test/auth/sign-out",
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

  it("links the profile and security pages to the console, in the same tab", async () => {
    renderNavUser();
    await openMenu();

    const profile = await screen.findByRole("menuitem", { name: t.profile });
    const security = screen.getByRole("menuitem", { name: t.security });
    expect(profile.getAttribute("href")).toBe(ACCOUNT.profileUrl);
    expect(security.getAttribute("href")).toBe(ACCOUNT.securityUrl);
    for (const item of [profile, security]) {
      expect(item.getAttribute("target")).toBeNull();
      expect(item.getAttribute("rel")).toBeNull();
    }
  });

  it("ends the studio session, then goes to the console's sign-out page", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true })));
    vi.stubGlobal("fetch", fetch);
    renderNavUser();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: t.signOut }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith(ACCOUNT.signOutUrl));
    expect(fetch).toHaveBeenCalledWith("/auth/sign-out", { method: "POST" });
  });

  it.each([
    ["refuses it", () => Promise.resolve(new Response(null, { status: 403 }))],
    ["cannot be reached", () => Promise.reject(new TypeError("offline"))],
  ])("stays on the studio when the studio sign-out %s", async (_, answer) => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    vi.stubGlobal("fetch", vi.fn(answer));
    renderNavUser();
    await openMenu();

    fireEvent.click(await screen.findByRole("menuitem", { name: t.signOut }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(t.signOutFailed));
    expect(assign).not.toHaveBeenCalled();
  });

  it("shows the last account at once when mounted again, while it reads it again", async () => {
    renderNavUser();
    await screen.findByTestId("nav-user-trigger");
    cleanup();
    actions.getAccount.mockReturnValue(new Promise(() => {}));

    renderNavUser();

    expect(screen.getByTestId("nav-user-trigger").textContent).toContain("Ada Lovelace");
  });

  it("renders nothing when sign-in is disabled", async () => {
    actions.getAccount.mockResolvedValue(null);
    renderNavUser();

    await waitFor(() => expect(actions.getAccount).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByTestId("nav-user-trigger")).toBeNull());
  });
});
