import { describe, expect, it } from "vitest";
import type { StoredModelRole } from "@/persistence/model-registry-repository";
import {
  modelRoleToRow,
  PgModelRoleSchema,
  rowToModelRole,
  type NewPgModelRole,
  type PgModelRole,
} from "./pg-model-role";

const NOW = new Date("2026-11-01T00:00:00.000Z");

const role: StoredModelRole = {
  role: "chat",
  connection: "anthropic",
  model: "claude-opus-4-8",
  settings: { temperature: 0 },
};

/** Promotes an insert row to the select shape the read mapper consumes. */
function asSelectRow(row: NewPgModelRole): PgModelRole {
  return PgModelRoleSchema.parse(row);
}

describe("modelRoleToRow", () => {
  it("names the role and its connection by their ids, and stamps now", () => {
    expect(modelRoleToRow("t1", role, NOW)).toEqual({
      tenantId: "t1",
      modelRoleId: "chat",
      modelConnectionId: "anthropic",
      modelName: "claude-opus-4-8",
      settings: { temperature: 0 },
      updatedAt: NOW,
    });
  });

  it("rejects an empty model, and settings the role binding does not know", () => {
    expect(() => modelRoleToRow("t1", { ...role, model: "" }, NOW)).toThrow();
    expect(() =>
      modelRoleToRow("t1", { ...role, settings: { nope: 1 } as StoredModelRole["settings"] }, NOW),
    ).toThrow();
  });
});

describe("rowToModelRole", () => {
  it("round-trips through the row", () => {
    expect(rowToModelRole(asSelectRow(modelRoleToRow("t1", role, NOW)))).toEqual(role);
  });
});
