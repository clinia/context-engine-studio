import { describe, expect, it } from "vitest";
import { settingsHref, settingsReturnPath } from "./settings-sidebar";

describe("settingsReturnPath", () => {
  it("returns to the studio path the settings were opened from", () => {
    expect(settingsReturnPath("/patients/p1/chat/c1")).toBe("/patients/p1/chat/c1");
  });

  it("falls back to / for a missing, external, or settings path", () => {
    expect(settingsReturnPath(null)).toBe("/");
    expect(settingsReturnPath("https://example.test")).toBe("/");
    expect(settingsReturnPath("//example.test")).toBe("/");
    expect(settingsReturnPath("/settings/models")).toBe("/");
  });
});

describe("settingsHref", () => {
  it("carries where the settings were opened from", () => {
    expect(settingsHref("/settings/models", "/patients/p 1")).toBe(
      "/settings/models?from=%2Fpatients%2Fp%201",
    );
    expect(settingsHref("/settings/models", null)).toBe("/settings/models");
  });
});
