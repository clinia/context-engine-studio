import { handleAuthRequest } from "@/core/auth";
import type { Driver } from "@/core/driver";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { defineUnscopedRouteHandler } from "@/core/request-scope";

async function handle(driver: Driver, req: Request) {
  return handleAuthRequest(driver.getAuth(), req, {
    sli: driver.getMetrics().sli,
    logger: driver.getLogger().child({ [TelemetryAttributes.COMPONENT]: "auth" }),
  });
}

export const GET = defineUnscopedRouteHandler(handle);
export const POST = defineUnscopedRouteHandler(handle);
