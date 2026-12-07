import type { Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { tryGetCurrentTenant } from "@/core/scope";
import { TelemetryAttributes } from "./attributes";

const COLLAPSED_PREFIXES = ["GET /_next/static", "GET /_next/data", "GET /_next/image"];

/** The auth callback's query carries the authorization `code` and `state`. */
const QUERY_DROPPED_PATH = "/auth/callback/";

const URL_ATTRIBUTES = ["http.target", "url.full", "url.query"] as const;

abstract class OnStartProcessor implements SpanProcessor {
  abstract onStart(span: Span): void;
  onEnd(): void {}
  forceFlush(): Promise<void> {
    return Promise.resolve();
  }
  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}

/** Collapses asset span names onto their prefix, so each asset doesn't get a span name of its own. */
export class SpanNameProcessor extends OnStartProcessor {
  onStart(span: Span): void {
    const prefix = COLLAPSED_PREFIXES.find((p) => span.name.startsWith(p));
    if (prefix) span.updateName(prefix);
  }
}

/** Removes the query from the URL attributes of an auth callback span, so no code or state is exported. */
export class CallbackQueryProcessor extends OnStartProcessor {
  // Next sets `http.target` when it starts its inbound span; `onEnding` covers one set later.
  onStart(span: Span): void {
    stripCallbackQuery(span);
  }
  onEnding(span: Span): void {
    stripCallbackQuery(span);
  }
}

function stripCallbackQuery(span: Span): void {
  const target = span.attributes["http.target"] ?? span.attributes["url.full"];
  if (typeof target !== "string" || !target.includes(QUERY_DROPPED_PATH)) return;
  for (const key of URL_ATTRIBUTES) {
    const value = span.attributes[key];
    if (typeof value !== "string") continue;
    span.setAttribute(key, key === "url.query" ? "" : value.split("?")[0]);
  }
}

/**
 * Stamps `tenant.id` on every span started inside a tenant scope; outside one, it sets nothing.
 * - Misses a span started before the scope is entered, such as Next's inbound request span.
 */
export class TenantSpanProcessor extends OnStartProcessor {
  onStart(span: Span): void {
    const tenantId = tryGetCurrentTenant()?.id;
    if (tenantId !== undefined) span.setAttribute(TelemetryAttributes.TENANT_ID, tenantId);
  }
}

/** The span processors every studio tracer provider runs, ahead of its exporters. */
export function studioSpanProcessors(): SpanProcessor[] {
  return [new SpanNameProcessor(), new CallbackQueryProcessor(), new TenantSpanProcessor()];
}
