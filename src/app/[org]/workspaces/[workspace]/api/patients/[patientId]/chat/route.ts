import { chatProviderOptions } from "@/core/ai";
import type { Driver } from "@/core/driver";
import { SliOutcome } from "@/core/observability/metrics";
import { defineRouteHandler } from "@/core/request-scope";
import { getCurrentTenantId } from "@/core/scope";
import type { ChatMessageMetadata, ChatUIMessage } from "@/lib/chat-types";
import { toSession } from "@/lib/chat/session";
import { startChatTurn, type ChatTurnMetrics } from "@/lib/chat/turn-metrics";
import { ingestSession } from "@/lib/context-engine-client/actions";
import type {
  ContextEngineMcpSession,
  ContextEngineMcpTools,
} from "@/lib/context-engine-client/mcp";
import { attempt } from "@/lib/result";
import { parseScopedPath } from "@/lib/routes";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  safeValidateUIMessages,
  stepCountIs,
  streamText,
  type UIMessageChunk,
} from "ai";
import { z } from "zod";

type ChatParams = { org: string; workspace: string; patientId: string };

/** Long-running tool loops can take a while; give the handler generous headroom. */
export const maxDuration = 120;

const FALLBACK_SYSTEM_PROMPT =
  "You are a clinical AI assistant. Answer questions about the patient using the " +
  "Virtual File System tools available to you. Cite the files you read.";

const ChatRequestSchema = z.object({
  messages: z.array(z.unknown()),
  chatId: z.string().min(1).optional(),
  model: z
    .object({ connectionId: z.string().min(1).max(200), model: z.string().min(1).max(200) })
    .nullish(),
});

/**
 * `POST /{org}/workspaces/{workspace}/api/patients/{patientId}/chat`: streams a tool-using reply
 * over an MCP connection to the engine, opened for the request and closed once the model is done.
 * - Runs on the body's `model` choice, or the default when its connection is gone.
 * - Imports the conversation as session `chatId` before the model runs and again with the reply.
 * - Answers 404 for a scope no page could have, as the scope's layout does for pages.
 * - Answers 400 for a malformed body or no configured model, and 503 when the model settings
 *   change during the request.
 */
export const POST = defineRouteHandler(
  async (driver, req: Request, ctx: { params: Promise<ChatParams> }) => {
    if (!parseScopedPath(new URL(req.url).pathname)) return new Response(null, { status: 404 });
    // Read now: the stream ends after the tenant scope has closed.
    const turn = startChatTurn(driver.getMetrics().sli, getCurrentTenantId());
    try {
      return await chat(driver, req, ctx, turn);
    } catch (error) {
      turn.end("errored");
      throw error;
    }
  },
);

