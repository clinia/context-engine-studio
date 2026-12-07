import { capturingMetrics } from "@/core/observability/metrics/capture.fixture";
import { createConsoleLogger } from "@/core/logging/console-logger";
import type { LoggerAdapter } from "@clinia/observability/server";
import type { AuthTelemetry } from "../telemetry";

/**
 * Real recorders over an on-demand reader; `counted` is the counter datapoints since the previous
 * call. `warnings` and `infos` collect the logger's records at those levels.
 */
export function capturingTelemetry() {
  const { metrics, counted } = capturingMetrics();
  const warnings: { message: string; attributes?: Record<string, unknown> }[] = [];
  const infos: { message: string; attributes?: Record<string, unknown> }[] = [];
  const logger: LoggerAdapter = {
    ...createConsoleLogger(),
    info: (message, attributes) => void infos.push({ message, attributes }),
    warn: (message, attributes) => void warnings.push({ message, attributes }),
  };
  const telemetry: AuthTelemetry = { sli: metrics.sli, logger };
  return { telemetry, counted, warnings, infos };
}
