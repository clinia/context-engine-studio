import {
  InMemoryLogRecordExporter,
  LoggerProvider,
  SimpleLogRecordProcessor,
} from "@opentelemetry/sdk-logs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStudioLogger } from "./logger";

const exporter = new InMemoryLogRecordExporter();
const loggerProvider = new LoggerProvider({
  processors: [new SimpleLogRecordProcessor({ exporter })],
});

vi.mock("@clinia/observability/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@clinia/observability/server")>();
  return {
    ...actual,
    createCliniaLogger: ({ name, version }: { name: string; version?: string }) =>
      new actual.CliniaLogger(
        loggerProvider.getLogger(name, version) as ConstructorParameters<
          typeof actual.CliniaLogger
        >[0],
      ),
  };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  exporter.reset();
});

describe("createStudioLogger", () => {
  it("tags every exported record audience=application, beside its bindings", () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "http://localhost:4318");

    createStudioLogger({ component: "proxy" }).child({ step: "a" }).info("hello", { n: 1 });

    expect(exporter.getFinishedLogRecords().map((record) => record.attributes)).toEqual([
      { audience: "application", component: "proxy", step: "a", n: 1 },
    ]);
  });

  it("goes through the logger provider when export is off", () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", "");

    createStudioLogger({ component: "proxy" }).info("hello");

    expect(exporter.getFinishedLogRecords().map((record) => record.attributes)).toEqual([
      { audience: "application", component: "proxy" },
    ]);
  });

  it("prints to the console without an audience outside the Node runtime", () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    createStudioLogger({ component: "proxy" }).info("hello");

    expect(info).toHaveBeenCalledWith("hello", { component: "proxy" });
    expect(exporter.getFinishedLogRecords()).toEqual([]);
  });
});
