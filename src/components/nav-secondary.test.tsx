// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NavSecondary } from "@/components/nav-secondary";
import { SidebarProvider } from "@/components/ui/sidebar";
import messages from "../../messages/en.json";

const navigation = vi.hoisted(() => ({ params: { org: "acme" } as { org?: string } }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/models",
  useParams: () => navigation.params,
}));
vi.mock("@/components/workspace-provider", () => ({
  useWorkspaces: () => ({ status: "disabled" }),
}));

function renderNav() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <SidebarProvider>
        <NavSecondary />
      </SidebarProvider>
    </NextIntlClientProvider>,
  );
}

/** Whether `a` comes before `b` in the document. */
const precedes = (a: Element, b: Element) =>
  Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("NavSecondary", () => {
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
    navigation.params = { org: "acme" };
  });

  it("sets Models and Help apart with a separator above Models", () => {
    const { container } = renderNav();

    const separators = container.querySelectorAll('[data-slot="sidebar-separator"]');
    expect(separators).toHaveLength(1);
    expect(precedes(separators[0], screen.getByText(messages.models.navLabel))).toBe(true);
  });

  it("keeps the separator above Help when Models is hidden", () => {
    navigation.params = {};
    const { container } = renderNav();

    expect(screen.queryByText(messages.models.navLabel)).toBeNull();
    const separator = container.querySelector('[data-slot="sidebar-separator"]');
    if (!separator) throw new Error("no separator");
    expect(precedes(separator, screen.getByText(messages.navActions.help))).toBe(true);
  });
});
