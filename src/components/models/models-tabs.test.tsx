// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ModelsTabs } from "@/components/models/models-tabs";
import messages from "../../../messages/en.json";

const navigation = vi.hoisted(() => ({ pathname: "/acme/models" }));
vi.mock("next/navigation", () => ({
  usePathname: () => navigation.pathname,
  useParams: () => ({ org: "acme", workspace: "ws1" }),
}));

afterEach(cleanup);

function renderTabs() {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ModelsTabs />
    </NextIntlClientProvider>,
  );
}

describe("ModelsTabs", () => {
  it("marks the tab of the current path as active", () => {
    navigation.pathname = "/acme/models";
    renderTabs();

    const link = screen.getByRole("link", { name: messages.models.connectionsTab });
    expect(link.getAttribute("href")).toBe("/acme/models");
    expect(link.getAttribute("aria-current")).toBe("page");
  });
});
