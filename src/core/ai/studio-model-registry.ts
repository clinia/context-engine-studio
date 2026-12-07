import {
  anthropicConnection,
  openaiConnection,
  type AnyConnection,
  type ModelRegistry,
} from "@clinia/ai";
import {
  RegistryDefinitionSchema,
  type ConnectionSettings,
  type RegistryDefinition,
  type RegistryDefinitionInput,
} from "@clinia/ai/config";
import { CliniaError, type Result, type ResultError } from "@clinia/errorx";
import type { LoggerAdapter } from "@clinia/observability/server";
import { runWithTenant } from "@/core/scope";
import type { SecretBox } from "@/core/secrets";
import { connectionKind, type ConnectionKindName } from "@/lib/models/connection-kinds";
import {
  toConnectionTestView,
  type ConnectionView,
  type ModelSettingsView,
} from "@/lib/models/types";
import type {
  ConnectionInUseError,
  ConnectionTest,
  ModelRegistryRepository,
  StoredModelConnection,
  StoredModelRole,
} from "@/persistence";
import { UNTESTED } from "@/persistence/model-registry-repository";
import type { z } from "zod";
import { toChatModelChoice } from "./chat-binding";
import { testConnection as runConnectionTest } from "./connection-test";
import { studioRoles, type StudioRole } from "./studio-roles";

type ErrorDetail = { field?: string; message: string };

const CONNECTIONS: Record<ConnectionKindName, AnyConnection> = {
  anthropic: anthropicConnection,
  openai: openaiConnection,
};

function serves(kind: string): readonly string[] {
  return Object.hasOwn(CONNECTIONS, kind) ? CONNECTIONS[kind as ConnectionKindName].serves : [];
}

/** Shortest secret whose last characters are shown as a hint. */
const MIN_HINTED_SECRET_LENGTH = 12;
const HINT_LENGTH = 4;

export type ModelRegistryValidationError = ResultError<"INVALID_ARGUMENT"> & {
  details: ErrorDetail[];
};

export type RoleBindingInput = NonNullable<RegistryDefinitionInput["roles"]>[string];

/**
 * The current tenant's model registry, readable by `@clinia/ai` and writable by the studio.
 * - Every method except {@link StudioModelRegistry.resealStale} acts on the current tenant.
 * - A connection whose settings open with none of the secret keys is left out, with every binding
 *   to it.
 */
export interface StudioModelRegistry extends ModelRegistry {
  load(): Promise<RegistryDefinition>;
  /** Every connection and the `chat` binding, without secrets. */
  describe(): Promise<ModelSettingsView>;
  /**
   * Upserts the connection, then marks it untested.
   * - `settings` are one connection kind's settings. On update, a field left out or empty keeps its
   *   stored value, so a secret need not be sent again.
   * - Fails with `INVALID_ARGUMENT` when the label is empty, the kind changes, or the registry would
   *   not validate.
   */
  saveConnection(connection: {
    connectionId: string;
    label: string;
    settings: unknown;
  }): Promise<Result<void, ModelRegistryValidationError>>;
  /**
   * Upserts the role's binding to a connection the registry holds.
   * - Fails with `INVALID_ARGUMENT` when the connection's kind serves no model of the role's kind.
   */
  saveBinding(
    role: StudioRole,
    binding: RoleBindingInput,
  ): Promise<Result<void, ModelRegistryValidationError | ResultError<"NOT_FOUND">>>;
  /** Removes the role's binding. Does nothing for an unbound role. */
  unbindRole(role: StudioRole): Promise<void>;
  /** Fails with `FAILED_PRECONDITION` while a role uses the connection. */
  deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>>;
  /**
   * Makes the smallest call the connection allows to `model`, and records the result.
   * - Records nothing, and returns `untested`, when the connection is saved again during the test.
   * - Fails with `FAILED_PRECONDITION` when the settings do not open with the secret keys.
   */
  testConnection(
    connectionId: string,
    model: string,
  ): Promise<
    Result<
      ConnectionTest,
      ResultError<"NOT_FOUND" | "FAILED_PRECONDITION"> | ModelRegistryValidationError
    >
  >;
  /**
   * Seals again, with the current secret key, every tenant's connections sealed with a previous one.
   * Returns how many it sealed again. Leaves out a connection that opens with no key.
   */
  resealStale(): Promise<number>;
}

