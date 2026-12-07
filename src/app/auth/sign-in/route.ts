import { safeReturnTo, startSignIn } from "@/core/auth";
import { defineUnscopedRouteHandler } from "@/core/request-scope";

/** Starts sign-in at the identity provider, then returns to the `returnTo` path. 404 when sign-in is disabled. */
export const GET = defineUnscopedRouteHandler(async (driver, req) => {
  const auth = driver.getAuth();
  if (!auth) return new Response(null, { status: 404 });
  const returnTo = safeReturnTo(new URL(req.url).searchParams.get("returnTo"));
  return startSignIn(auth, returnTo, driver.getMetrics().sli);
});
