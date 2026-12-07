import type { ConnectionTest, ConnectionTestReason } from "@/persistence/model-registry-repository";
import { createModelFactory, ModelCallError, StaticModelRegistry } from "@clinia/ai";
import type { ConnectionSettings } from "@clinia/ai/config";
import { generateText, tool } from "ai";
import { z } from "zod";
import { chatProviderOptions } from "./chat-binding";
import { studioRoles } from "./studio-roles";

const TEST_TIMEOUT_MS = 20_000;
/** The OpenAI Responses API refuses fewer. */
const TEST_MAX_OUTPUT_TOKENS = 16;

const ping = tool({
  description: "Returns pong.",
  inputSchema: z.object({}),
  execute: async () => "pong",
});

/**
 * Asks `model` on a connection with `settings` for a few output tokens, offering one tool, with the
 * provider options a chat on the connection's kind uses.
 * - Fails with `tools_unsupported` when the model answers only without the tool.
 * - Never throws for a provider failure; the reason carries no provider text.
 */
export async function testConnection(
  settings: ConnectionSettings,
  model: string,
  {
    now = () => new Date(),
    generate = generateText,
  }: { now?: () => Date; generate?: typeof generateText } = {},
): Promise<ConnectionTest> {
  const factory = await createModelFactory({
    roles: studioRoles,
    registry: new StaticModelRegistry({
      connections: { test: settings },
      roles: { chat: { connection: "test", model } },
    }),
  });
  const call = (withTool: boolean) =>
    generate({
      model: factory.languageModel("chat"),
      prompt: "Reply with OK.",
      maxOutputTokens: TEST_MAX_OUTPUT_TOKENS,
      maxRetries: 1,
      providerOptions: chatProviderOptions(settings.kind),
      abortSignal: AbortSignal.timeout(TEST_TIMEOUT_MS),
      ...(withTool && { tools: { ping }, toolChoice: "none" as const }),
    });

  const failed = (reason: ConnectionTestReason): ConnectionTest => ({
    status: "failed",
    reason,
    testedAt: now(),
  });
  try {
    await call(true);
    return { status: "ok", reason: null, testedAt: now() };
  } catch (error) {
    const reason = reasonOf(error);
    if (reason !== "invalid_request") return failed(reason);
  }
  try {
    await call(false);
    return failed("tools_unsupported");
  } catch (error) {
    return failed(reasonOf(error));
  }
}

function reasonOf(error: unknown): ConnectionTestReason {
  if (error instanceof Error && error.name === "TimeoutError") return "timeout";
  if (!ModelCallError.isInstance(error)) return "unknown";
  switch (error.kind) {
    case "auth":
    case "invalid_request":
    case "timeout":
      return error.kind;
    case "rate_limited":
    case "overloaded":
      return "rate_limited";
    default:
      return "unknown";
  }
}