/** {@link StudioModelRegistry} that keeps each connection's settings sealed in a {@link SecretBox}. */
export class EncryptedStudioModelRegistry implements StudioModelRegistry {
  private readonly logger: LoggerAdapter;

  constructor(
    private readonly repository: ModelRegistryRepository,
    private readonly box: SecretBox,
    logger: LoggerAdapter,
  ) {
    this.logger = logger.child({ component: "model-registry" });
  }

  revision(): Promise<string> {
    return this.repository.revision();
  }

  /** @throws CliniaError `INTERNAL` when the stored settings or definition do not parse. */
  async load(): Promise<RegistryDefinition> {
    const { connections, roles } = await this.openAll();
    const parsed = RegistryDefinitionSchema.safeParse({ connections, roles });
    if (!parsed.success) {
      throw new CliniaError("INTERNAL", "stored model registry does not parse", {
        cause: parsed.error,
      });
    }
    return parsed.data;
  }

  async describe(): Promise<ModelSettingsView> {
    const [stored, storedRoles] = await Promise.all([
      this.repository.listConnections(),
      this.repository.listRoles(),
    ]);
    const connections = stored.map((connection) =>
      this.view(connection, this.open(connection), storedRoles),
    );
    const chat = storedRoles.find((stored) => stored.role === "chat");
    return { connections, defaultChoice: chat ? toChatModelChoice(chat) : null };
  }

  async saveConnection({
    connectionId,
    label,
    settings,
  }: {
    connectionId: string;
    label: string;
    settings: unknown;
  }): Promise<Result<void, ModelRegistryValidationError>> {
    if (label.trim() === "") return invalidField("label", "a connection needs a label");
    const { connections, roles } = await this.openAll();
    const current = connections[connectionId];
    const given = settings && typeof settings === "object" ? withoutEmpty(settings) : {};
    if (current && "kind" in given && given.kind !== current.kind) {
      return invalidField("kind", "a connection's kind cannot change");
    }
    const parsed = RegistryDefinitionSchema.safeParse({
      connections: { ...connections, [connectionId]: { ...current, ...given } },
      roles,
    });
    if (!parsed.success) return invalid(parsed.error);
    const normalized: ConnectionSettings | undefined = parsed.data.connections[connectionId];
    if (!normalized) throw new CliniaError("INTERNAL", "parsed definition lost its connection");
    await this.repository.saveConnection({
      connectionId,
      kind: normalized.kind,
      label: label.trim(),
      sealedSettings: this.box.seal(JSON.stringify(normalized), connectionId),
      lastTest: UNTESTED,
    });
    return { success: true, data: undefined };
  }

  async saveBinding(
    role: StudioRole,
    binding: RoleBindingInput,
  ): Promise<Result<void, ModelRegistryValidationError | ResultError<"NOT_FOUND">>> {
    const { connections } = await this.load();
    const parsed = RegistryDefinitionSchema.safeParse({ connections, roles: { [role]: binding } });
    if (!parsed.success) return invalid(parsed.error);
    const normalized = parsed.data.roles[role];
    if (!normalized) throw new CliniaError("INTERNAL", "parsed definition lost its role");
    const kind = connections[normalized.connection]?.kind;
    if (kind && !serves(kind).includes(studioRoles[role].kind)) {
      return invalidField(
        "connection",
        `a ${kind} connection serves no ${studioRoles[role].kind} model`,
      );
    }
    return this.repository.saveRole({ role, ...normalized });
  }

  unbindRole(role: StudioRole): Promise<void> {
    return this.repository.deleteRole(role);
  }

  deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>> {
    return this.repository.deleteConnection(connectionId);
  }

  async testConnection(
    connectionId: string,
    model: string,
  ): Promise<
    Result<
      ConnectionTest,
      ResultError<"NOT_FOUND" | "FAILED_PRECONDITION"> | ModelRegistryValidationError
    >
  > {
    const stored = await this.repository.listConnections();
    const connection = stored.find((c) => c.connectionId === connectionId);
    if (!connection) {
      return {
        success: false,
        error: { code: "NOT_FOUND", message: `connection ${connectionId} not found` },
      };
    }
    const settings = this.open(connection);
    if (!settings) {
      return {
        success: false,
        error: {
          code: "FAILED_PRECONDITION",
          message: `connection ${connectionId} does not open with the secret keys`,
        },
      };
    }
    if (!model) return invalidField("model", "a test needs a model");
    const parsed = RegistryDefinitionSchema.safeParse({
      connections: { [connectionId]: settings },
    });
    const parsedSettings = parsed.success ? parsed.data.connections[connectionId] : undefined;
    if (!parsedSettings) throw new CliniaError("INTERNAL", "stored connection does not parse");
    const test = await runConnectionTest(parsedSettings, model);
    const recorded = await this.repository.recordTest(
      connectionId,
      connection.sealedSettings,
      test,
    );
    if (!recorded.success) return recorded;
    return { success: true, data: recorded.data ? test : UNTESTED };
  }

