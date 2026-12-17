// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { readRecentPatients, recentFirst, recordPatientVisit } from "@/lib/recent-patients";

const SCOPE = { org: "acme", workspace: "ws1" };
const patients = (...keys: string[]) => keys.map((registryKey) => ({ registryKey }));

afterEach(() => window.localStorage.clear());

describe("recordPatientVisit", () => {
  it("keeps the latest visit first, once, per workspace", () => {
    recordPatientVisit(SCOPE, "a");
    recordPatientVisit(SCOPE, "b");
    recordPatientVisit(SCOPE, "a");

    expect(readRecentPatients(SCOPE)).toEqual(["a", "b"]);
    expect(readRecentPatients({ org: "acme", workspace: "ws2" })).toEqual([]);
  });

  it("remembers at most 20 patients", () => {
    for (let i = 0; i < 25; i++) recordPatientVisit(SCOPE, `p-${i}`);

    expect(readRecentPatients(SCOPE)).toHaveLength(20);
    expect(readRecentPatients(SCOPE)[0]).toBe("p-24");
  });

  it("reads an unreadable value as no visits", () => {
    window.localStorage.setItem("recentPatients.acme/ws1", "{not json");

    expect(readRecentPatients(SCOPE)).toEqual([]);
  });
});

describe("recentFirst", () => {
  it("puts opened patients first, latest first, then fills from the list", () => {
    const list = patients("a", "b", "c", "d", "e", "f", "g");

    expect(recentFirst(list, ["f", "c"], 5).map((p) => p.registryKey)).toEqual([
      "f",
      "c",
      "a",
      "b",
      "d",
    ]);
  });

  it("ignores remembered patients that are gone and shows all of a short list", () => {
    expect(recentFirst(patients("a", "b"), ["x", "b"], 5).map((p) => p.registryKey)).toEqual([
      "b",
      "a",
    ]);
  });
});
