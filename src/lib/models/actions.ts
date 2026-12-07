"use server";

import type { Driver } from "@/core/driver";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { defineAction } from "@/core/request-scope";
import { attempt, err, errorMessage, ok, type Result } from "@/lib/result";
import { connectionKind } from "./connection-kinds";
import {
  modelSettingsError,
  toConnectionTestView,
  type ChatModelChoice,
  type ChatModelOptions,
  type ConnectionInput,
  type ConnectionTestView,
  type ModelSettingsError,
  type ModelSettingsView,
} from "./types";

type ModelResult<T> = Result<T, ModelSettingsError>;

/** Every model connection and the `chat` binding, without secrets. */
export const getModelSettings = defineAction(
  async (driver): Promise<ModelResult<ModelSettingsView>> =>
    guard(driver, async () => ok(await driver.getModelRegistry().describe())),
);

/**
 * Creates a connection when `connectionId` is null, else updates it. Returns the connection's id.
 * - An empty secret value keeps the stored secret.
 * - When new chats have no model yet, they start on the connection's newest model. Failing to set
 *   it is logged and leaves the connection saved.
 */
export const saveConnection = defineAction(
  async (
    driver,
    connectionId: string | null,
    input: ConnectionInput,
  ): Promise<ModelResult<string>> =>
    guard(driver, async () => {
      if (!connectionKind(input.kind)) return failure("unknown connection kind", "kind");
      const id = connectionId ?? crypto.randomUUID();
      const saved = await driver.getModelRegistry().saveConnection({
        connectionId: id,
        label: input.label,
        settings: { ...input.values, kind: input.kind },
      });
      if (!saved.success) return err(validationError(saved.error));
      await driver
        .getChatModels()
        .ensureDefault(id)
        .catch((error: unknown) =>
          logFailure(driver, "default chat model could not be set", error),
        );
      return ok(id);
    }),
);

/** Deletes the connection; new chats move to another connection's newest model. */
export const deleteConnection = defineAction(
  async (driver, connectionId: string): Promise<ModelResult<true>> =>
    guard(driver, async () => {
      const deleted = await driver.getChatModels().deleteConnection(connectionId);
      if (deleted.success) return ok(true);
      const { error } = deleted;
      return err({
        message: error.message,
        fields: [],
        ...("roles" in error && { usedBy: error.roles }),
      });
    }),
);

/** Tests the connection against the default model when it uses the connection, else its newest. */
export const testConnection = defineAction(
  async (driver, connectionId: string): Promise<ModelResult<ConnectionTestView>> =>
    guard(driver, async () => {
      const tested = await driver.getChatModels().testConnection(connectionId);
      if (!tested.success) return err(validationError(tested.error));
      return ok(toConnectionTestView(tested.data));
    }),
);

/** Every connection a chat can use, with its models, and the model new chats start on. */
export const listChatModels = defineAction(async (driver): Promise<ModelResult<ChatModelOptions>> =>
  guard(driver, async () => ok(await driver.getChatModels().options())),
);

/** Makes `choice` the model the workspace's new chats start on. */
export const setDefaultChatModel = defineAction(
  async (driver, choice: ChatModelChoice): Promise<ModelResult<true>> =>
    guard(driver, async () => {
      const saved = await driver.getChatModels().setDefault(choice);
      if (!saved.success) return err(validationError(saved.error));
      return ok(true);
    }),
);

/** Runs `fn`, turning a throw into an error result that keeps the cause out of the response. */
function guard<T>(driver: Driver, fn: () => Promise<ModelResult<T>>): Promise<ModelResult<T>> {
  return attempt(fn(), (error) => {
    logFailure(driver, "model settings action failed", error);
    return modelSettingsError("model settings action failed");
  });
}

function logFailure(driver: Driver, message: string, error: unknown): void {
  driver
    .getLogger()
    .child({ [TelemetryAttributes.COMPONENT]: "model-settings" })
    .error(message, {
      [TelemetryAttributes.EXCEPTION_MESSAGE]: errorMessage(error),
    });
}

function failure(message: string, field: string): Result<never, ModelSettingsError> {
  return err({ message, fields: [{ field, message }] });
}

/** Maps registry field paths, such as `connections.<id>.api_key`, to form field names. */
function validationError(error: {
  message: string;
  details?: { field?: string; message: string }[];
}): ModelSettingsError {
  const fields = (error.details ?? []).flatMap(({ field, message }) => {
    const name = field?.split(".").at(-1);
    return name ? [{ field: name, message }] : [];
  });
  return { message: error.message, fields };
}
