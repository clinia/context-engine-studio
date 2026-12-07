import type { Result, ResultError } from "@clinia/errorx";
import type {
  ConnectionInUseError,
  ConnectionTest,
  ModelRegistryRepository,
  StoredModelConnection,
  StoredModelRole,
} from "@/persistence/model-registry-repository";
import { getCurrentTenantId } from "@/core/scope";
import { and, asc, eq, sql } from "drizzle-orm";
import type { StudioDatabase } from "./database/connection";
import { modelConnectionToRow, rowToModelConnection } from "./pg-model-connection";
import { modelRoleToRow, rowToModelRole } from "./pg-model-role";
import { FOREIGN_KEY_VIOLATION, pgErrorCode } from "./pg-error";
import { modelConnectionsTable, modelRegistryRevisionsTable, modelRolesTable } from "./schema";

type Transaction = Parameters<Parameters<StudioDatabase["transaction"]>[0]>[0];

/** Postgres-backed {@link ModelRegistryRepository}, for PGlite or a Postgres server. */
export class PgModelRegistryRepository implements ModelRegistryRepository {
  constructor(private readonly db: StudioDatabase) {}

  async revision(): Promise<string> {
    const [row] = await this.db
      .select({ revision: modelRegistryRevisionsTable.revision })
      .from(modelRegistryRevisionsTable)
      .where(eq(modelRegistryRevisionsTable.tenantId, getCurrentTenantId()));
    return String(row?.revision ?? 0);
  }

  async listConnections(): Promise<StoredModelConnection[]> {
    const rows = await this.db
      .select()
      .from(modelConnectionsTable)
      .where(eq(modelConnectionsTable.tenantId, getCurrentTenantId()))
      .orderBy(asc(modelConnectionsTable.modelConnectionId));
    return rows.map(rowToModelConnection);
  }

  async listAllConnections(): Promise<(StoredModelConnection & { tenantId: string })[]> {
    const rows = await this.db
      .select()
      .from(modelConnectionsTable)
      .orderBy(asc(modelConnectionsTable.tenantId), asc(modelConnectionsTable.modelConnectionId));
    return rows.map((row) => ({ ...rowToModelConnection(row), tenantId: row.tenantId }));
  }

  async listRoles(): Promise<StoredModelRole[]> {
    const rows = await this.db
      .select()
      .from(modelRolesTable)
      .where(eq(modelRolesTable.tenantId, getCurrentTenantId()))
      .orderBy(asc(modelRolesTable.modelRoleId));
    return rows.map(rowToModelRole);
  }

  async saveConnection(connection: StoredModelConnection): Promise<void> {
    const tenantId = getCurrentTenantId();
    const values = modelConnectionToRow(tenantId, connection, new Date());
    await this.db.transaction(async (tx) => {
      await tx
        .insert(modelConnectionsTable)
        .values(values)
        .onConflictDoUpdate({
          target: [modelConnectionsTable.tenantId, modelConnectionsTable.modelConnectionId],
          set: {
            kind: values.kind,
            label: values.label,
            sealedSettings: values.sealedSettings,
            lastTestStatus: values.lastTestStatus,
            lastTestReason: values.lastTestReason,
            lastTestedAt: values.lastTestedAt,
            updatedAt: values.updatedAt,
          },
        });
      await bumpRevision(tx, tenantId);
    });
  }

  async saveRole(role: StoredModelRole): Promise<Result<void, ResultError<"NOT_FOUND">>> {
    const tenantId = getCurrentTenantId();
    const values = modelRoleToRow(tenantId, role, new Date());
    try {
      await this.db.transaction(async (tx) => {
        await tx
          .insert(modelRolesTable)
          .values(values)
          .onConflictDoUpdate({
            target: [modelRolesTable.tenantId, modelRolesTable.modelRoleId],
            set: values,
          });
        await bumpRevision(tx, tenantId);
      });
    } catch (error) {
      if (pgErrorCode(error) !== FOREIGN_KEY_VIOLATION) throw error;
      return notFound(role.connection);
    }
    return { success: true, data: undefined };
  }

  async deleteRole(role: string): Promise<void> {
    const tenantId = getCurrentTenantId();
    await this.db.transaction(async (tx) => {
      const deleted = await tx
        .delete(modelRolesTable)
        .where(and(eq(modelRolesTable.tenantId, tenantId), eq(modelRolesTable.modelRoleId, role)))
        .returning({ role: modelRolesTable.modelRoleId });
      if (deleted.length > 0) await bumpRevision(tx, tenantId);
    });
  }

  async deleteConnection(
    connectionId: string,
  ): Promise<Result<void, ResultError<"NOT_FOUND"> | ConnectionInUseError>> {
    const tenantId = getCurrentTenantId();
    return this.db.transaction(async (tx) => {
      const roles = await tx
        .select({ role: modelRolesTable.modelRoleId })
        .from(modelRolesTable)
        .where(
          and(
            eq(modelRolesTable.tenantId, tenantId),
            eq(modelRolesTable.modelConnectionId, connectionId),
          ),
        )
        .orderBy(asc(modelRolesTable.modelRoleId));
      if (roles.length > 0) {
        return {
          success: false,
          error: {
            code: "FAILED_PRECONDITION",
            message: `connection ${connectionId} is used by a role`,
            roles: roles.map(({ role }) => role),
          },
        };
      }
      const deleted = await tx
        .delete(modelConnectionsTable)
        .where(ownedConnection(tenantId, connectionId))
        .returning({ id: modelConnectionsTable.modelConnectionId });
      if (deleted.length === 0) return notFound(connectionId);
      await bumpRevision(tx, tenantId);
      return { success: true, data: undefined };
    });
  }

  async recordTest(
    connectionId: string,
    testedSettings: Buffer,
    test: ConnectionTest,
  ): Promise<Result<boolean, ResultError<"NOT_FOUND">>> {
    const tenantId = getCurrentTenantId();
    const updated = await this.db
      .update(modelConnectionsTable)
      .set({
        lastTestStatus: test.status,
        lastTestReason: test.reason,
        lastTestedAt: test.testedAt,
      })
      .where(
        and(
          ownedConnection(tenantId, connectionId),
          eq(modelConnectionsTable.sealedSettings, testedSettings),
        ),
      )
      .returning({ id: modelConnectionsTable.modelConnectionId });
    if (updated.length > 0) return { success: true, data: true };
    const [exists] = await this.db
      .select({ id: modelConnectionsTable.modelConnectionId })
      .from(modelConnectionsTable)
      .where(ownedConnection(tenantId, connectionId));
    return exists ? { success: true, data: false } : notFound(connectionId);
  }
}

function ownedConnection(tenantId: string, connectionId: string) {
  return and(
    eq(modelConnectionsTable.tenantId, tenantId),
    eq(modelConnectionsTable.modelConnectionId, connectionId),
  );
}

function notFound(connectionId: string): { success: false; error: ResultError<"NOT_FOUND"> } {
  return {
    success: false,
    error: { code: "NOT_FOUND", message: `connection ${connectionId} not found` },
  };
}

async function bumpRevision(tx: Transaction, tenantId: string): Promise<void> {
  await tx
    .insert(modelRegistryRevisionsTable)
    .values({ tenantId, revision: 1 })
    .onConflictDoUpdate({
      target: modelRegistryRevisionsTable.tenantId,
      set: { revision: sql`${modelRegistryRevisionsTable.revision} + 1` },
    });
}
