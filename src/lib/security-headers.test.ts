import { nosecone } from "@nosecone/next";
import { describe, expect, it } from "vitest";
import { securityHeaderOptions } from "./security-headers";

type Urls = { faroUrl?: string; issuerUrl?: string; avatarOrigins?: string[] };

function headersFor(urls: Urls = {}) {
  return nosecone(securityHeaderOptions(urls));
}

function cspFor(options?: Urls) {
  const policy = headersFor(options).get("content-security-policy") ?? "";
  return new Map(
    policy
      .split(";")
      .map((directive) => directive.trim())
      .filter(Boolean)
      .map((directive) => {
        const [name, ...sources] = directive.split(" ");
        return [name, sources] as const;
      }),
  );
}

describe("securityHeaderOptions", () => {
  it("only trusts scripts carrying the request's nonce", () => {
    const scripts = cspFor().get("script-src");

    expect(scripts).toContain("'strict-dynamic'");
    expect(scripts?.some((source) => /^'nonce-.+'$/.test(source))).toBe(true);
    expect(scripts).not.toContain("'unsafe-inline'");
  });

  it("generates a different nonce on every request", () => {
    const options = securityHeaderOptions({});
    const nonceOf = () =>
      nosecone(options)
        .get("content-security-policy")
        ?.match(/'nonce-([^']+)'/)?.[1];

    expect(nonceOf()).toBeDefined();
    expect(nonceOf()).not.toEqual(nonceOf());
  });

  it("forbids plugins, base rewriting and being framed", () => {
    const policy = cspFor();

    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
  });

  it("leaves form-action unset so sign-in redirects still work", () => {
    expect(cspFor().has("form-action")).toBe(false);
  });

  it("leaves requests on plain http, for a studio served without TLS", () => {
    expect(cspFor().has("upgrade-insecure-requests")).toBe(false);
  });

  it("loads the signed-in user's avatar from the identity provider only", () => {
    const images = cspFor({ issuerUrl: "https://idp.example.com/oauth2" }).get("img-src");

    expect(images).toContain("https://idp.example.com");
    expect(images).not.toContain("https:");
  });

  it("loads avatars from the extra origins given, without their paths", () => {
    const images = cspFor({
      issuerUrl: "https://idp.example.com",
      avatarOrigins: ["https://cdn.example.com/avatars", "https://idp.example.com"],
    }).get("img-src");

    expect(images?.filter((source) => source.startsWith("https://"))).toEqual([
      "https://idp.example.com",
      "https://cdn.example.com",
    ]);
  });

  it("connects to the studio's own origin only without a Faro URL", () => {
    expect(cspFor().get("connect-src")).toEqual(["'self'"]);
  });

  it("lets Faro report to its collector origin, without the path holding its key", () => {
    const connect = cspFor({ faroUrl: "https://collector.example.com/collect/key" }).get(
      "connect-src",
    );

    expect(connect).toContain("https://collector.example.com");
    expect(connect).not.toContain("https://collector.example.com/collect/key");
  });

  it("ignores a Faro URL it cannot parse", () => {
    const policy = headersFor({ faroUrl: "not a url" }).get("content-security-policy");

    expect(policy).not.toContain("not a url");
  });

  it("keeps the other headers from breaking sign-in", () => {
    const headers = headersFor();

    expect(headers.has("cross-origin-embedder-policy")).toBe(false);
    expect(headers.get("cross-origin-opener-policy")).toBe("same-origin-allow-popups");
    expect(headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("strict-transport-security")).toContain("max-age=");
  });
});
