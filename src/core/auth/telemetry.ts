import type { SliMetricsRecorder } from "@/core/observability/metrics";
import type { LoggerAdapter } from "@clinia/observability/server";

export interface AuthTelemetry {
  sli: SliMetricsRecorder;
  logger: LoggerAdapter;
}
