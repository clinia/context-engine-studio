import { getTableName, is, sql } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import type { PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import path from "node:path";
import { afterAll, beforeAll, beforeEach } from "vitest";
import type { LoggerAdapter } from "@clinia/observability/server";
import * as schema from "../schema";
import { openPglite } from "./connection";

const MIGRATIONS = path.resolve(import.meta.dirname, "../../../../migrations");

const TABLES = Object.values(schema)
  .filter((value) => is(value, PgTable))
  .map((table) => sql.identifier(getTableName(table)));

export const silentLogger: LoggerAdapter = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
  flush: async () => {},
};

/**
 * An in-memory PGlite for the calling suite: migrated once, emptied before each test, closed
 * after the last. Call it inside `describe`.
 */
export function withPglite(): PgliteDatabase<typeof schema> {
  const { db, close } = openPglite();
  beforeAll(() => migrate(db, { migrationsFolder: MIGRATIONS }));
  beforeEach(() => db.execute(sql`TRUNCATE ${sql.join(TABLES, sql`, `)}`));
  afterAll(close);
  return db;
}
