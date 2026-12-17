// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatPanel } from "@/components/chat/chat-panel";
import messages from "../../../messages/en.json";

const transport = vi.hoisted(() => ({ options: [] as unknown[] }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  DefaultChatTransport: class {
    constructor(options: unknown) {
      transport.options.push(options);
    }
  },
}));
vi.mock("@ai-sdk/react", () => ({
  useChat: () => ({
    messages: [],
    sendMessage: vi.fn(),
    status: "ready",
    error: undefined,
    stop: vi.fn(),
  }),
}));
vi.mock("next/navigation", () => ({
  useParams: () => ({ org: "acme", workspace: "ws1" }),
}));
vi.mock("@/lib/chat/actions", () => ({ saveChat: vi.fn() }));
vi.mock("@/lib/models/actions", () => ({
  listChatModels: () => new Promise(() => {}),
}));
vi.mock("@/components/page-header", () => ({ PageHeader: () => null }));
vi.mock("@/components/chat/chat-model-picker", () => ({ ChatModelPicker: () => null }));
vi.mock("@/components/patient-breadcrumb", () => ({ PatientBreadcrumb: () => null }));
vi.mock("@/components/patient-page-actions", () => ({ PatientPageActions: () => null }));
vi.mock("@/components/chat/composer", () => ({ Composer: () => null }));
vi.mock("@/components/chat/chat-message", () => ({
  ChatMessage: () => null,
  MessageRow: () => null,
  TokenUsage: () => null,
  sumUsage: () => undefined,
}));

afterEach(() => {
  cleanup();
  transport.options.length = 0;
});

describe("ChatPanel", () => {
  it("posts to the patient's chat API under the page's workspace", () => {
    Element.prototype.scrollIntoView = () => {};
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ChatPanel patientId="mrn 1" chatId="c1" initialMessages={[]} initialModel={null} />
      </NextIntlClientProvider>,
    );

    expect(transport.options).toContainEqual({
      api: "/acme/workspaces/ws1/api/patients/mrn%201/chat",
      body: { chatId: "c1" },
    });
  });

  it("shows a scrollbar on the transcript when it overflows", () => {
    Element.prototype.scrollIntoView = () => {};
    const { container } = render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ChatPanel patientId="mrn-1" chatId="c1" initialMessages={[]} initialModel={null} />
      </NextIntlClientProvider>,
    );

    const transcript = container.querySelector(".overflow-y-auto");
    expect(transcript?.classList.contains("scrollbar-visible")).toBe(true);
  });
});
