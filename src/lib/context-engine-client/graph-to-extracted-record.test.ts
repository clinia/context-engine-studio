import { describe, expect, it } from "vitest";

import type { ExtractedFactPayload } from "@/lib/context-engine-client/graph-payloads";
import { toExtractedRecord } from "@/lib/context-engine-client/graph-to-extracted-record";

const source = {
  type: "fhir",
  origin: "ehr",
  ref: "Observation/a",
  recordedAt: null,
  ingestedAt: "2026-01-01T00:00:00Z",
} as const;
const shared = { source, ingestionId: "ing_1" };

describe("toExtractedRecord", () => {
  it("dates a condition with its effective period", () => {
    const payload: ExtractedFactPayload = {
      ...shared,
      type: "condition",
      display: "COPD",
      status: "active",
      effectivePeriod: { start: "2020-01-01" },
    };
    expect(toExtractedRecord("ef_1", payload)).toMatchObject({
      display: "COPD",
      status: "active",
      codes: [],
      when: { start: "2020-01-01", end: null },
    });
  });

  it("dates an immunization with the instant it occurred", () => {
    const payload: ExtractedFactPayload = {
      ...shared,
      type: "immunization",
      display: "Influenza",
      status: "completed",
      occurredAt: "2025-10-01",
    };
    expect(toExtractedRecord("ef_2", payload).when).toEqual({ start: "2025-10-01", end: null });
  });

  it("dates a lab record with the instant it was collected", () => {
    const glucose = { system: "http://loinc.org", code: "2345-7", display: "Glucose" };
    const payload: ExtractedFactPayload = {
      ...shared,
      type: "laboratory",
      display: "Glucose",
      codes: [glucose],
      occurredAt: "2025-10-01",
    };
    expect(toExtractedRecord("ef_3", payload)).toMatchObject({
      display: "Glucose",
      status: null,
      codes: [glucose],
      when: { start: "2025-10-01", end: null },
    });
  });
});
