import { createObservability, type ObservabilityContext } from "@clinia/observability/server";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { otlpExportEnabled, SERVICE_NAME, SERVICE_VERSION } from "./otlp";
import { studioSpanProcessors } from "./span-processors";

/**
 * Registers the global tracer, meter and logger providers. Node runtime only.
 * - With `otlpExportEnabled()`, exports every signal over OTLP to the `OTEL_EXPORTER_OTLP_*`
 *   endpoint.
 * - Without it, writes logs to stdout as JSON lines, and exports no trace or metric.
 * - Call once, from `register()` in `instrumentation.ts`, before anything creates an instrument.
 */
export function startObservability(): ObservabilityContext {
  const otlp = otlpExportEnabled();
  const exporters = { otlp: { enabled: otlp } };
  return createObservability(
    {
      resource: { "service.name": SERVICE_NAME, "service.version": SERVICE_VERSION },
      logs: { exporters: { std: { enabled: !otlp }, otlp: { enabled: otlp } } },
      traces: { exporters },
      metrics: { exporters },
    },
    {
      // Next traces inbound requests itself. undici covers outbound `fetch`, including its trace headers.
      instrumentations: otlp
        ? [new UndiciInstrumentation(), new PgInstrumentation(), new RuntimeNodeInstrumentation()]
        : [],
      spanProcessors: studioSpanProcessors(),
    },
  );
}
