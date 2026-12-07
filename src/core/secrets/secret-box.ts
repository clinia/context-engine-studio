import crypto from "node:crypto";
import { CliniaError, type Result, type ResultError } from "@clinia/errorx";
import { SECRET_KEY_BYTES } from "./secret-key";

const VERSION = 1;
const KEY_ID_BYTES = 8;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID_START = 1;
const IV_START = KEY_ID_START + KEY_ID_BYTES;
const TAG_START = IV_START + IV_BYTES;
const HEADER_BYTES = TAG_START + TAG_BYTES;

export type OpenedSecret = {
  plaintext: string;
  /** Sealed with a previous key: seal it again to move it to the current one. */
  stale: boolean;
};

/**
 * Encrypts strings with AES-256-GCM under a current key, and opens values sealed with it or with
 * a previous key.
 * - A sealed value names its key by id, the first 8 bytes of the key's SHA-256.
 * - `context` is authenticated with the value: a sealed value opens only with the context it was
 *   sealed with.
 */
export class SecretBox {
  readonly #current: { id: Buffer; key: Buffer };
  readonly #keys: Map<string, Buffer>;

  /** @throws CliniaError `INTERNAL` when a key is not {@link SECRET_KEY_BYTES} long. */
  constructor(current: Buffer, previous: readonly Buffer[] = []) {
    for (const key of [current, ...previous]) {
      if (key.length !== SECRET_KEY_BYTES) {
        throw new CliniaError("INTERNAL", "secret key is not 32 bytes");
      }
    }
    this.#current = { id: keyId(current), key: current };
    this.#keys = new Map(previous.map((key) => [keyId(key).toString("hex"), key]));
    this.#keys.set(this.#current.id.toString("hex"), current);
  }

  /** Whether previous keys were given, so values may need sealing again. */
  get rotating(): boolean {
    return this.#keys.size > 1;
  }

  seal(plaintext: string, context: string): Buffer {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv("aes-256-gcm", this.#current.key, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return Buffer.concat([
      Buffer.from([VERSION]),
      this.#current.id,
      iv,
      cipher.getAuthTag(),
      ciphertext,
    ]);
  }

  /** Fails with `FAILED_PRECONDITION` for an unknown key, another context, or an altered value. */
  open(sealed: Buffer, context: string): Result<OpenedSecret, ResultError<"FAILED_PRECONDITION">> {
    const unreadable = {
      success: false,
      error: { code: "FAILED_PRECONDITION", message: "sealed value does not open with these keys" },
    } as const;
    if (sealed.length < HEADER_BYTES || sealed[0] !== VERSION) return unreadable;
    const id = sealed.subarray(KEY_ID_START, IV_START);
    const key = this.#keys.get(id.toString("hex"));
    if (!key) return unreadable;
    try {
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        sealed.subarray(IV_START, TAG_START),
      );
      decipher.setAAD(Buffer.from(context, "utf8"));
      decipher.setAuthTag(sealed.subarray(TAG_START, HEADER_BYTES));
      const plaintext = Buffer.concat([
        decipher.update(sealed.subarray(HEADER_BYTES)),
        decipher.final(),
      ]).toString("utf8");
      return { success: true, data: { plaintext, stale: !id.equals(this.#current.id) } };
    } catch {
      return unreadable;
    }
  }
}

function keyId(key: Buffer): Buffer {
  return crypto.createHash("sha256").update(key).digest().subarray(0, KEY_ID_BYTES);
}
