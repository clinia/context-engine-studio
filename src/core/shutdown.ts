type Flushable = { forceFlush?(): Promise<void> };

/**
 * On `SIGTERM`, starts exporting what each telemetry provider holds. The providers stay up, so
 * the requests Next drains before it exits keep recording.
 * - Next does not wait for the flush: it can be cut short, and anything recorded after it is
 *   exported only if a periodic export runs before the exit.
 * - Flushes once, however many `SIGTERM`s arrive.
 */
export function flushOnSigterm(
  providers: readonly object[],
  signals: Pick<NodeJS.EventEmitter, "once"> = process,
): void {
  signals.once("SIGTERM", () => {
    void Promise.allSettled(providers.map((provider) => (provider as Flushable).forceFlush?.()));
  });
}
