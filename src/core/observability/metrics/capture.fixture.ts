import {
  AggregationTemporality,
  DataPointType,
  MeterProvider,
  MetricReader,
  type MetricData,
} from "@opentelemetry/sdk-metrics";
import { createMetrics } from "./factory";
import { SLI_METER_NAME } from "./names";

/** Collects only when asked, with no exporter and no timer. DELTA, so a double emission shows as two. */
class OnDemandMetricReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.DELTA });
  }

  protected async onShutdown(): Promise<void> {}
  protected async onForceFlush(): Promise<void> {}
}

/**
 * Real recorders over an on-demand reader. `counted` and `measured` return the SLI scope's
 * datapoints since the previous collection: call one of them once per test.
 */
export function capturingMetrics() {
  const reader = new OnDemandMetricReader();
  const metrics = createMetrics({ meterProvider: new MeterProvider({ readers: [reader] }) });

  const collect = async (): Promise<readonly MetricData[]> => {
    const { resourceMetrics } = await reader.collect();
    return resourceMetrics.scopeMetrics
      .filter((scope) => scope.scope.name === SLI_METER_NAME)
      .flatMap((scope) => scope.metrics);
  };

  return {
    metrics,
    counted: async () =>
      (await collect()).flatMap((metric) =>
        metric.dataPointType === DataPointType.HISTOGRAM
          ? []
          : metric.dataPoints.map((point) => ({
              name: metric.descriptor.name,
              value: point.value,
              attributes: point.attributes,
            })),
      ),
    measured: async () =>
      (await collect()).flatMap((metric) =>
        metric.dataPointType === DataPointType.HISTOGRAM
          ? metric.dataPoints.map((point) => ({
              name: metric.descriptor.name,
              unit: metric.descriptor.unit,
              count: point.value.count,
              sum: point.value.sum,
              boundaries: point.value.buckets.boundaries,
              attributes: point.attributes,
            }))
          : [],
      ),
  };
}
