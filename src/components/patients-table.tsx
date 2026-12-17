"use client";

import { useTranslations } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";

import { CreatePatientDialog } from "@/components/create-patient-dialog";
import { NoPatients } from "@/components/no-patients";
import { PatientsUnavailable } from "@/components/patients-unavailable";
import { PageBreadcrumb } from "@/components/page-breadcrumb";
import { PageHeader } from "@/components/page-header";
import { PatientAvatar } from "@/components/patient-switcher";
import { ColumnHeader } from "@/components/table-filter/column-header";
import type { SortDefinition, SortDirection } from "@/components/table-filter/definitions";
import { Button } from "@/components/ui/button";
import { AddIcon } from "@/components/ui/icons/add";
import { CloseIcon } from "@/components/ui/icons/close";
import { SearchIcon } from "@/components/ui/icons/search";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { patientLabel, usePatient } from "@/contexts/patient-provider";
import { useScope } from "@/hooks/use-scope";
import { patientHref } from "@/lib/routes";

/** Search param holding the query, so it survives a reload and the back button. */
const QUERY_PARAM = "q";
/** Focuses the search from anywhere on the page. */
const SEARCH_SHORTCUT = "/";

/**
 * Every patient, searchable by name or ID and sorted by name; a row opens its patient.
 * - `/` focuses the search; `Esc` clears it, then leaves it.
 * - From the search, `Enter` opens the first match and `↓` moves into the rows; `↑` and `↓` move
 *   between rows.
 */
