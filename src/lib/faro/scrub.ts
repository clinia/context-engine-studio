import type { TransportItem } from "@grafana/faro-web-sdk";
import { routePattern } from "./route-pattern";

export const REDACTED = "[redacted]";

/** Keys whose value is always redacted. */
const SECRET_FIELD = /cookie|authorization|token|secret|password|api[-_]?key/i;
/** Web-vitals keys holding a CSS selector, whose ids and classes can name what the page shows. */
const SELECTOR_FIELD = /^(element|interaction_target|largest_shift_target)$/;
/** Sent unscrubbed: trace and span ids, OTLP timestamps. */
const TRACE_ID_FIELD =
  /^(traceId|spanId|parentSpanId|trace_id|span_id|parent_span_id|\w*UnixNano)$/;

const FHIR_REFERENCE =
  /\b(Patient|Practitioner|PractitionerRole|RelatedPerson|Encounter|Observation|Condition|DocumentReference|MedicationRequest|Organization)\/[\w.-]+/g;
const ABSOLUTE_URL = /\bhttps?:\/\/[^\s"'<>()`]+/g;
// A path after anything but a word character, a dot or a slash, so `a/b` and `Chrome/120` stay.
const RELATIVE_PATH = /(^|[^\w./\]-])(\/(?!\/)[^\s"'<>()`]*)/g;
// A route written without its leading slash, such as `acme/workspaces/ws_1`.
const BARE_ROUTE = /(^|[^\w./:~\]-])([\w.~-]+\/(?:workspaces|patients)\/[^\s"'<>()`]*)/g;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
const BEARER = /\b(Bearer|Basic)\s+[\w~+/.=-]+/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_ID = /\b[0-9a-f]{16,}\b/gi;

/**
 * Faro's `beforeSend`: rewrites the item so no patient data, id, token or cookie leaves the browser.
 * - An exception keeps its type and stack frames; its message becomes {@link REDACTED}.
 * - Every other string, keys included, goes through {@link scrubText}.
 * - Values under a credential-like key become {@link REDACTED}.
 */
export function scrubItem<P>(item: TransportItem<P>): TransportItem<P> {
  const scrubbed = scrubValue(item) as TransportItem<P>;
  const payload = scrubbed.payload as { value?: unknown };
  if (scrubbed.type === "exception" && typeof payload.value === "string") payload.value = REDACTED;
  return scrubbed;
}

function scrubValue(value: unknown, key?: string): unknown {
  if (key !== undefined && SECRET_FIELD.test(key)) return REDACTED;
  if (typeof value === "string") {
    if (key !== undefined && SELECTOR_FIELD.test(key)) return scrubSelector(value);
    return key !== undefined && TRACE_ID_FIELD.test(key) ? value : scrubText(value);
  }
  if (Array.isArray(value)) return value.map((entry) => scrubValue(entry));
  if (value === null || typeof value !== "object") return value;
  // OTLP attributes are `{ key, value }` pairs: the secret is in `value`, named by `key`.
  const record = value as Record<string, unknown>;
  if (typeof record.key === "string" && "value" in record && SECRET_FIELD.test(record.key)) {
    return { ...record, value: { stringValue: REDACTED } };
  }
  return Object.fromEntries(
    Object.entries(record).map(([k, v]) => [
      TRACE_ID_FIELD.test(k) ? k : scrubText(k),
      scrubValue(v, k),
    ]),
  );
}

/**
 * `text` with URLs and paths reduced to their route pattern, without query or hash, and
 * credentials, emails, FHIR references and ids replaced.
 * - Next's `/_next/` asset paths are kept, so stack traces still map to source.
 */
export function scrubText(text: string): string {
  return decodePercent(text)
    .replace(JWT, "[token]")
    .replace(BEARER, "$1 [token]")
    .replace(ABSOLUTE_URL, (url) => scrubUrl(url))
    .replace(RELATIVE_PATH, (_, lead: string, path: string) => `${lead}${scrubPath(path)}`)
    .replace(
      BARE_ROUTE,
      (_, lead: string, route: string) => `${lead}${scrubPath(`/${route}`).slice(1)}`,
    )
    .replace(FHIR_REFERENCE, "$1/[id]")
    .replace(EMAIL, "[email]")
    .replace(/\S+/g, (word) =>
      word.includes("/_next/") ? word : word.replace(UUID, "[id]").replace(HEX_ID, "[id]"),
    );
}

/** Decodes the encoded `/` and `:` that hide a path inside a query string. */
function decodePercent(text: string): string {
  return text.replace(/%2F/gi, "/").replace(/%3A/gi, ":");
}

function scrubUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${scrubPath(parsed.pathname)}`;
  } catch {
    return REDACTED;
  }
}

function scrubPath(path: string): string {
  let pathname: string;
  try {
    // Resolves `..`, so `/_next/../<route>` is not kept as an asset path.
    pathname = new URL(path, "http://studio.invalid").pathname;
  } catch {
    return REDACTED;
  }
  return pathname.startsWith("/_next/") ? pathname : routePattern(pathname);
}

/** `selector` with its element names kept and every id, class and attribute dropped. */
function scrubSelector(selector: string): string {
  return selector.replace(/[#.][^\s>+~#.[:]+|\[[^\]]*\]/g, "");
}
