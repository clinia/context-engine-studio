/** The studio's routes, as `app/` names them. Keep in step with the folders under `src/app`. */
const ROUTES = [
  "/",
  "/onboarding",
  "/healthz",
  "/livez",
  "/auth/sign-in",
  "/auth/sign-in/error",
  "/auth/[...all]",
  "/[org]",
  "/[org]/models",
  "/[org]/workspaces",
  "/[org]/workspaces/[workspace]",
  "/[org]/workspaces/[workspace]/patients",
  "/[org]/workspaces/[workspace]/patients/[patientId]",
  "/[org]/workspaces/[workspace]/patients/[patientId]/ingestions",
  "/[org]/workspaces/[workspace]/patients/[patientId]/resolutions",
  "/[org]/workspaces/[workspace]/patients/[patientId]/chats/[id]",
  "/[org]/workspaces/[workspace]/api/patients/[patientId]/chat",
].map((route) => route.split("/").filter(Boolean));

export const UNMATCHED_ROUTE = "/[unmatched]";

/**
 * The route a URL or path renders, with its dynamic segments left as their names, such as
 * `/[org]/workspaces/[workspace]/patients/[patientId]`.
 * - Drops the origin, the query and the hash.
 * - Prefers a static segment over a dynamic one, as Next does.
 * - {@link UNMATCHED_ROUTE} for any other path, so no segment of it is ever reported.
 */
export function routePattern(urlOrPath: string): string {
  const segments = pathnameOf(urlOrPath).split("/").filter(Boolean);
  const match = ROUTES.filter((route) => matches(route, segments)).sort(
    (a, b) => dynamicCount(a) - dynamicCount(b),
  )[0];
  return match ? `/${match.join("/")}` : UNMATCHED_ROUTE;
}

function pathnameOf(urlOrPath: string): string {
  try {
    return new URL(urlOrPath, "http://studio.invalid").pathname;
  } catch {
    return "";
  }
}

function matches(route: string[], segments: string[]): boolean {
  const last = route.at(-1);
  if (last?.startsWith("[...")) {
    return (
      segments.length >= route.length &&
      route.slice(0, -1).every((part, i) => fits(part, segments[i]))
    );
  }
  return route.length === segments.length && route.every((part, i) => fits(part, segments[i]));
}

// A segment already written as a pattern, such as `[unmatched]`, only fits itself.
function fits(part: string, segment: string | undefined): boolean {
  return part === segment || (isDynamic(part) && !segment?.startsWith("["));
}

function isDynamic(part: string): boolean {
  return part.startsWith("[");
}

function dynamicCount(route: string[]): number {
  return route.filter(isDynamic).length;
}
