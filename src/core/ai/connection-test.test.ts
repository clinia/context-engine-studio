import { ModelCallError, type ModelErrorKind } from "@clinia/ai";
import { APICallError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testConnection } from "./connection-test";

const NOW = new Date("2026-11-01T00:00:00.000Z");

const generateText = vi.fn();
const deps = { now: () => NOW, generate: generateText as never };

const SETTINGS = { kind: "anthropic", api_key: "sk-ant" } as const;

function providerError(statusCode: number, kind: ModelErrorKind): ModelCallError {
  return ModelCallError.from(
    new APICallError({
      message: "provider said sk-ant",
      url: "https://example.test",
      requestBodyValues: {},
      statusCode,
    }),
    { kind, role: "chat", connection: "test", model: "m" },
  );
}

describe("testConnection", () => {
  beforeEach(() => {
    generateText.mockReset();
  });

  it("passes when the model answers with the tool offered", async () => {
    generateText.mockResolvedValue({});

    expect(await testConnection(SETTINGS, "m", deps)).toEqual({
      status: "ok",
      reason: null,
      testedAt: NOW,
    });
    expect(generateText).toHaveBeenCalledWith(
      expect.objectContaining({
        maxOutputTokens: 16,
        tools: expect.any(Object),
        providerOptions: { anthropic: { thinking: { type: "adaptive" } } },
      }),
    );
  });

  it("sends no provider options for a kind that has none", async () => {
    generateText.mockResolvedValue({});

    await testConnection({ kind: "openai", api_key: "sk" }, "m", deps);

    expect(generateText).toHaveBeenCalledWith(expect.objectContaining({ providerOptions: {} }));
  });

  it("fails with auth when the provider rejects the credentials", async () => {
    generateText.mockImplementation(async () => {
      throw providerError(401, "auth");
    });

    expect(await testConnection(SETTINGS, "m", deps)).toEqual({
      status: "failed",
      reason: "auth",
      testedAt: NOW,
    });
  });

  it("fails with tools_unsupported when the model answers only without the tool", async () => {
    generateText
      .mockImplementationOnce(async () => {
        throw providerError(400, "invalid_request");
      })
      .mockResolvedValueOnce({});

    expect(await testConnection(SETTINGS, "m", deps)).toMatchObject({
      status: "failed",
      reason: "tools_unsupported",
    });
  });

  it("fails with invalid_request when the model rejects the request either way", async () => {
    generateText.mockImplementation(async () => {
      throw providerError(400, "invalid_request");
    });

    expect(await testConnection(SETTINGS, "m", deps)).toMatchObject({
      status: "failed",
      reason: "invalid_request",
    });
  });

  it("fails with unknown for an error that is not a model call error", async () => {
    generateText.mockImplementation(async () => {
      throw new Error("boom");
    });

    expect(await testConnection(SETTINGS, "m", deps)).toMatchObject({
      status: "failed",
      reason: "unknown",
    });
  });
});
