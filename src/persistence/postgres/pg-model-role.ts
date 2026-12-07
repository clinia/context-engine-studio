import {
  StoredModelRoleSchema,
  type StoredModelRole,
} from "@/persistence/model-registry-repository";
import type { z } from "zod";
import { createInsertSchema, createSelectSchema } from "./schema-factory";
import { modelRolesTable } from "./schema";

export const PgModelRoleSchema = createSelectSchema(modelRolesTable);
export type PgModelRole = z.infer<typeof PgModelRoleSchema>;

export const NewPgModelRoleSchema = createInsertSchema(modelRolesTable);
export type NewPgModelRole = z.infer<typeof NewPgModelRoleSchema>;

export function rowToModelRole(row: PgModelRole): StoredModelRole {
  return StoredModelRoleSchema.parse({
    role: row.modelRoleId,
    connection: row.modelConnectionId,
    model: row.modelName,
    settings: row.settings,
  });
}

export function modelRoleToRow(tenantId: string, role: StoredModelRole, now: Date): NewPgModelRole {
  const parsed = StoredModelRoleSchema.parse(role);
  return {
    tenantId,
    modelRoleId: parsed.role,
    modelConnectionId: parsed.connection,
    modelName: parsed.model,
    settings: parsed.settings,
    updatedAt: now,
  };
}
