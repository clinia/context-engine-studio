import type { LoggerAdapter } from "@clinia/observability/server";
import { createStudioLogger } from "@/core/observability/logger";
import { TelemetryAttributes } from "./attributes";
import { noopMetrics, type StudioMetrics } from "./metrics";

/** What the proxy records and logs through; it cannot reach the driver. */
export interface ProxyTelemetry {
  metrics: StudioMetrics;
  logger: LoggerAdapter;
}

// On globalThis: the proxy is bundled apart from instrumentation.ts, and gets its own copy of
// this module.
const PROXY_TELEMETRY = Symbol.for("context-engine-studio.proxy-telemetry");
const globalForProxy = globalThis as { [PROXY_TELEMETRY]?: ProxyTelemetry };

/** Hands `telemetry` to the proxy. Call once, from `register()` in `instrumentation.ts`. */
export function setProxyTelemetry(telemetry: ProxyTelemetry): void {
  globalForProxy[PROXY_TELEMETRY] = telemetry;
}

/**
 * What {@link setProxyTelemetry} handed over; before it is called, no-op recorders and the studio
 * logger.
 */
export function getProxyTelemetry(): ProxyTelemetry {
  return (
    globalForProxy[PROXY_TELEMETRY] ?? {
      metrics: noopMetrics,
      logger: createStudioLogger({ [TelemetryAttributes.COMPONENT]: "proxy" }),
    }
  );
}
