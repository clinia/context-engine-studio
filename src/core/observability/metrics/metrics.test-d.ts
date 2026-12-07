import { describe, it } from "vitest";
import type { StudioMetrics } from "./metrics";
import { noopSliMetricsRecorder, type SliMetricsRecorder } from "./sli";

// The scope is a literal type: a recorder of another scope cannot fill the SLI slot.
describe("StudioMetrics", () => {
  it("rejects a recorder of another scope in the SLI slot", () => {
    const usage = { ...noopSliMetricsRecorder, meterName: "clinia.studio.usage" as const };
    const swapped: StudioMetrics = {
      // @ts-expect-error a recorder of another scope is not an SLI recorder
      sli: usage,
    };
    void swapped;
  });

  it("rejects an object with the recorder's methods and no scope", () => {
    const methods: Omit<SliMetricsRecorder, "meterName"> = noopSliMetricsRecorder;
    // @ts-expect-error a recorder declares its scope
    const unscoped: SliMetricsRecorder = methods;
    void unscoped;
  });
});
