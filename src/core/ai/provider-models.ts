import "server-only";

import type { ConnectionSettings } from "@clinia/ai/config";

const LIST_TIMEOUT_MS = 10_000;

// OpenAI lists every model the key can use; these ids name models that cannot chat.
const OPENAI_CHAT_MODEL = /^(gpt-|o\d|chatgpt-)/;
const OPENAI_NOT_CHAT =
  /(embedding|tts|whisper|audio|realtime|image|transcribe|search|moderation|dall-e|instruct)/;

type ListedModel = { id: string; created_at?: string; created?: number };

/**
 * The chat models a connection's API key can use, newest first.
 * - Returns null for a kind whose provider has no model listing.
 * @throws when the provider refuses the key or does not answer in time.
 */
export async function listProviderModels(
  settings: ConnectionSettings,
  fetchFn: typeof fetch = fetch,
): Promise<string[] | null> {
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
  switch (settings.kind) {
    case "anthropic": {
      const models = await getModels(
        fetchFn,
        "https://api.anthropic.com/v1/models?limit=1000",
        { "x-api-key": settings.api_key, "anthropic-version": "2023-06-01" },
        signal,
      );
      return models.map((model) => model.id);
    }
    case "openai": {
      const models = await getModels(
        fetchFn,
        "https://api.openai.com/v1/models",
        { authorization: `Bearer ${settings.api_key}` },
        signal,
      );
      return models
        .filter(({ id }) => OPENAI_CHAT_MODEL.test(id) && !OPENAI_NOT_CHAT.test(id))
        .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
        .map((model) => model.id);
    }
    default:
      return null;
  }
}

async function getModels(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<ListedModel[]> {
  const response = await fetchFn(url, { headers, signal });
  if (!response.ok) throw new Error(`model listing failed with HTTP ${response.status}`);
  const body = (await response.json()) as { data?: unknown };
  if (!Array.isArray(body.data)) throw new Error("model listing has no data");
  return body.data.filter(
    (model): model is ListedModel => typeof (model as ListedModel)?.id === "string",
  );
}
