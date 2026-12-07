import { defineUnscopedRouteHandler } from "@/core/request-scope";

/**
 * Readiness probe: 200 `ok` once the database is reachable and fully migrated, 503 with the
 * problem otherwise.
 */
export const GET = defineUnscopedRouteHandler(async (driver) => {
  const report = await driver.getHealthCheck().check();
  return report.healthy ? new Response("ok") : new Response(report.problem, { status: 503 });
});
