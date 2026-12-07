import {
  StoredModelConnectionSchema,
  type StoredModelConnection,
} from "@/persistence/model-registry-repository";
import type { z } from "zod";
import { createInsertSchema, createSelectSchema } from "./schema-factory";
import { modelConnectionsTable } from "./schema";

export const PgModelConnectionSchema = createSelectSchema(modelConnectionsTable);
export type PgModelConnection = z.infer<typeof PgModelConnectionSchema>;

export const NewPgModelConnectionSchema = createInsertSchema(modelConnectionsTable);
export type NewPgModelConnection = z.infer<typeof NewPgModelConnectionSchema>;

export function rowToModelConnection(row: PgModelConnection): StoredModelConnection {
  return StoredModelConnectionSchema.parse({
    connectionId: row.modelConnectionId,
    kind: row.kind,
    label: row.label,
    sealedSettings: row.sealedSettings,
    lastTest: {
      status: row.lastTestStatus,
      reason: row.lastTestReason,
      testedAt: row.lastTestedAt,
    },
  });
}

/** `now` stamps both timestamps; an upsert keeps the stored `createdAt`. */
export function modelConnectionToRow(
  tenantId: string,
  connection: StoredModelConnection,
  now: Date,
): NewPgModelConnection {
  const parsed = StoredModelConnectionSchema.parse(connection);
  return {
    tenantId,
    modelConnectionId: parsed.connectionId,
    kind: parsed.kind,
    label: parsed.label,
    sealedSettings: parsed.sealedSettings,
    lastTestStatus: parsed.lastTest.status,
    lastTestReason: parsed.lastTest.reason,
    lastTestedAt: parsed.lastTest.testedAt,
    createdAt: now,
    updatedAt: now,
  };
}
