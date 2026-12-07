import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CliniaError } from "@clinia/errorx";

/** Length of a secret key, in bytes. */
export const SECRET_KEY_BYTES = 32;

export type SecretKeySource =
  /** Base64 of {@link SECRET_KEY_BYTES} bytes. */
  | { key: string }
  /** Holds the key in base64. Generated on first load when absent. */
  | { keyFile: string };

/** The current key, and previous keys that still open values sealed before a rotation. */
export type SecretKeyRingSource = {
  current: SecretKeySource;
  /** Each base64 of {@link SECRET_KEY_BYTES} bytes. */
  previous: readonly string[];
};

/** A new random key, in base64. */
export function generateSecretKey(): string {
  return crypto.randomBytes(SECRET_KEY_BYTES).toString("base64");
}

/** Returns `undefined` unless `base64` decodes to exactly {@link SECRET_KEY_BYTES} bytes. */
export function decodeSecretKey(base64: string): Buffer | undefined {
  const key = Buffer.from(base64.trim(), "base64");
  return key.length === SECRET_KEY_BYTES ? key : undefined;
}

/**
 * The configured key, or the key in `keyFile`, which is generated with mode `0600` when absent.
 * - Two processes generating at once both end up with the first file written.
 * @throws CliniaError `INTERNAL` when the configured key or the key file does not hold a key, or the
 *   key file cannot be read or written.
 */
export function loadSecretKey(source: SecretKeySource): Buffer {
  if ("key" in source) {
    const decoded = decodeSecretKey(source.key);
    if (!decoded)
      throw new CliniaError("INTERNAL", "configured secret key is not 32 bytes of base64");
    return decoded;
  }
  const { keyFile } = source;
  try {
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    fs.writeFileSync(keyFile, generateSecretKey(), {
      flag: "wx",
      mode: 0o600,
    });
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") {
      throw new CliniaError("INTERNAL", "secret key file could not be created", { cause });
    }
  }
  let content: string;
  try {
    content = fs.readFileSync(keyFile, "utf8");
  } catch (cause) {
    throw new CliniaError("INTERNAL", "secret key file could not be read", { cause });
  }
  const decoded = decodeSecretKey(content);
  if (!decoded)
    throw new CliniaError("INTERNAL", "secret key file does not hold a 32-byte base64 key");
  return decoded;
}

/**
 * The current key, as {@link loadSecretKey} loads it, and the decoded previous keys.
 * @throws CliniaError `INTERNAL` when a key cannot be loaded or a previous key is not 32 bytes.
 */
export function loadSecretKeyRing({ current, previous }: SecretKeyRingSource): {
  current: Buffer;
  previous: Buffer[];
} {
  return {
    current: loadSecretKey(current),
    previous: previous.map((key) => {
      const decoded = decodeSecretKey(key);
      if (!decoded)
        throw new CliniaError("INTERNAL", "previous secret key is not 32 bytes of base64");
      return decoded;
    }),
  };
}
