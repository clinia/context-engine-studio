/** SQLSTATE for a foreign key that names no row. */
export const FOREIGN_KEY_VIOLATION = "23503";

const SQLSTATE = /^[0-9A-Z]{5}$/;

/** The SQLSTATE of a rejected statement, found through any `cause` chain wrapping the driver error. */
export function pgErrorCode(error: unknown): string | undefined {
  const seen = new Set<object>();
  for (let current = error; current && typeof current === "object";) {
    if (seen.has(current)) return undefined;
    seen.add(current);
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && SQLSTATE.test(code)) return code;
    current = cause;
  }
  return undefined;
}
