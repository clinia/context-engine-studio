import type {
  Coding,
  ExtractedFactPayload,
  SourceReference,
} from "@/lib/context-engine-client/graph-payloads";

/** One extracted record, with the codes an exact-code merge compared. */
export type ExtractedRecord = {
  id: string;
  display: string;
  type: ExtractedFactPayload["type"];
  status: string | null;
  codes: Coding[];
  /** An instant, a range, or `null`, whichever the record dated itself with. */
  when: { start: string | null; end: string | null } | null;
  source: SourceReference;
};

type When = ExtractedRecord["when"];

function instant(at: string | undefined): When {
  return at ? { start: at, end: null } : null;
}

function period(range: { start?: string; end?: string } | undefined): When {
  return range ? { start: range.start ?? null, end: range.end ?? null } : null;
}

function displayed(
  id: string,
  payload: ExtractedFactPayload,
  status: string | null,
  when: When,
): ExtractedRecord {
  return {
    id,
    display: payload.display,
    type: payload.type,
    status,
    codes: payload.codes ?? [],
    when,
    source: payload.source,
  };
}

/** The record an `extracted_fact` node's payload reads as. An instant wins over a period when a record has both. */
export function toExtractedRecord(id: string, payload: ExtractedFactPayload): ExtractedRecord {
  switch (payload.type) {
    case "condition":
    case "medication":
    case "allergy":
    case "device":
    case "insurance":
    case "directive":
      return displayed(id, payload, payload.status, period(payload.effectivePeriod));
    case "immunization":
      return displayed(id, payload, payload.status, instant(payload.occurredAt));
    case "laboratory":
    case "panel":
      return displayed(id, payload, null, instant(payload.occurredAt));
    case "social_history":
      return displayed(
        id,
        payload,
        null,
        instant(payload.occurredAt) ?? period(payload.effectivePeriod),
      );
    case "family_history":
    case "demographic":
      return displayed(id, payload, null, null);
    default:
      return payload satisfies never;
  }
}
