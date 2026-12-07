import "server-only";

import crypto from "node:crypto";
import type { ConnectionSettings } from "@clinia/ai/config";
import { getCurrentTenantId } from "@/core/scope";
import { errorMessage } from "@/lib/result";
import type { Result, ResultError } from "@clinia/errorx";
import type { LoggerAdapter } from "@clinia/observability/server";
import { connectionKind } from "@/lib/models/connection-kinds";
import type { ChatModelChoice, ChatModelOptions } from "@/lib/models/types";
import type { ConnectionInUseError } from "@/persistence";
import { toChatBinding, toChatModelChoice } from "./chat-binding";
import { listProviderModels } from "./provider-models";
import type { ModelRegistryValidationError, StudioModelRegistry } from "./studio-model-registry";

const LISTED_TTL_MS = 10 * 60_000;
const UNLISTED_TTL_MS = 60_000;

type Cached = { key: string; expiresAt: number; models: string[] };

/** The connection and model a chat runs on, with the connection's kind. */
export type ResolvedChatModel = ChatModelChoice & { kind: string };

/** The models a chat can run on: each connection's model list, the default for new chats, and the model a chat's choice resolves to. */
export interface ChatModels {
  /** Every connection a chat can use, with its models, and the default. */
  options(): Promise<ChatModelOptions>;
  /** The connection's newest model, or undefined when it has none or does not open. */
  defaultModel(connectionId: string): Promise<string | undefined>;
  /** Makes `choice` the model new chats start on. */
  setDefault(
    choice: ChatModelChoice,
  ): Promise<Result<void, ModelRegistryValidationError | ResultError<"NOT_FOUND">>>;
  /** Sets the default to the connection's newest model when new chats have none. */
  ensureDefault(connectionId: string): Promise<void>;
  /**
   * Deletes the connection. When it holds the default, the default moves to another connection's
   * newest model, or is cleared when no other connection is left.
   */
  deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>>;
  /**
   * The model a chat runs on: `choice` when its connection is configured, else the default for new
   * chats. Undefined when neither is.
   */
  resolve(choice: ChatModelChoice | undefined): Promise<ResolvedChatModel | undefined>;
  /**
   * Tests the connection against the default model when it uses the connection, else its newest
   * model, and records the result.
   */
  testConnection(connectionId: string): ReturnType<StudioModelRegistry["testConnection"]>;
}

/**
 * {@link ChatModels} over a {@link StudioModelRegistry}.
 * - A provider's model list is cached per tenant, connection and settings for ten minutes. When it cannot be
 *   read, the kind's suggested models stand in for a minute.
 */
export class RegistryChatModels implements ChatModels {
  private readonly cache = new Map<string, Cached>();
  private readonly listModels: typeof listProviderModels;
  private readonly now: () => number;

  constructor(
    private readonly registry: StudioModelRegistry,
    private readonly logger: LoggerAdapter,
    options: { listModels?: typeof listProviderModels; now?: () => number } = {},
  ) {
    this.listModels = options.listModels ?? listProviderModels;
    this.now = options.now ?? Date.now;
  }

  async options(): Promise<ChatModelOptions> {
    const [{ connections }, view] = await Promise.all([
      this.registry.load(),
      this.registry.describe(),
    ]);
    const usable = view.connections.flatMap((connection) => {
      const settings = connections[connection.connectionId];
      return settings && connectionKind(connection.kind) ? [{ ...connection, settings }] : [];
    });
    return {
      connections: await Promise.all(
        usable.map(async ({ connectionId, label, kind, settings }) => ({
          connectionId,
          label,
          kind,
          models: await this.models(connectionId, settings),
        })),
      ),
      defaultChoice: view.defaultChoice,
    };
  }

  async defaultModel(connectionId: string): Promise<string | undefined> {
    const { connections } = await this.registry.load();
    const settings = connections[connectionId];
    return settings && (await this.models(connectionId, settings))[0];
  }

  async setDefault(
    choice: ChatModelChoice,
  ): Promise<Result<void, ModelRegistryValidationError | ResultError<"NOT_FOUND">>> {
    const { connections } = await this.registry.load();
    const kind = connections[choice.connectionId]?.kind;
    if (!kind) {
      return {
        success: false,
        error: { code: "NOT_FOUND", message: `connection ${choice.connectionId} not found` },
      };
    }
    return this.registry.saveBinding("chat", toChatBinding(choice));
  }

  async ensureDefault(connectionId: string): Promise<void> {
    if ((await this.registry.describe()).defaultChoice) return;
    const model = await this.defaultModel(connectionId);
    if (model) await this.setDefault({ connectionId, model });
  }

  async deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>> {
    const view = await this.registry.describe();
    if (view.defaultChoice?.connectionId === connectionId) {
      const next = await this.firstOther(connectionId);
      if (next) await this.setDefault(next);
      else await this.registry.unbindRole("chat");
    }
    return this.registry.deleteConnection(connectionId);
  }

  async resolve(choice: ChatModelChoice | undefined): Promise<ResolvedChatModel | undefined> {
    const { connections, roles } = await this.registry.load();
    const usable = (candidate: ChatModelChoice | undefined): ResolvedChatModel | undefined => {
      if (!candidate?.model) return undefined;
      const kind = connections[candidate.connectionId]?.kind;
      return kind && connectionKind(kind) ? { ...candidate, kind } : undefined;
    };
    const fallback = roles.chat && toChatModelChoice(roles.chat);
    return usable(choice) ?? usable(fallback);
  }

  async testConnection(connectionId: string): ReturnType<StudioModelRegistry["testConnection"]> {
    const { roles } = await this.registry.load();
    const model =
      roles.chat?.connection === connectionId
        ? roles.chat.model
        : await this.defaultModel(connectionId);
    return this.registry.testConnection(connectionId, model ?? "");
  }

  private async firstOther(connectionId: string): Promise<ChatModelChoice | undefined> {
    const { connections } = await this.registry.load();
    for (const [id, settings] of Object.entries(connections)) {
      if (id === connectionId || !connectionKind(settings.kind)) continue;
      const model = (await this.models(id, settings))[0];
      if (model) return { connectionId: id, model };
    }
    return undefined;
  }

  private async models(connectionId: string, settings: ConnectionSettings): Promise<string[]> {
    const key = crypto.createHash("sha256").update(JSON.stringify(settings)).digest("hex");
    const cacheKey = `${getCurrentTenantId()}\0${connectionId}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.key === key && cached.expiresAt > this.now()) return cached.models;
    const suggested = [...(connectionKind(settings.kind)?.suggestedModels ?? [])];
    let models = suggested;
    let ttl = UNLISTED_TTL_MS;
    try {
      const listed = await this.listModels(settings);
      if (listed && listed.length > 0) {
        models = listed;
        ttl = LISTED_TTL_MS;
      }
    } catch (error) {
      this.logger.warn("model list could not be read", {
        "model.connection.id": connectionId,
        "exception.message": errorMessage(error),
      });
    }
    this.cache.set(cacheKey, { key, expiresAt: this.now() + ttl, models });
    return models;
  }
}
