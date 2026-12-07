import type { RoleBinding } from "@clinia/ai/config";
import type { generateText } from "ai";
import { connectionKind } from "@/lib/models/connection-kinds";
import type { ChatModelChoice } from "@/lib/models/types";
import type { RoleBindingInput } from "./studio-model-registry";

type ProviderOptions = NonNullable<Parameters<typeof generateText>[0]["providerOptions"]>;

/**
 * The `chat` role binding for `choice`. Holds no provider options: a chat applies its connection
 * kind's options on each call, through {@link chatProviderOptions}.
 */
export function toChatBinding(choice: ChatModelChoice): RoleBindingInput {
  return { connection: choice.connectionId, model: choice.model, settings: {} };
}

export function toChatModelChoice(binding: RoleBinding): ChatModelChoice {
  return { connectionId: binding.connection, model: binding.model };
}

/** The AI SDK provider options every chat call on a connection of `kind` uses. */
export function chatProviderOptions(kind: string): ProviderOptions {
  return connectionKind(kind)?.chatProviderOptions ?? {};
}
