import type { ChatModelChoice } from "@/persistence/chat-repository";
import type { ConnectionTest } from "@/persistence/model-registry-repository";

/** A {@link ConnectionTest} with `testedAt` as an ISO timestamp. */
export type ConnectionTestView = Omit<ConnectionTest, "testedAt"> & { testedAt: string | null };

export function toConnectionTestView({
  status,
  reason,
  testedAt,
}: ConnectionTest): ConnectionTestView {
  return { status, reason, testedAt: testedAt?.toISOString() ?? null };
}

/** A model connection as the settings page shows it. Holds no secret. */
export type ConnectionView = {
  connectionId: string;
  kind: string;
  label: string;
  /** Non-secret field values, by field name. */
  values: Record<string, string>;
  /** Each secret field's hint (its last characters), or null when it is too short to hint at. */
  secrets: Record<string, string | null>;
  lastTest: ConnectionTestView;
  /** False when the stored settings do not open with the studio's secret keys. */
  opens: boolean;
  /** Roles bound to the connection. */
  usedBy: string[];
};

export type { ChatModelChoice } from "@/persistence/chat-repository";

export type ModelSettingsView = {
  connections: ConnectionView[];
  /** The model a new chat starts on. */
  defaultChoice: ChatModelChoice | null;
};

/** What the chat's model picker offers. */
export type ChatModelOptions = {
  connections: {
    connectionId: string;
    label: string;
    kind: string;
    /** Newest first. */
    models: string[];
  }[];
  defaultChoice: ChatModelChoice | null;
};

/** A connection to create or update. An empty secret value keeps the stored secret. */
export type ConnectionInput = {
  kind: string;
  label: string;
  values: Record<string, string>;
};

/** A field-level validation error from a save. */
export type FieldError = { field: string; message: string };

/** Why a model settings action failed. Never holds a submitted or stored secret. */
export type ModelSettingsError = {
  message: string;
  fields: FieldError[];
  /** Roles that keep a connection from being deleted. */
  usedBy?: string[];
};

/** A model settings error carrying only `message`. */
export function modelSettingsError(message: string): ModelSettingsError {
  return { message, fields: [] };
}
