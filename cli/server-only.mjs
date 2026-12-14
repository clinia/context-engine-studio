// Preloaded by `pnpm cli`: resolves `server-only` to an empty module, as Next, tsup and vitest do.
import { registerHooks } from "node:module";

const empty = import.meta.resolve("next/dist/compiled/server-only/empty.js");

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "server-only") return { url: empty, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