async function chat(
  driver: Driver,
  req: Request,
  { params }: { params: Promise<ChatParams> },
  turn: ChatTurnMetrics,
): Promise<Response> {
  const { patientId: rawPatientId } = await params;
  const patientId = decodeURIComponent(rawPatientId);
  const body = ChatRequestSchema.safeParse(await req.json().catch(() => undefined));
  const validated =
    body.success && (await safeValidateUIMessages<ChatUIMessage>({ messages: body.data.messages }));
  if (!body.success || !validated || !validated.success) {
    turn.end("rejected");
    return Response.json(
      { code: "INVALID_ARGUMENT", message: "malformed chat request" },
      { status: 400 },
    );
  }
  const { chatId, model: choice } = body.data;
  const messages = validated.data;

  // Before the MCP connection opens, so a chat without a model leaves nothing open.
  const models = await driver.getModels();
  if (!models.success) {
    turn.end("rejected");
    return Response.json(models.error, { status: 400 });
  }
  const chosen = await driver.getChatModels().resolve(choice ?? undefined);
  if (!chosen) {
    turn.end("rejected");
    return Response.json(
      { code: "FAILED_PRECONDITION", message: "no model is configured for chat" },
      { status: 400 },
    );
  }
  let model: ReturnType<typeof models.data.languageModel>;
  try {
    model = models.data.languageModel("chat", {
      connection: chosen.connectionId,
      model: chosen.model,
    });
  } catch {
    turn.end("rejected", SliOutcome.FAILED);
    return Response.json(
      { code: "UNAVAILABLE", message: "the model settings changed; try again" },
      { status: 503 },
    );
  }
  const providerOptions = chatProviderOptions(chosen.kind);

  // Connect to the engine MCP for this request. If it's unreachable, degrade
  // gracefully to a tool-less chat rather than failing the whole request.
  // Alongside, import the conversation up to the new user message: a session orders by
  // write position, and each tool call is recorded on the session as it runs, so the user
  // message must be stored first to sit before the tool calls it prompts.
  const [mcp] = await Promise.all([
    driver
      .getContextEngine()
      .then(({ mcp }) => mcp.open({ patientId, sessionId: chatId }))
      .catch((): ContextEngineMcpSession | null => null),
    chatId ? attempt(ingestSession(patientId, chatId, toSession(messages))) : null,
  ]);
  const tools: ContextEngineMcpTools = mcp?.tools ?? {};
  turn.setTools(mcp ? "available" : "unavailable");

  // The stream callbacks close the MCP session; this closes it when the turn fails before them.
  try {
    const result = streamText({
      model,
      system: mcp?.systemPrompt ?? FALLBACK_SYSTEM_PROMPT,
      messages: await convertToModelMessages(messages),
      tools,
      stopWhen: stepCountIs(8),
      abortSignal: req.signal,
      providerOptions: {
        ...providerOptions,
        // Caches the prompt up to the latest message, so each step and turn rereads the
        // conversation so far from the cache instead of paying full input price for it.
        anthropic: { ...providerOptions.anthropic, cacheControl: { type: "ephemeral" } },
      },
      onChunk: ({ chunk }) => {
        if (chunk.type === "text-delta") turn.firstToken();
      },
      onFinish: () => {
        turn.end("completed");
        void mcp?.close();
      },
      onAbort: () => {
        turn.end("aborted");
        void mcp?.close();
      },
      onError: () => {
        turn.end("errored");
        void mcp?.close();
      },
    });

    // Accumulate per-step usage as the turn streams. `messageMetadata` runs for
    // every stream part, so we push on each `finish-step` and return the running
    // metadata (the i-th step lines up with the i-th `step-start` part client-side).
    const steps: ChatMessageMetadata["steps"] = [];
    const stream = createUIMessageStream<ChatUIMessage>({
      // Given, so `onEnd` sees the conversation with this turn's reply appended.
      originalMessages: messages,
      // Import after every completed turn: turns the session already holds are recognised and
      // not stored again, so this import adds only the reply. Built from the same UI
      // messages the next request resends, so the stored turns always match what comes back.
      // Best-effort — a failed import costs this turn's memories, never the reply.
      onEnd: async ({ messages: conversation, isAborted }) => {
        if (!chatId || isAborted) return;
        await attempt(ingestSession(patientId, chatId, toSession(conversation)));
      },
      execute: ({ writer }) => {
        writer.merge(
          result.toUIMessageStream<ChatUIMessage>({
            messageMetadata: ({ part }) => {
              if (part.type !== "finish-step") return undefined;
              const { inputTokenDetails, outputTokens } = part.usage;
              steps.push({
                inputTokens: inputTokenDetails.noCacheTokens,
                cacheReadTokens: inputTokenDetails.cacheReadTokens,
                cacheWriteTokens: inputTokenDetails.cacheWriteTokens,
                outputTokens,
              });
              return { steps: [...steps] };
            },
          }),
        );
      },
    });
    // Cancelling the response fires none of the callbacks above.
    const reader = stream.getReader();
    const tracked = new ReadableStream<UIMessageChunk>({
      async pull(controller) {
        const { done, value } = await reader.read();
        if (done) controller.close();
        else controller.enqueue(value);
      },
      cancel(reason) {
        turn.end("aborted");
        void mcp?.close();
        return reader.cancel(reason);
      },
    });
    return createUIMessageStreamResponse({ stream: tracked });
  } catch (error) {
    void mcp?.close();
    throw error;
  }
}
