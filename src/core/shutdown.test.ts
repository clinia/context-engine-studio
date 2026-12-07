import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { flushOnSigterm } from "./shutdown";

const provider = () => ({ forceFlush: vi.fn(async () => {}), shutdown: vi.fn(async () => {}) });

describe("flushOnSigterm", () => {
  it("flushes every provider once on SIGTERM, and shuts none down", () => {
    const signals = new EventEmitter();
    const providers = [provider(), provider()];

    flushOnSigterm(providers, signals);
    signals.emit("SIGTERM");
    signals.emit("SIGTERM");

    for (const { forceFlush, shutdown } of providers) {
      expect(forceFlush).toHaveBeenCalledOnce();
      expect(shutdown).not.toHaveBeenCalled();
    }
  });

  it("does nothing before SIGTERM, and skips a provider that cannot flush", () => {
    const signals = new EventEmitter();
    const flushing = provider();

    flushOnSigterm([{}, flushing], signals);
    expect(flushing.forceFlush).not.toHaveBeenCalled();
    signals.emit("SIGTERM");

    expect(flushing.forceFlush).toHaveBeenCalledOnce();
  });
});
