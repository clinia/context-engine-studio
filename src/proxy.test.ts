import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/core/config", () => ({
  env: {},
  configFromEnv: () => ({
    auth: { enabled: false, engine: { apiUrl: "http://localhost:8000", credentials: undefined } },
  }),
}));

const { config, proxy } = await import("./proxy");

const matches = (path: string) =>
  unstable_doesMiddlewareMatch({ config, url: `https://studio.test${path}` });

describe("proxy matcher", () => {
  it.each([
    "/",
    "/healthz-co/ws1",
    "/livez-org/ws1/patients",
    "/favicons/ws1",
    "/acme/ws1",
    "/onboarding",
    "/acme/ws1/api/patients/p1/chat",
    "/auth/sign-in",
    "/auth/sign-in/error",
  ])("runs the proxy for %s", (path) => {
    expect(matches(path)).toBe(true);
  });

  it.each([
    "/healthz",
    "/livez",
    "/favicon.ico",
    "/favicon/light/favicon-16x16.png",
    "/_next/static/chunk.js",
    "/icon.svg",
    "/fonts/inter.woff2",
    "/.well-known/appspecific/com.chrome.devtools.json",
  ])("skips the proxy for %s", (path) => {
    expect(matches(path)).toBe(false);
  });
});

describe("proxy", () => {
  it("only adds the security headers on the auth routes", async () => {
    const response = await proxy(new NextRequest("https://studio.test/auth/sign-in/error"));

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("content-security-policy")).toMatch(/script-src [^;]*'nonce-/);
    expect(response.headers.get("x-frame-options")).toBe("DENY");
  });
});
