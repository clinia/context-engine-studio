import { describe, expect, it } from "vitest";
import { routePattern, UNMATCHED_ROUTE } from "./route-pattern";

function appRoutes(): string[] {
  // Listed by Vite when it compiles this test; nothing is imported.
  const files = Object.keys(import.meta.glob(["../../app/**/page.tsx", "../../app/**/route.ts"]));
  return files.map((file) => file.replace(/^\.\.\/\.\.\/app/, "").replace(/\/[^/]+$/, "") || "/");
}

describe("routePattern", () => {
  it.each([
    ["/", "/"],
    ["/acme", "/[org]"],
    ["/acme/workspaces", "/[org]/workspaces"],
    ["/acme/models", "/[org]/models"],
    ["/acme/workspaces/ws_1", "/[org]/workspaces/[workspace]"],
    ["/acme/workspaces/ws_1/patients", "/[org]/workspaces/[workspace]/patients"],
    [
      "/acme/workspaces/ws_1/patients/MRN-0042",
      "/[org]/workspaces/[workspace]/patients/[patientId]",
    ],
    [
      "/acme/workspaces/ws_1/patients/MRN-0042/resolutions",
      "/[org]/workspaces/[workspace]/patients/[patientId]/resolutions",
    ],
    [
      "/acme/workspaces/ws_1/patients/MRN-0042/chats/7c9e6679-7425-40de-944b-e07fc1f90ae7",
      "/[org]/workspaces/[workspace]/patients/[patientId]/chats/[id]",
    ],
    [
      "/acme/workspaces/ws_1/api/patients/MRN-0042/chat",
      "/[org]/workspaces/[workspace]/api/patients/[patientId]/chat",
    ],
    ["/auth/sign-in", "/auth/sign-in"],
    ["/auth/callback/clinia", "/auth/[...all]"],
    ["/onboarding", "/onboarding"],
  ])("maps %s to %s", (pathname, pattern) => {
    expect(routePattern(pathname)).toBe(pattern);
  });

  it("drops the origin, query and hash", () => {
    expect(
      routePattern(
        "https://studio.example.com/acme/workspaces/ws_1/patients/MRN-0042?q=Jane%20Doe#facts",
      ),
    ).toBe("/[org]/workspaces/[workspace]/patients/[patientId]");
  });

  it("reports no segment of a path no route serves", () => {
    expect(routePattern("/acme/workspaces/ws_1/patients/MRN-0042/notes/Jane-Doe")).toBe(
      UNMATCHED_ROUTE,
    );
  });

  it("knows every route the app serves", () => {
    const routes = appRoutes();
    expect(routes).toContain("/[org]/workspaces/[workspace]/patients/[patientId]");
    for (const route of routes) {
      expect(routePattern(route), route).toBe(route);
    }
  });
});
