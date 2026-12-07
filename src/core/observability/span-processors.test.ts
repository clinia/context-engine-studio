import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import { describe, expect, it } from "vitest";
import { runWithTenant, runWithUser } from "@/core/scope";
import { studioSpanProcessors } from "./span-processors";

function tracing() {
  const exporter = new InMemorySpanExporter();
  const tracer = new BasicTracerProvider({
    spanProcessors: [...studioSpanProcessors(), new SimpleSpanProcessor(exporter)],
  }).getTracer("test");
  const attributes = () => exporter.getFinishedSpans().map((span) => span.attributes);
  return { tracer, attributes };
}

describe("TenantSpanProcessor", () => {
  it("stamps tenant.id on a span started inside a tenant scope, and no user id", () => {
    const { tracer, attributes } = tracing();

    runWithUser({ id: "user-1" }, () =>
      runWithTenant({ id: "tenant-1" }, () => tracer.startSpan("work").end()),
    );

    expect(attributes()).toEqual([{ "tenant.id": "tenant-1" }]);
  });

  it("sets nothing, and does not throw, outside a tenant scope", () => {
    const { tracer, attributes } = tracing();

    expect(() => tracer.startSpan("work").end()).not.toThrow();

    expect(attributes()).toEqual([{}]);
  });
});
