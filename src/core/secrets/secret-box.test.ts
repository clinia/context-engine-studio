import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { SecretBox } from "./secret-box";
import { SECRET_KEY_BYTES } from "./secret-key";

const newBox = () => new SecretBox(crypto.randomBytes(SECRET_KEY_BYTES));

describe("SecretBox", () => {
  it("opens what it sealed, with the same context", () => {
    const box = newBox();
    const sealed = box.seal("sk-ant-123", "a");

    expect(sealed.toString("utf8")).not.toContain("sk-ant-123");
    expect(box.open(sealed, "a")).toEqual({
      success: true,
      data: { plaintext: "sk-ant-123", stale: false },
    });
  });

  it("does not open under an unknown key", () => {
    const sealed = newBox().seal("s", "a");

    expect(newBox().open(sealed, "a")).toMatchObject({
      success: false,
      error: { code: "FAILED_PRECONDITION" },
    });
  });

  it("does not open with another context", () => {
    const box = newBox();

    expect(box.open(box.seal("s", "a"), "b").success).toBe(false);
  });

  it("does not open an altered, truncated or unknown-version value", () => {
    const box = newBox();
    const sealed = box.seal("s", "a");
    const altered = Buffer.from(sealed);
    altered[altered.length - 1]! ^= 1;
    const otherVersion = Buffer.from(sealed);
    otherVersion[0] = 2;

    expect(box.open(altered, "a").success).toBe(false);
    expect(box.open(sealed.subarray(0, 10), "a").success).toBe(false);
    expect(box.open(otherVersion, "a").success).toBe(false);
  });

  it("seals the same value differently each time", () => {
    const box = newBox();

    expect(box.seal("s", "a").equals(box.seal("s", "a"))).toBe(false);
  });

  it("opens a value sealed with a previous key, and reports it stale", () => {
    const oldKey = crypto.randomBytes(SECRET_KEY_BYTES);
    const sealed = new SecretBox(oldKey).seal("s", "a");
    const rotated = new SecretBox(crypto.randomBytes(SECRET_KEY_BYTES), [oldKey]);

    expect(rotated.open(sealed, "a")).toEqual({
      success: true,
      data: { plaintext: "s", stale: true },
    });
    expect(rotated.open(rotated.seal("s", "a"), "a")).toEqual({
      success: true,
      data: { plaintext: "s", stale: false },
    });
    expect(rotated.rotating).toBe(true);
    expect(newBox().rotating).toBe(false);
  });

  it("rejects a key of the wrong length", () => {
    expect(() => new SecretBox(crypto.randomBytes(16))).toThrow(/32 bytes/);
  });
});
