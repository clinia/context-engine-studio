import { defineConfig } from "tsup";

/** Bundles the CLI into `dist/cli.mjs`, runnable without the package's `node_modules`. */
export default defineConfig({
  entry: { cli: "cli/index.ts" },
  format: ["esm"],
  target: "node26",
  platform: "node",
  outDir: "dist",
  outExtension: () => ({ js: ".mjs" }),
  splitting: false,
  clean: true,
  // Everything bundled except PGlite, which loads its .wasm/.data from its own directory,
  // and pg's optional native binding.
  noExternal: [/^(?!@electric-sql\/pglite|pg-native)/],
  esbuildPlugins: [
    {
      // Next.js provides `server-only`; outside Next it guards nothing.
      name: "server-only",
      setup(build) {
        build.onResolve({ filter: /^server-only$/ }, () => ({
          path: "server-only",
          namespace: "empty",
        }));
        build.onLoad({ filter: /.*/, namespace: "empty" }, () => ({ contents: "" }));
      },
    },
  ],
  // Bundled CommonJS dependencies call `require` for Node builtins.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
