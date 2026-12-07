// On globalThis, so a second `register()` in the same process, such as after a dev hot reload,
// sets nothing up again.
const REGISTERED = Symbol.for("context-engine-studio.registered");
const globalForRegister = globalThis as { [REGISTERED]?: Promise<void> };

/**
 * Starts telemetry, exported over OTLP when `OTEL_EXPORTER_OTLP_ENDPOINT` is set, readies the
 * database, then starts the driver. A database that cannot be opened stops the server.
 * - Creates and migrates a PGlite database, so `pnpm dev` and `pnpm start` need no setup step.
 * - Leaves a Postgres database to `pnpm cli deps migrate`.
 * - Runs once per process; telemetry is flushed on `SIGTERM`.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  return (globalForRegister[REGISTERED] ??= start());
}

async function start() {
  // Repeated here: it is what drops the Node-only imports below from the Edge bundle.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { otlpExportEnabled } = await import("@/core/observability/otlp");
  const { createMetrics, noopMetrics } = await import("@/core/observability/metrics");
  const { TelemetryAttributes } = await import("@/core/observability/attributes");
  const { createStudioLogger } = await import("@/core/observability/logger");
  const { setProxyTelemetry } = await import("@/core/observability/proxy-telemetry");
  const { startObservability } = await import("@/core/observability/setup");
  const { flushOnSigterm } = await import("@/core/shutdown");
  // First, so nothing logs before the logger provider is registered.
  const { tracerProvider, meterProvider, loggerProvider } = startObservability();
  flushOnSigterm([tracerProvider, meterProvider, loggerProvider]);
  const metrics = otlpExportEnabled() ? createMetrics({ meterProvider }) : noopMetrics;
  setProxyTelemetry({
    metrics,
    logger: createStudioLogger({ [TelemetryAttributes.COMPONENT]: "proxy" }),
  });

  const { configFromEnv, env } = await import("@/core/config");
  const { prepareDatabase } = await import("@/persistence/postgres/database/database-manager");
  await prepareDatabase(configFromEnv(env).database, createStudioLogger());

  const { initDriver } = await import("@/core/driver");
  await initDriver(metrics).start();
}
