import type { ChatUIMessage } from "@/lib/chat-types";
import {
  bigint,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

// Every studio-local table lives in this file, so one migration set and one
// connection (see ./client.ts) serve every store.

/**
 * One row per chat, owned by one user in one tenant.
 * - `chatId` is the engine session id, a UUID minted client-side and carried in the
 *   URL (`/patients/{patientId}/chat/{chatId}`); unique per owner, not globally.
 * - `userId` is the token `sub`, with no foreign key: the studio keeps no user table.
 * - `modelConnectionId` and `modelName` are the model chosen for the chat. No foreign key: a choice
 *   whose connection is gone reads as no choice.
 */
export const chatsTable = pgTable(
  "chats",
  {
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    chatId: text("chat_id").notNull(),
    patientId: text("patient_id").notNull(),
    title: text("title").notNull(),
    modelConnectionId: text("model_connection_id"),
    modelName: text("model_name"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.userId, table.chatId] }),
    index("chats_owner_patient_updated_idx").on(
      table.tenantId,
      table.userId,
      table.patientId,
      table.updatedAt,
    ),
  ],
);

/**
 * One row per persisted message, in conversation order by `ordinal`.
 * - `messageId` is the AI SDK message `id`, unique within a chat.
 * - `data` holds the whole AI SDK `ChatUIMessage` (id, role, parts, metadata), so
 *   reopening a chat re-seeds `useChat`. Object key order is not preserved.
 * - No per-message timestamp: every save rewrites the whole transcript.
 */
export const messagesTable = pgTable(
  "messages",
  {
    tenantId: text("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    chatId: text("chat_id").notNull(),
    messageId: text("message_id").notNull(),
    ordinal: integer("ordinal").notNull(),
    data: jsonb("data").$type<ChatUIMessage>().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.tenantId, table.userId, table.chatId, table.messageId],
    }),
    unique("messages_chat_ordinal_unique").on(
      table.tenantId,
      table.userId,
      table.chatId,
      table.ordinal,
    ),
    foreignKey({
      name: "messages_chat_fk",
      columns: [table.tenantId, table.userId, table.chatId],
      foreignColumns: [chatsTable.tenantId, chatsTable.userId, chatsTable.chatId],
    }).onDelete("cascade"),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (value) => Buffer.from(value),
});

/**
 * One row per model connection, owned by one tenant.
 * - `modelConnectionId` is chosen by whoever creates the connection, unique per tenant.
 * - `sealedSettings` holds the connection's whole settings, secrets included, encrypted. `kind`
 *   and `label` stay readable for listing.
 * - `lastTest*` record the latest connection test: `lastTestStatus` is `ok`, `failed` or `untested`,
 *   and `lastTestReason` a code for why it failed.
 */
export const modelConnectionsTable = pgTable(
  "model_connections",
  {
    tenantId: text("tenant_id").notNull(),
    modelConnectionId: text("model_connection_id").notNull(),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    sealedSettings: bytea("sealed_settings").notNull(),
    lastTestStatus: text("last_test_status").notNull().default("untested"),
    lastTestReason: text("last_test_reason"),
    lastTestedAt: timestamp("last_tested_at", { withTimezone: true, mode: "date" }),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.tenantId, table.modelConnectionId] })],
);

/**
 * One row per tenant and role, naming the tenant's connection and model the role uses.
 * - `modelRoleId` is the role's name, such as `chat`.
 * - A connection a role uses cannot be deleted.
 */
export const modelRolesTable = pgTable(
  "model_roles",
  {
    tenantId: text("tenant_id").notNull(),
    modelRoleId: text("model_role_id").notNull(),
    modelConnectionId: text("model_connection_id").notNull(),
    modelName: text("model_name").notNull(),
    settings: jsonb("settings").$type<Record<string, unknown>>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.modelRoleId] }),
    foreignKey({
      name: "model_roles_connection_fk",
      columns: [table.tenantId, table.modelConnectionId],
      foreignColumns: [modelConnectionsTable.tenantId, modelConnectionsTable.modelConnectionId],
    }).onDelete("restrict"),
  ],
);

/**
 * One row per tenant, whose `revision` every write to the tenant's model rows increments.
 * - Absent until the tenant's first write.
 */
export const modelRegistryRevisionsTable = pgTable("model_registry_revisions", {
  tenantId: text("tenant_id").primaryKey(),
  revision: bigint("revision", { mode: "number" }).notNull(),
});
