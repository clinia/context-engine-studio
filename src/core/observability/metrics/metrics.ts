import { noopSliMetricsRecorder, type SliMetricsRecorder } from "./sli";

/** The studio's metric recorders, one per instrumentation scope. */
export interface StudioMetrics {
  readonly sli: SliMetricsRecorder;
}

/** Discards every measurement. For test doubles. */
export const noopMetrics: StudioMetrics = {
  sli: noopSliMetricsRecorder,
};
