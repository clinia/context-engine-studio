import { createCliniaLogger, type LoggerAdapter } from "@clinia/observability/server";
import { createConsoleLogger } from "@/core/logging/console-logger";
import { LogAudience, TelemetryAttributes } from "./attributes";
import { LOGGER_SCOPE, SERVICE_VERSION } from "./otlp";

/**
 * The studio's logger, through the logger provider `register()` in `instrumentation.ts`
 * registers: exported over OTLP when `otlpExportEnabled()`, written to stdout as JSON lines
 * otherwise.
 * - Every record carries `audience=application` and the trace id of the request it ran in.
 * - Records emitted before `register()` has registered the provider are dropped.
 * - Prints to the console outside the Node runtime, such as in tests; without an audience.
 */
export function createStudioLogger(bindings: Record<string, unknown> = {}): LoggerAdapter {
  if (process.env.NEXT_RUNTIME !== "nodejs") return createConsoleLogger(bindings);
  return createCliniaLogger({ name: LOGGER_SCOPE, version: SERVICE_VERSION })
    .child({ [TelemetryAttributes.AUDIENCE]: LogAudience.APPLICATION })
    .child(bindings);
}
