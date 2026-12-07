import packageJson from "../../../package.json";

export const SERVICE_NAME = "Clinia Context Engine Studio";

/** `service.version` on every signal, and the version of the studio's logger scope. */
export const SERVICE_VERSION = packageJson.version;

export const LOGGER_SCOPE = "clinia.studio";

/** OTLP exporters read their endpoint from `OTEL_EXPORTER_OTLP_ENDPOINT`; without it, nothing is exported. */
export function otlpExportEnabled(): boolean {
  return process.env.NEXT_RUNTIME === "nodejs" && Boolean(process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
}
