import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";
import type { Driver } from "@/core/driver";
import { capturingMetrics } from "@/core/observability/metrics/capture.fixture";
import { runWithTenant } from "@/core/scope";

const state = vi.hoisted(() => ({ driver: undefined as unknown, convertFails: false }));
vi.mock("@/core/request-scope", () => ({
  defineRouteHandler:
    (fn: (driver: unknown, ...args: unknown[]) => Promise<Response>) =>
    (...args: unknown[]) =>
      runWithTenant({ id: "ws1" }, () => fn(state.driver, ...args)),
}));
vi.mock("ai", async (importOriginal) => {
  const ai = await importOriginal<typeof import("ai")>();
  return {
    ...ai,
    convertToModelMessages: (...args: Parameters<typeof ai.convertToModelMessages>) =>
      state.convertFails
        ? Promise.reject(new Error("unconvertible"))
        : ai.convertToModelMessages(...args),
  };
});
vi.mock("@/lib/context-engine-client/actions", () => ({
  ingestSession: async () => ({ ok: true, data: undefined }),
}));

const { POST } = await import("./route");

type LanguageModelV4StreamPart =
  Awaited<ReturnType<MockLanguageModelV4["doStream"]>>["stream"] extends ReadableStream<infer P>
    ? P
    : never;

const TURNS = "clinia.studio.chat.turn.duration";
const FIRST_TEXT_TIMES = "clinia.studio.chat.time_to_first_token";

const USAGE = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const REPLY: LanguageModelV4StreamPart[] = [
  { type: "stream-start", warnings: [] },
  { type: "text-start", id: "t" },
  { type: "text-delta", id: "t", delta: "Hello" },
  { type: "text-end", id: "t" },
  { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage: USAGE },
];

function streamOf(parts: LanguageModelV4StreamPart[], { close = true } = {}) {
  return new ReadableStream<LanguageModelV4StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part);
      if (close) controller.close();
    },
  });
}

interface DriverOptions {
  parts?: LanguageModelV4StreamPart[];
  /** Leaves the model's stream open after `parts`. */
  open?: boolean;
  tools?: boolean;
  noModel?: boolean;
  /** The model settings change while the request runs. */
  settingsChanged?: boolean;
  /** Called when the MCP session closes. */
  onClose?: () => void;
}

function useDriver({ parts = REPLY, open = false, tools = true, ...opts }: DriverOptions = {}) {
  state.convertFails = false;
  const { metrics, measured } = capturingMetrics();
  const model = new MockLanguageModelV4({
    doStream: async () => ({ stream: streamOf(parts, { close: !open }) }),
  });
  state.driver = {
    getMetrics: () => metrics,
    getModels: async () => ({
      success: true,
      data: {
        languageModel: () => {
          if (opts.settingsChanged) throw new Error("connection gone");
          return model;
        },
      },
    }),
    getChatModels: () => ({
      resolve: async () =>
        opts.noModel ? undefined : { connectionId: "c1", model: "m1", kind: "openai" },
    }),
    getContextEngine: async () => ({
      mcp: {
        open: async () => {
          if (!tools) throw new Error("engine unreachable");
          return { tools: {}, systemPrompt: "system", close: async () => opts.onClose?.() };
        },
      },
    }),
  } as unknown as Driver;
  return measured;
}

const MESSAGES = [{ id: "m1", role: "user", parts: [{ type: "text", text: "Hi" }] }];

function chatRequest(body: unknown = { messages: MESSAGES }, signal?: AbortSignal) {
  return new Request("https://studio.test/acme/workspaces/ws1/api/patients/p1/chat", {
    method: "POST",
    body: JSON.stringify(body),
    signal,
  });
}

const params = (org = "acme", workspace = "ws1") => ({
  params: Promise.resolve({ org, workspace, patientId: "p1" }),
});
const ctx = params();

