import { describe, expect, it } from "vitest";
import { UNTESTED, type StoredModelConnection } from "@/persistence/model-registry-repository";
import {
  modelConnectionToRow,
  PgModelConnectionSchema,
  rowToModelConnection,
  type NewPgModelConnection,
  type PgModelConnection,
} from "./pg-model-connection";

const NOW = new Date("2026-11-01T00:00:00.000Z");

const connection: StoredModelConnection = {
  connectionId: "anthropic",
  kind: "anthropic",
  label: "Anthropic",
  sealedSettings: Buffer.from([1, 2, 3]),
  lastTest: UNTESTED,
};

/** Promotes an insert row to the select shape the read mapper consumes. */
function asSelectRow(row: NewPgModelConnection): PgModelConnection {
  return PgModelConnectionSchema.parse(row);
}

describe("modelConnectionToRow", () => {
  it("stamps both timestamps with now", () => {
    expect(modelConnectionToRow("t1", connection, NOW)).toEqual({
      tenantId: "t1",
      modelConnectionId: "anthropic",
      kind: "anthropic",
      label: "Anthropic",
      sealedSettings: Buffer.from([1, 2, 3]),
      lastTestStatus: "untested",
      lastTestReason: null,
      lastTestedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
  });

  it("rejects an empty connection id and an unknown kind", () => {
    expect(() => modelConnectionToRow("t1", { ...connection, connectionId: "" }, NOW)).toThrow();
    expect(() =>
      modelConnectionToRow(
        "t1",
        { ...connection, kind: "nope" as StoredModelConnection["kind"] },
        NOW,
      ),
    ).toThrow(/unknown connection kind/);
  });
});

describe("rowToModelConnection", () => {
  it("round-trips through the row", () => {
    expect(rowToModelConnection(asSelectRow(modelConnectionToRow("t1", connection, NOW)))).toEqual(
      connection,
    );
  });
});
