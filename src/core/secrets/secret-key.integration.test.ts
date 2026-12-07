import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  decodeSecretKey,
  generateSecretKey,
  loadSecretKey,
  loadSecretKeyRing,
  SECRET_KEY_BYTES,
} from "./secret-key";

describe("loadSecretKey", () => {
  let dir: string;
  let keyFile: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "studio-key-"));
    keyFile = path.join(dir, "data", "secret.key");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("decodes a configured key", () => {
    const key = crypto.randomBytes(SECRET_KEY_BYTES);

    expect(loadSecretKey({ key: key.toString("base64") }).equals(key)).toBe(true);
  });

  it("rejects a configured key that is not 32 bytes", () => {
    expect(() => loadSecretKey({ key: crypto.randomBytes(16).toString("base64") })).toThrow(
      /not 32 bytes/,
    );
  });

  it("generates the key file once, readable only by its owner", () => {
    const key = loadSecretKey({ keyFile });

    expect(key).toHaveLength(SECRET_KEY_BYTES);
    expect(fs.statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(loadSecretKey({ keyFile }).equals(key)).toBe(true);
  });

  it("uses a key file that already exists", () => {
    const theirs = crypto.randomBytes(SECRET_KEY_BYTES);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, theirs.toString("base64"));

    expect(loadSecretKey({ keyFile }).equals(theirs)).toBe(true);
  });

  it("rejects a key file that does not hold a key", () => {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, "short");

    expect(() => loadSecretKey({ keyFile })).toThrow(/does not hold a 32-byte base64 key/);
  });
});

describe("decodeSecretKey", () => {
  it("accepts exactly 32 bytes", () => {
    expect(decodeSecretKey(crypto.randomBytes(32).toString("base64"))).toHaveLength(32);
    expect(decodeSecretKey(crypto.randomBytes(16).toString("base64"))).toBeUndefined();
  });
});

describe("loadSecretKeyRing", () => {
  it("decodes the previous keys beside the current one", () => {
    const previous = generateSecretKey();
    const ring = loadSecretKeyRing({ current: { key: generateSecretKey() }, previous: [previous] });

    expect(ring.previous.map((key) => key.toString("base64"))).toEqual([previous]);
  });

  it("rejects a previous key that is not 32 bytes", () => {
    expect(() =>
      loadSecretKeyRing({ current: { key: generateSecretKey() }, previous: ["short"] }),
    ).toThrow(/previous secret key is not 32 bytes/);
  });
});
