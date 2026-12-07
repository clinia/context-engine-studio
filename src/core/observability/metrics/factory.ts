import type { MeterProvider } from "@opentelemetry/api";
import type { StudioMetrics } from "./metrics";
import { SLI_METER_NAME } from "./names";
import { createSliMetricsRecorder } from "./sli";

export interface MetricsDeps {
  meterProvider: MeterProvider;
}

export function createMetrics({ meterProvider }: MetricsDeps): StudioMetrics {
  return {
    sli: createSliMetricsRecorder(meterProvider.getMeter(SLI_METER_NAME)),
  };
}
