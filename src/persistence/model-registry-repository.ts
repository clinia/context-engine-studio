import {
  RegistryDefinitionSchema,
  type ConnectionSettings,
  type RoleBinding,
} from "@clinia/ai/config";
import type { Result, ResultError } from "@clinia/errorx";
import z from "zod";

// TODO(CCE-2148): import both schemas from @clinia/ai/config once it exports them.
const ConnectionSettingsSchema = RegistryDefinitionSchema.shape.connections.unwrap().valueType;
const RoleBindingSchema = RegistryDefinitionSchema.shape.roles.unwrap().valueType;

const CONNECTION_KINDS: ReadonlySet<string> = new Set(
  ConnectionSettingsSchema.options.map((option) => option.shape.kind.value),
);

export const CONNECTION_TEST_STATUSES = ["ok", "failed", "untested"] as const;

export const CONNECTION_TEST_REASONS = [
  "auth",
  "invalid_request",
  "tools_unsupported",
  "rate_limited",
  "timeout",
  "unknown",
] as const;

/** Why a connection test failed. */
export type ConnectionTestReason = (typeof CONNECTION_TEST_REASONS)[number];

/** The latest connection test. `reason` is set when `failed`; `testedAt` is null while `untested`. */
export type ConnectionTest = {
  status: (typeof CONNECTION_TEST_STATUSES)[number];
  reason: ConnectionTestReason | null;
  testedAt: Date | null;
};

export const UNTESTED: ConnectionTest = { status: "untested", reason: null, testedAt: null };

const ConnectionTestSchema = z.object({
  status: z.enum(CONNECTION_TEST_STATUSES),
  reason: z.enum(CONNECTION_TEST_REASONS).nullable(),
  testedAt: z.date().nullable(),
}) satisfies z.ZodType<ConnectionTest>;

/** A model connection whose settings, secrets included, are sealed. */
export type StoredModelConnection = Pick<ConnectionSettings, "kind"> & {
  /** Caller-chosen; roles refer to it. */
  connectionId: string;
  label: string;
  sealedSettings: Buffer;
  lastTest: ConnectionTest;
};

export const StoredModelConnectionSchema = z.object({
  connectionId: z.string().min(1),
  kind: z.custom<ConnectionSettings["kind"]>(
    (kind) => typeof kind === "string" && CONNECTION_KINDS.has(kind),
    { message: "unknown connection kind" },
  ),
  label: z.string(),
  sealedSettings: z.instanceof(Buffer),
  lastTest: ConnectionTestSchema,
}) satisfies z.ZodType<StoredModelConnection>;

/** A role's binding, named by the role. */
export type StoredModelRole = RoleBinding & { role: string };

export const StoredModelRoleSchema = RoleBindingSchema.extend({
  role: z.string().min(1),
}) satisfies z.ZodType<StoredModelRole, unknown>;

/**
 * Each tenant's model connections and the connection and model each of its roles uses.
 * - Every method except {@link ModelRegistryRepository.listAllConnections} reads and writes only the
 *   current tenant's rows.
 * - Every write except {@link ModelRegistryRepository.recordTest} changes the tenant's {@link revision}.
 * @throws from every tenant-scoped method when called outside `runWithTenant`.
 */
export interface ModelRegistryRepository {
  /** Opaque; changes with every write. */
  revision(): Promise<string>;
  listConnections(): Promise<StoredModelConnection[]>;
  /** Every tenant's connections, for sealing them again with a new key. */
  listAllConnections(): Promise<(StoredModelConnection & { tenantId: string })[]>;
  listRoles(): Promise<StoredModelRole[]>;
  /** Upserts by `connectionId`. */
  saveConnection(connection: StoredModelConnection): Promise<void>;
  /** Upserts by `role`. Fails with `NOT_FOUND` when `connection` names no connection. */
  saveRole(role: StoredModelRole): Promise<Result<void, ResultError<"NOT_FOUND">>>;
  /** Removes the role's binding. Does nothing for an unbound role. */
  deleteRole(role: string): Promise<void>;
  /**
   * Fails with `NOT_FOUND` when no connection has the id, and with `FAILED_PRECONDITION` while a
   * role uses it; `roles` names those roles.
   */
  deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>>;
  /**
   * Records `test` while the connection still holds `testedSettings`. Returns false, recording
   * nothing, when its settings changed since.
   * - Fails with `NOT_FOUND` when no connection has the id.
   */
  recordTest(
    connectionId: string,
    testedSettings: Buffer,
    test: ConnectionTest,
  ): Promise<Result<boolean, ResultError<"NOT_FOUND">>>;
}

export type ConnectionInUseError = ResultError<"FAILED_PRECONDITION"> & { roles: string[] };
