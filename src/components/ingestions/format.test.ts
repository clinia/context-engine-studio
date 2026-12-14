import { describe, expect, it } from "vitest";

import {
  deletedKinds,
  formatByteLimit,
  formatPageRanges,
  isDeletion,
} from "@/components/ingestions/format";
import type { Ingestion } from "@clinia/context-engine-js";

describe("formatPageRanges", () => {
  it.each([
    [[2], "2"],
    [[1, 3], "1, 3"],
    [[1, 2], "1–2"],
    [[1, 2, 3, 5, 7, 8], "1–3, 5, 7–8"],
    [Array.from({ length: 200 }, (_, i) => i + 1), "1–200"],
    [[], ""],
  ])("writes %j as %s", (pages, expected) => {
    expect(formatPageRanges(pages)).toBe(expected);
  });
});

describe("formatByteLimit", () => {
  it.each([
    [1000, "1 kB"],
    [10_000_000, "10 MB"],
    [1_500_000, "1.5 MB"],
    [1_001_000, "1.001 MB"],
    [2_500_000_000, "2.5 GB"],
    [1536, "1.5 KiB"],
    [524_288, "512 KiB"],
    [20 * 1024 ** 2, "20 MiB"],
    [67_108_864, "64 MiB"],
    [3 * 1024 ** 4, "3 TiB"],
    [512, "512 bytes"],
    [50_000_001, "50000001 bytes"],
  ])("writes %d as %s", (bytes, expected) => {
    expect(formatByteLimit(bytes)).toBe(expected);
  });
});

describe("deletedKinds and isDeletion", () => {
  const item = (entries: NonNullable<Ingestion["intake"]>[number]["entries"]) => ({
    unit: "resource" as const,
    received: entries.length,
    entries,
  });

  it("names each kind a submission deleted, once, in intake order", () => {
    const intake = [
      item([
        { kind: "Condition", count: 1, outcome: "structured" },
        { kind: "AllergyIntolerance", count: 1, outcome: "deleted" },
        { kind: "Condition", count: 2, outcome: "deleted" },
      ]),
      item([{ kind: "AllergyIntolerance", count: 1, outcome: "deleted" }]),
    ];

    expect(deletedKinds({ intake })).toEqual(["AllergyIntolerance", "Condition"]);
    expect(isDeletion({ mimeType: "application/fhir+json", intake })).toBe(true);
  });

  it("counts a delete request not yet applied as a deletion, naming no kind", () => {
    const intake = [item([])];

    expect(deletedKinds({ intake })).toEqual([]);
    expect(isDeletion({ mimeType: null, intake })).toBe(true);
  });

  it("does not count a submission that deleted nothing", () => {
    const intake = [
      item([{ kind: "Condition", count: 1, outcome: "ignored", reason: "not_found" }]),
    ];

    expect(isDeletion({ mimeType: "application/fhir+json", intake })).toBe(false);
    expect(isDeletion({ mimeType: "application/fhir+json", intake: undefined })).toBe(false);
  });
});
