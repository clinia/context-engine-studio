import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// Patient ingest batches (FHIR bundles + documents) routinely exceed the 1 MB
// default for Server Action request bodies.
const SERVER_ACTION_BODY_LIMIT = "25mb";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  // The proxy reads `next-router-prefetch` to leave prefetches alone; Next strips it otherwise.
  // Redirects then keep their `Location` as written, and `_rsc` stays in the search.
  skipProxyUrlNormalize: true,
  output: "standalone",
  // Add the packages in transpilePackages because of standalone mode
  transpilePackages: ["@t3-oss/env-nextjs", "@t3-oss/env-core", "@clinia/context-engine-js"],
  // PGlite loads its .wasm and .data files from its own package directory.
  // @clinia/ai loads connection SDKs lazily; bundling it resolves uninstalled ones.
  // @clinia/tenancy holds the tenant scope: each bundle that inlined it would get its own, and the
  // driver instrumentation.ts creates would not see the tenant a request sets.
  // The OpenTelemetry instrumentations patch modules as they are required, so they and
  // @clinia/observability, which registers them, must load from node_modules.
  serverExternalPackages: [
    "@electric-sql/pglite",
    "@clinia/ai",
    "@clinia/tenancy",
    "@clinia/observability",
    "@opentelemetry/instrumentation-pg",
    "@opentelemetry/instrumentation-runtime-node",
    "@opentelemetry/instrumentation-undici",
  ],
  redirects: async () => [
    { source: "/settings", destination: "/models", permanent: false },
    { source: "/settings/models", destination: "/models", permanent: false },
  ],
  experimental: {
    serverActions: {
      bodySizeLimit: SERVER_ACTION_BODY_LIMIT,
    },
    // The sign-in proxy matches Server Action requests and silently truncates
    // their body past this size, which the action reports as "Unexpected end of form".
    proxyClientMaxBodySize: SERVER_ACTION_BODY_LIMIT,
    // Next 16.3 defaults to running `typescript/bin/tsc` for the build-time
    // type check. Our `typescript` dependency is aliased to the
    // `@typescript/typescript6` preview, which ships no `bin/tsc` (only
    // `bin/tsc6`), so the CLI-based check can't find it and the build fails.
    // Fall back to the TypeScript-API-based check, which resolves the alias
    // fine via `typescript/lib/typescript.js`.
    useTypeScriptCli: false,
  },
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
