// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CopyLinkButton } from "@/components/copy-link-button";
import { LinkIcon } from "@/components/ui/icons/link";
import messages from "../../messages/en.json";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

const t = messages.copyLink;
const writeText = vi.fn<(text: string) => Promise<void>>();

function renderButton() {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <CopyLinkButton />
    </NextIntlClientProvider>,
  );
  return screen.getByRole("button", { name: t.label });
}

beforeEach(() => {
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  window.history.replaceState(null, "", "/acme/ws1/patients/p1?path=%2Fa#top");
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("CopyLinkButton", () => {
  it("copies the page's full URL, search and hash included, then confirms", async () => {
    const button = renderButton();

    await act(async () => fireEvent.click(button));

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/acme/ws1/patients/p1?path=%2Fa#top`,
    );
    expect(toast.success).toHaveBeenCalledWith(t.copied);
  });

  it("leaves out the params only the studio reads", async () => {
    window.history.replaceState(
      null,
      "",
      "/acme/ws1/patients/p1?_rsc=abc&path=%2Fa&workspace=ws2&unavailable=refused&tab=notes",
    );
    const button = renderButton();

    await act(async () => fireEvent.click(button));

    expect(writeText).toHaveBeenCalledWith(
      `${window.location.origin}/acme/ws1/patients/p1?path=%2Fa&tab=notes`,
    );
  });

  it("shows the link icon until a copy", () => {
    renderButton();

    const linkPath = render(<LinkIcon />)
      .container.querySelector("path")
      ?.getAttribute("d");
    const idle = screen.getByTestId("copy-link-idle").querySelector("path")?.getAttribute("d");
    expect(idle).toBe(linkPath);
  });

  it("shows the check for a moment after copying, starting again on each copy", async () => {
    vi.useFakeTimers();
    const button = renderButton();
    expect(screen.getByTestId("copy-link-idle")).toBeTruthy();

    await act(async () => fireEvent.click(button));
    expect(screen.getByTestId("copy-link-copied")).toBeTruthy();

    act(() => vi.advanceTimersByTime(1_500));
    await act(async () => fireEvent.click(button));
    act(() => vi.advanceTimersByTime(1_500));
    expect(screen.getByTestId("copy-link-copied")).toBeTruthy();

    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByTestId("copy-link-idle")).toBeTruthy();
  });

  it("stops the reset when it unmounts", async () => {
    vi.useFakeTimers();
    const clearTimeout = vi.spyOn(window, "clearTimeout");
    const button = renderButton();
    await act(async () => fireEvent.click(button));
    clearTimeout.mockClear();

    cleanup();

    expect(clearTimeout).toHaveBeenCalled();
  });

  it("says so when the clipboard refuses", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const button = renderButton();

    await act(async () => fireEvent.click(button));

    expect(toast.error).toHaveBeenCalledWith(t.failed);
    expect(toast.success).not.toHaveBeenCalled();
  });
});
