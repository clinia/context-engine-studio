import { describe, expect, it } from "vitest";

import { stepKey } from "@/lib/resolution/merge-reasoning";

describe("stepKey", () => {
  it("keys a step other than identity by the step alone", () => {
    expect(stepKey("code", "laboratory")).toBe("code");
  });

  it("keys an identity match by its fact type", () => {
    expect(stepKey("identity", "medication")).toBe("identity.medication");
    expect(stepKey("identity", "laboratory")).toBe("identity.laboratory");
  });

  it("keys an identity match of a type with no wording of its own as other", () => {
    expect(stepKey("identity", "condition")).toBe("identity.other");
  });
});