describe("POST /{org}/workspaces/{workspace}/api/patients/{patientId}/chat", () => {
  it.each([
    ["a reserved organization", "patients", "ws1"],
    ["a dotted organization", "robots.txt", "ws1"],
    ["a malformed organization", "%E0%A4%A", "ws1"],
    ["a malformed workspace", "acme", "%E0%A4%A"],
  ])("answers 404 for %s, without a turn", async (_, org, workspace) => {
    const measured = useDriver();
    const request = new Request(
      `https://studio.test/${org}/workspaces/${workspace}/api/patients/p1/chat`,
      { method: "POST", body: JSON.stringify({ messages: MESSAGES }) },
    );

    const response = await POST(request, params(org, workspace));

    expect(response.status).toBe(404);
    await expect(measured()).resolves.toEqual([]);
  });

  it("records a completed turn and its time to first token", async () => {
    const measured = useDriver();

    const response = await POST(chatRequest(), ctx);
    await response.text();

    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        name: TURNS,
        count: 1,
        attributes: {
          "tenant.id": "ws1",
          "studio.chat.end": "completed",
          "sli.outcome": "served",
          "studio.chat.tools": "available",
        },
      }),
      expect.objectContaining({
        name: FIRST_TEXT_TIMES,
        count: 1,
        attributes: { "tenant.id": "ws1", "studio.chat.tools": "available" },
      }),
    ]);
  });

  it("labels a turn whose tools did not open", async () => {
    const measured = useDriver({ tools: false });

    await (await POST(chatRequest(), ctx)).text();

    const points = await measured();
    expect(points.map((point) => point.attributes["studio.chat.tools"])).toEqual([
      "unavailable",
      "unavailable",
    ]);
  });

  it("records an errored turn once, as failed, with no time to first token", async () => {
    const measured = useDriver({
      parts: [
        { type: "stream-start", warnings: [] },
        { type: "error", error: new Error("boom") },
      ],
    });

    await (await POST(chatRequest(), ctx)).text();

    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        name: TURNS,
        count: 1,
        attributes: expect.objectContaining({
          "studio.chat.end": "errored",
          "sli.outcome": "failed",
        }),
      }),
    ]);
  });

  it("records a turn the browser left as aborted", async () => {
    const measured = useDriver({ parts: REPLY.slice(0, 3), open: true });
    const browser = new AbortController();

    const response = await POST(chatRequest(undefined, browser.signal), ctx);
    const reader = response.body!.getReader();
    await reader.read();
    browser.abort();
    await reader.cancel().catch(() => {});
    await vi.waitFor(async () => {
      const points = await measured();
      expect(points.filter((point) => point.name === TURNS)).toEqual([
        expect.objectContaining({
          attributes: expect.objectContaining({
            "studio.chat.end": "aborted",
            "sli.outcome": "served",
          }),
        }),
      ]);
    });
  });

  it("records a turn whose response the browser cancelled, without an abort signal", async () => {
    const measured = useDriver({ parts: REPLY.slice(0, 3), open: true });

    const response = await POST(chatRequest(), ctx);
    const reader = response.body!.getReader();
    await reader.read();
    await reader.cancel();

    await vi.waitFor(async () => {
      const points = await measured();
      expect(points.filter((point) => point.name === TURNS)).toEqual([
        expect.objectContaining({
          count: 1,
          attributes: expect.objectContaining({ "studio.chat.end": "aborted" }),
        }),
      ]);
    });
  });

  it.each<[string, { body?: unknown; driver?: DriverOptions }]>([
    ["a malformed body", { body: { nope: true } }],
    ["no configured model", { driver: { noModel: true } }],
  ])("records %s as a rejected, served turn", async (_, { body, driver }) => {
    const measured = useDriver(driver);

    const response = await POST(chatRequest(body), ctx);

    expect(response.status).toBe(400);
    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        name: TURNS,
        count: 1,
        attributes: { "tenant.id": "ws1", "studio.chat.end": "rejected", "sli.outcome": "served" },
      }),
    ]);
  });

  it("records a 503 as a rejected, failed turn", async () => {
    const measured = useDriver({ settingsChanged: true });

    const response = await POST(chatRequest(), ctx);

    expect(response.status).toBe(503);
    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        attributes: { "tenant.id": "ws1", "studio.chat.end": "rejected", "sli.outcome": "failed" },
      }),
    ]);
  });

  it("closes the MCP session when the turn fails before it streams", async () => {
    const onClose = vi.fn();
    const measured = useDriver({ onClose });
    state.convertFails = true;

    await expect(POST(chatRequest(), ctx)).rejects.toThrow("unconvertible");

    expect(onClose).toHaveBeenCalledOnce();
    await expect(measured()).resolves.toEqual([
      expect.objectContaining({
        name: TURNS,
        attributes: expect.objectContaining({ "studio.chat.end": "errored" }),
      }),
    ]);
  });
});
