"use client";

import { useTranslations } from "next-intl";

import { deletedKinds, formatDuration, isDeletion } from "@/components/ingestions/format";
import { formatAbsolute, formatRelative } from "@/lib/format-date";
import { IngestionStatusBadge } from "@/components/ingestions/ingestion-status-badge";
import { Badge } from "@/components/ui/badge";
import { ColumnHeader } from "@/components/table-filter/column-header";
import type { FilterDefinition, SortDefinition } from "@/components/table-filter/definitions";
import type { FilterMenuLabels } from "@/components/table-filter/filter-menu";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { Ingestion } from "@clinia/context-engine-js";

/** Sum of the three staged counts, which is what the row has room for. */
function stagedTotal({ staged }: Ingestion): number {
  return staged.facts + staged.events + staged.narratives;
}

export function IngestionsTable({
  ingestions,
  selectedId,
  onSelect,
  now,
  filters,
  sorts,
  menuLabels,
}: {
  ingestions: Ingestion[];
  selectedId: string | null;
  onSelect: (ingestionId: string) => void;
  /** Shared clock for every relative timestamp in the page. */
  now: number;
  /** Filterable columns, matched to their column by `id`. */
  filters: FilterDefinition[];
  /** Sortable columns, matched to their column by `id`. */
  sorts: SortDefinition[];
  menuLabels: FilterMenuLabels;
}) {
  const t = useTranslations("ingestions");
  const filterFor = (id: string) => filters.find((definition) => definition.id === id);
  const sortFor = (id: string) => sorts.find((definition) => definition.id === id);

  return (
    <Table>
      {/* Opaque, so rows scrolling under the sticky header don't show through. */}
      <TableHeader className="sticky top-0 z-10 bg-background">
        <TableRow>
          <ColumnHeader
            label={t("columnStatus")}
            filter={filterFor("status")}
            labels={menuLabels}
          />
          <TableHead>{t("columnSource")}</TableHead>
          <TableHead>{t("columnStaged")}</TableHead>
          <TableHead>{t("columnDuration")}</TableHead>
          <ColumnHeader
            label={t("columnReceived")}
            sort={sortFor("receivedAt")}
            filter={filterFor("receivedAt")}
            labels={menuLabels}
          />
        </TableRow>
      </TableHeader>
      <TableBody>
        {ingestions.map((ingestion) => {
          const duration = formatDuration(ingestion.startedAt, ingestion.completedAt);
          const deletion = isDeletion(ingestion);
          const kinds = deletedKinds(ingestion);
          const staged = stagedTotal(ingestion);
          return (
            <TableRow
              key={ingestion.ingestionId}
              data-state={ingestion.ingestionId === selectedId ? "selected" : undefined}
              interactive
              onClick={() => onSelect(ingestion.ingestionId)}
              // Focusable and activatable, so opening a submission does not
              // require a mouse. No `role="button"`: that would replace the
              // row's own role and take its cells out of the accessibility
              // tree, costing a screen reader the columns to read the
              // submission by.
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                onSelect(ingestion.ingestionId);
              }}
              className="cursor-pointer focus-visible:bg-muted focus-visible:outline-none"
            >
              <TableCell>
                <IngestionStatusBadge status={ingestion.status} />
              </TableCell>
              <TableCell>
                <span className="flex items-center gap-2">
                  <span className="font-mono text-xs text-muted-foreground">
                    {kinds.length > 0
                      ? `${ingestion.source} · ${kinds.join(", ")}`
                      : ingestion.source}
                  </span>
                  {deletion && <Badge variant="outline">{t("deletedBadge")}</Badge>}
                </span>
              </TableCell>
              <TableCell className="tabular-nums">
                {deletion && staged === 0 ? "—" : staged}
              </TableCell>
              <TableCell className="tabular-nums text-muted-foreground">
                {duration ?? "—"}
              </TableCell>
              <TableCell className="whitespace-nowrap" title={formatAbsolute(ingestion.receivedAt)}>
                {formatRelative(ingestion.receivedAt, now)}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
