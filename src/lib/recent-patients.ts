import type { Scope } from "@/lib/routes";

/** How many opened patients are remembered per workspace. */
const REMEMBERED = 20;

function storageItem(scope: Scope): string {
  return `recentPatients.${scope.org}/${scope.workspace}`;
}

/** The stored list for the workspace, as stored; `null` when none or storage is unavailable. */
export function storedRecentPatients(scope: Scope): string | null {
  try {
    return window.localStorage.getItem(storageItem(scope));
  } catch {
    return null;
  }
}

/** Reads a stored list; an unreadable one reads as empty. */
export function parseRecentPatients(stored: string | null): string[] {
  try {
    const value: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(value) ? value.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** Registry keys of the patients opened in the workspace in this browser, latest first. */
export function readRecentPatients(scope: Scope): string[] {
  return parseRecentPatients(storedRecentPatients(scope));
}

export function recordPatientVisit(scope: Scope, registryKey: string): void {
  const keys = [registryKey, ...readRecentPatients(scope).filter((key) => key !== registryKey)];
  try {
    window.localStorage.setItem(storageItem(scope), JSON.stringify(keys.slice(0, REMEMBERED)));
  } catch {
    // Unavailable storage only costs the order of the recent list.
  }
}

/**
 * The first `count` patients, recently opened ones first, then the rest in list order.
 * - Ignores remembered keys that are no longer in `patients`.
 */
export function recentFirst<T extends { registryKey: string }>(
  patients: T[],
  recentKeys: string[],
  count: number,
): T[] {
  const rank = new Map(recentKeys.map((key, index) => [key, index]));
  const recent = patients
    .filter((patient) => rank.has(patient.registryKey))
    .sort((a, b) => (rank.get(a.registryKey) ?? 0) - (rank.get(b.registryKey) ?? 0));
  const rest = patients.filter((patient) => !rank.has(patient.registryKey));
  return [...recent, ...rest].slice(0, count);
}
