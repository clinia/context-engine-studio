import { describe, expect, it } from "vitest";

import { initials } from "./initials";

describe("initials", () => {
  it.each([
    ["Main Prod", "MP"],
    ["main  prod  eu", "MP"],
    ["  Sandbox ", "S"],
    ["", ""],
  ])("%j gives %j", (name, expected) => {
    expect(initials(name)).toBe(expected);
  });
  it("keeps a first character outside the basic plane whole", () => {
    expect(initials("🩺 Clinic")).toBe("🩺C");
  });
});
