import { describe, expect, it } from "vitest";
import { consoleUrl } from "./console";

describe("consoleUrl", () => {
  it.each([
    ["https://console.example.test", "home", "https://console.example.test/"],
    ["https://console.example.test/", "account", "https://console.example.test/account"],
    ["https://console.example.test", "signOut", "https://console.example.test/auth/sign-out"],
    [
      "https://idp.example.test/tenant",
      "security",
      "https://idp.example.test/tenant/account/security",
    ],
  ] as const)("resolves %s + %s", (issuer, page, expected) => {
    expect(consoleUrl(issuer, page)).toBe(expected);
  });
});
