import { describe, expect, it } from "vitest";

import { IngestionsTable } from "@/components/ingestions/ingestions-table";
import { renderHtml } from "@/test/render";
import type { Ingestion } from "@clinia/context-engine-js";

const base: Ingestion = {
  ingestionId: "ing_01",
  source: "fhir/r4",
  mimeType: "application/fhir+json",
  status: "succeeded",
  receivedAt: "2026-11-16T10:00:00.000Z",
  startedAt: null,
  completedAt: null,
  failure: null,
  staged: { facts: 0, events: 0, narratives: 0, messages: 0 },
  intake: [],
};

function render(ingestion: Ingestion): string {
  return renderHtml(
    <IngestionsTable
      ingestions={[ingestion]}
      selectedId={null}
      onSelect={() => {}}
      now={0}
      filters={[]}
      sorts={[]}
      menuLabels={{ clear: "", sortAscending: "", sortDescending: "", sort: "" }}
    />,
  );
}

/** The row's cells, each as its text. */
function cells(html: string): string[] {
  const body = html.slice(html.indexOf("<tbody"));
  return [...body.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(([, cell]) =>
    (cell ?? "").replaceAll(/<[^>]+>/g, ""),
  );
}

describe("IngestionsTable", () => {
  it("shows a delete's kind and a Deleted badge, with no staged count", () => {
    const [, source, staged] = cells(
      render({
        ...base,
        mimeType: null,
        intake: [
          {
            unit: "resource",
            received: 1,
            entries: [{ kind: "AllergyIntolerance", outcome: "deleted", count: 1 }],
          },
        ],
      }),
    );

    expect(source).toBe("fhir/r4 · AllergyIntoleranceDeleted");
    expect(staged).toBe("—");
  });

  it("shows a Deleted badge on a delete not yet applied", () => {
    const [, source] = cells(
      render({ ...base, mimeType: null, intake: [{ unit: "resource", received: 1, entries: [] }] }),
    );

    expect(source).toBe("fhir/r4Deleted");
  });

  it("shows an ignored submission as staging 0, with no badge", () => {
    const [, source, staged] = cells(
      render({
        ...base,
        intake: [
          {
            unit: "resource",
            received: 1,
            entries: [{ kind: "Condition", outcome: "ignored", reason: "not_found", count: 1 }],
          },
        ],
      }),
    );

    expect(source).toBe("fhir/r4");
    expect(staged).toBe("0");
  });
});