  async resealStale(): Promise<number> {
    let resealed = 0;
    for (const { tenantId, ...connection } of await this.repository.listAllConnections()) {
      const opened = this.box.open(connection.sealedSettings, connection.connectionId);
      if (!opened.success || !opened.data.stale) continue;
      await runWithTenant({ id: tenantId }, () =>
        this.repository.saveConnection({
          ...connection,
          sealedSettings: this.box.seal(opened.data.plaintext, connection.connectionId),
        }),
      );
      resealed += 1;
    }
    return resealed;
  }

  /** Every connection that opens, and the roles bound to one of them. */
  private async openAll(): Promise<{
    connections: Record<string, ConnectionSettings>;
    roles: Record<string, RoleBindingInput>;
  }> {
    const [stored, storedRoles] = await Promise.all([
      this.repository.listConnections(),
      this.repository.listRoles(),
    ]);
    const connections: Record<string, ConnectionSettings> = {};
    for (const connection of stored) {
      const settings = this.open(connection);
      if (settings) connections[connection.connectionId] = settings as ConnectionSettings;
    }
    const roles = Object.fromEntries(
      storedRoles
        .filter((role) => Object.hasOwn(connections, role.connection))
        .map(({ role, ...binding }) => [role, binding]),
    );
    return { connections, roles };
  }

  /**
   * The connection's settings, or undefined when they do not open with the secret keys.
   * @throws CliniaError `INTERNAL` when the opened settings are not JSON.
   */
  private open(connection: StoredModelConnection): Record<string, unknown> | undefined {
    const settings = this.box.open(connection.sealedSettings, connection.connectionId);
    if (!settings.success) {
      this.logger.warn("model connection does not open with the secret keys", {
        "model.connection.id": connection.connectionId,
      });
      return undefined;
    }
    try {
      return JSON.parse(settings.data.plaintext) as Record<string, unknown>;
    } catch (cause) {
      throw new CliniaError("INTERNAL", "stored model connection settings are not JSON", {
        cause,
      });
    }
  }

  private view(
    connection: StoredModelConnection,
    settings: Record<string, unknown> | undefined,
    roles: StoredModelRole[],
  ): ConnectionView {
    const values: Record<string, string> = {};
    const secrets: Record<string, string | null> = {};
    for (const field of connectionKind(connection.kind)?.fields ?? []) {
      const value = settings?.[field.name];
      if (typeof value !== "string") continue;
      if (field.type === "secret") secrets[field.name] = hint(value);
      else values[field.name] = value;
    }
    return {
      connectionId: connection.connectionId,
      kind: connection.kind,
      label: connection.label,
      values,
      secrets,
      lastTest: toConnectionTestView(connection.lastTest),
      opens: settings !== undefined,
      usedBy: roles
        .filter((role) => role.connection === connection.connectionId)
        .map((r) => r.role),
    };
  }
}

function hint(secret: string): string | null {
  return secret.length >= MIN_HINTED_SECRET_LENGTH ? secret.slice(-HINT_LENGTH) : null;
}

function withoutEmpty(settings: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(settings).filter(([, value]) => value !== undefined && value !== ""),
  );
}

function invalidField(
  field: string,
  message: string,
): { success: false; error: ModelRegistryValidationError } {
  return {
    success: false,
    error: {
      code: "INVALID_ARGUMENT",
      message: "model registry validation failed",
      details: [{ field, message }],
    },
  };
}

function invalid(error: z.ZodError): { success: false; error: ModelRegistryValidationError } {
  return {
    success: false,
    error: {
      code: "INVALID_ARGUMENT",
      message: "model registry validation failed",
      details: error.issues.map((issue) => ({
        field: issue.path.join("."),
        message: issue.message,
      })),
    },
  };
}
