import type { ChatUIMessage } from "@/lib/chat-types";

/** A chat as shown in the sidebar list. */
export type ChatSummary = {
  /** The chat's UUID (URL segment). */
  chatId: string;
  /** Human-readable title, derived from the first user message. */
  title: string;
  /** ISO 8601 timestamp of the last activity, for most-recent-first ordering. */
  updatedAt: string;
};

/** The connection and model a chat runs on. */
export type ChatModelChoice = { connectionId: string; model: string };

/**
 * Persistence contract for studio chats. Callers depend on this interface only.
 * - Every method reads and writes only the chats of the current tenant and user.
 * - A `chatId` is unique per tenant and user; the same id under another user is another chat.
 * @throws from every method when called outside `runWithTenant` and `runWithUser`.
 */
export interface ChatRepository {
  /** Chats for a patient, most-recent-first. */
  listChats(patientId: string): Promise<ChatSummary[]>;
  /**
   * The persisted transcript for a chat, ready to seed `useChat`. Empty when the
   * chat belongs to another user or patient.
   */
  getMessages(patientId: string, chatId: string): Promise<ChatUIMessage[]>;
  /**
   * The model chosen for the chat. Null for an unknown chat, or when none was chosen.
   * - The choice may name a connection deleted since.
   */
  getModelChoice(patientId: string, chatId: string): Promise<ChatModelChoice | null>;
  /**
   * Upserts a chat and replaces its message set with `messages`, in order.
   * - `model`, when given, becomes the chat's model choice; otherwise the stored one is kept.
   */
  saveChat(
    patientId: string,
    chatId: string,
    messages: ChatUIMessage[],
    model?: ChatModelChoice,
  ): Promise<void>;
  /**
   * Sets a chat's title; later saves keep it. `false` when the chat is unknown or another
   * patient's.
   */
  renameChat(patientId: string, chatId: string, title: string): Promise<boolean>;
  /** Deletes a chat and its messages. `false` when the chat is unknown or another patient's. */
  deleteChat(patientId: string, chatId: string): Promise<boolean>;
}