export function PatientsTable() {
  const t = useTranslations("patientsTable");
  const tSwitcher = useTranslations("patientSwitcher");
  const router = useRouter();
  const scope = useScope();
  const searchParams = useSearchParams();
  const { patients, unavailable } = usePatient();
  const [query, setQuery] = React.useState(() => searchParams.get(QUERY_PARAM) ?? "");
  const [order, setOrder] = React.useState<SortDirection>("asc");
  const [createOpen, setCreateOpen] = React.useState(false);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const bodyRef = React.useRef<HTMLTableSectionElement>(null);

  const needle = query.trim().toLowerCase();
  const shown = React.useMemo(() => {
    const matching = needle
      ? patients.filter(
          (patient) =>
            patientLabel(patient).toLowerCase().includes(needle) ||
            patient.registryKey.toLowerCase().includes(needle),
        )
      : patients;
    const sign = order === "asc" ? 1 : -1;
    return matching.toSorted((a, b) => sign * patientLabel(a).localeCompare(patientLabel(b)));
  }, [patients, needle, order]);

  const open = (registryKey: string) => router.push(patientHref(scope, registryKey));

  const changeQuery = (next: string) => {
    setQuery(next);
    // Written without a navigation, so typing doesn't render the page's server components again.
    const url = new URL(window.location.href);
    if (next) url.searchParams.set(QUERY_PARAM, next);
    else url.searchParams.delete(QUERY_PARAM);
    window.history.replaceState(null, "", url);
  };

  const rows = () => Array.from(bodyRef.current?.querySelectorAll<HTMLElement>("[data-row]") ?? []);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== SEARCH_SHORTCUT || event.metaKey || event.ctrlKey || event.altKey) return;
      const { target } = event;
      if (
        target instanceof Element &&
        target.closest("input, textarea, select, [contenteditable]")
      ) {
        return;
      }
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const sort: SortDefinition = {
    id: "name",
    label: t("columnName"),
    direction: order,
    onDirectionChange: setOrder,
    defaultDirection: "asc",
  };
  const menuLabels = {
    clear: t("sortReset"),
    sort: t("sort"),
    sortAscending: t("sortAscending"),
    sortDescending: t("sortDescending"),
  };

  const createButton = (
    <Button size="sm" onClick={() => setCreateOpen(true)}>
      <AddIcon />
      {tSwitcher("createPatient")}
    </Button>
  );

  return (
    <div className="flex h-svh min-h-0 flex-col">
      <PageHeader
        breadcrumb={<PageBreadcrumb title={tSwitcher("patients")} />}
        actions={patients.length > 0 ? createButton : undefined}
      />
      {patients.length === 0 ? (
        <main className="flex flex-1 items-center justify-center p-6">
          {unavailable ? (
            <PatientsUnavailable />
          ) : (
            <NoPatients onCreate={() => setCreateOpen(true)} />
          )}
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-border px-4 py-2">
            <InputGroup className="h-8 max-w-xs">
              <InputGroupAddon>
                <SearchIcon />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchRef}
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    if (query) changeQuery("");
                    else event.currentTarget.blur();
                  } else if (event.key === "Enter" && shown[0]) {
                    open(shown[0].registryKey);
                  } else if (event.key === "ArrowDown") {
                    event.preventDefault();
                    rows()[0]?.focus();
                  }
                }}
                placeholder={t("search")}
                aria-label={t("search")}
                aria-keyshortcuts={SEARCH_SHORTCUT}
                autoComplete="off"
                spellCheck={false}
              />
              <InputGroupAddon align="inline-end">
                {query ? (
                  <InputGroupButton
                    size="icon-xs"
                    aria-label={t("clearSearch")}
                    onClick={() => {
                      changeQuery("");
                      searchRef.current?.focus();
                    }}
                  >
                    <CloseIcon />
                  </InputGroupButton>
                ) : (
                  <Kbd aria-hidden="true">{SEARCH_SHORTCUT}</Kbd>
                )}
              </InputGroupAddon>
            </InputGroup>
            <span className="ml-auto text-xs text-muted-foreground" aria-live="polite">
              {needle
                ? t("matchCount", { shown: shown.length, total: patients.length })
                : t("resultCount", { count: patients.length })}
            </span>
          </div>

          {/* The table scrolls inside its own container, so its header can stick. */}
          <div className="min-h-0 flex-1 overflow-auto [&>[data-slot=table-container]]:max-h-full">
            <Table>
              {/* Opaque, so rows scrolling under the sticky header don't show through. */}
              <TableHeader className="sticky top-0 z-10 bg-background">
                <TableRow>
                  <ColumnHeader label={t("columnName")} sort={sort} labels={menuLabels} />
                  <TableHead>{t("columnId")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody ref={bodyRef}>
                {shown.length === 0 ? (
                  <TableRow>
                    <TableCell
                      colSpan={2}
                      role="status"
                      className="py-8 text-center text-muted-foreground"
                    >
                      {t("noMatch", { query: query.trim() })}
                    </TableCell>
                  </TableRow>
                ) : (
                  shown.map((patient, index) => (
                    <TableRow
                      key={patient.registryKey}
                      data-row
                      interactive
                      // Focusable and activatable without a mouse. No `role="button"`: it would
                      // take the cells out of the accessibility tree.
                      tabIndex={0}
                      onClick={() => open(patient.registryKey)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          open(patient.registryKey);
                        } else if (event.key === "ArrowDown") {
                          event.preventDefault();
                          rows()[index + 1]?.focus();
                        } else if (event.key === "ArrowUp") {
                          event.preventDefault();
                          if (index === 0) searchRef.current?.focus();
                          else rows()[index - 1]?.focus();
                        }
                      }}
                      className="cursor-pointer focus-visible:bg-muted focus-visible:outline-none"
                    >
                      <TableCell>
                        <div className="flex items-center gap-2 font-medium">
                          <PatientAvatar item={patient} size="sm" />
                          <Highlight text={patientLabel(patient)} needle={needle} />
                        </div>
                      </TableCell>
                      <TableCell className="font-mono text-xs text-muted-foreground">
                        <Highlight text={patient.registryKey} needle={needle} />
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>
        </main>
      )}
      <CreatePatientDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}

/** `text`, with its first case-insensitive match of `needle` marked. */
function Highlight({ text, needle }: { text: string; needle: string }) {
  const start = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (start === -1) return text;
  const end = start + needle.length;
  return (
    <span>
      {text.slice(0, start)}
      <mark className="rounded-sm bg-accent/25 text-foreground">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </span>
  );
}
