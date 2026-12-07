"use server";

import type { Driver } from "@/core/driver";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { defineAction } from "@/core/request-scope";
import type { ChatUIMessage } from "@/lib/chat-types";
import { err, errorMessage, ok, type Result } from "@/lib/result";
import type { ChatModelChoice, ChatSummary } from "@/persistence";

function chatLogger(driver: Driver) {
  return driver.getLogger().child({ [TelemetryAttributes.COMPONENT]: "chat" });
}

function logFailure(driver: Driver, message: string, chatId: string, error: unknown): void {
  chatLogger(driver).error(message, {
    [TelemetryAttributes.CHAT_ID]: chatId,
    [TelemetryAttributes.EXCEPTION_MESSAGE]: errorMessage(error),
  });
}

/** Lists the current user's chats with a patient for the sidebar, most-recent-first. */
export const listChats = defineAction(
  async (driver, patientId: string): Promise<Result<ChatSummary[]>> => {
    try {
      return ok(await driver.getRepositories().chats.listChats(patientId));
    } catch (error) {
      return err(errorMessage(error));
    }
  },
);

/**
 * Loads the persisted transcript for a chat, ready to seed the
 * chat UI's initial messages. Reads from the studio-local chat database; the
 * verbatim `ChatUIMessage` rows round-trip with no conversion.
 */
export const loadChatMessages = defineAction(
  async (driver, patientId: string, chatId: string): Promise<Result<ChatUIMessage[]>> => {
    try {
      return ok(await driver.getRepositories().chats.getMessages(patientId, chatId));
    } catch (error) {
      return err(errorMessage(error));
    }
  },
);

/** The model chosen for a chat, or null when it has none or its connection is gone. */
export const loadChatModelChoice = defineAction(
  async (driver, patientId: string, chatId: string): Promise<Result<ChatModelChoice | null>> => {
    try {
      const stored = await driver.getRepositories().chats.getModelChoice(patientId, chatId);
      const resolved = stored && (await driver.getChatModels().resolve(stored));
      return ok(resolved?.connectionId === stored?.connectionId ? stored : null);
    } catch (error) {
      return err(errorMessage(error));
    }
  },
);

/**
 * Persists a chat's full message list, and the chat's model choice when given. Called after each completed turn with the
 * final `useChat` messages, so the sidebar and reopen reflect the latest state.
 * - A choice whose connection is gone is stored as the model the chat fell back to.
 * - A choice the model settings cannot resolve keeps the stored one.
 */
export const saveChat = defineAction(
  async (
    driver,
    patientId: string,
    chatId: string,
    messages: ChatUIMessage[],
    model?: ChatModelChoice,
  ): Promise<Result<true>> => {
    try {
      const resolved =
        model &&
        (await driver
          .getChatModels()
          .resolve(model)
          .catch(() => undefined));
      const choice = resolved && { connectionId: resolved.connectionId, model: resolved.model };
      await driver.getRepositories().chats.saveChat(patientId, chatId, messages, choice);
      return ok(true);
    } catch (error) {
      return err(errorMessage(error));
    }
  },
);

/** The longest title a chat can be renamed to, in characters. */
const RENAME_MAX_LENGTH = 120;

/**
 * Renames one of the current user's chats with a patient. Returns the stored title.
 * - Trims `title`; fails with `empty_title` when nothing is left, and cuts it to
 *   {@link RENAME_MAX_LENGTH} characters.
 */
export const renameChat = defineAction(
  async (driver, patientId: string, chatId: string, title: string): Promise<Result<string>> => {
    const trimmed = title.trim().slice(0, RENAME_MAX_LENGTH);
    if (!trimmed) return err("empty_title");
    try {
      const renamed = await driver.getRepositories().chats.renameChat(patientId, chatId, trimmed);
      if (renamed) return ok(trimmed);
      chatLogger(driver).warn("chat to rename not found", {
        [TelemetryAttributes.CHAT_ID]: chatId,
      });
      return err("chat not found");
    } catch (error) {
      logFailure(driver, "chat rename failed", chatId, error);
      return err(errorMessage(error));
    }
  },
);

/** Deletes one of the current user's chats with a patient, with its messages. */
export const deleteChat = defineAction(
  async (driver, patientId: string, chatId: string): Promise<Result<true, string>> => {
    try {
      const deleted = await driver.getRepositories().chats.deleteChat(patientId, chatId);
      if (deleted) return ok(true);
      chatLogger(driver).warn("chat to delete not found", {
        [TelemetryAttributes.CHAT_ID]: chatId,
      });
      return err("chat not found");
    } catch (error) {
      logFailure(driver, "chat delete failed", chatId, error);
      return err(errorMessage(error));
    }
  },
);
