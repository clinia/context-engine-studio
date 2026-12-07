import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const HTTP_METHOD = "/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/";
const USE_SERVER = "Program:has(> ExpressionStatement[directive='use server'])";
const SERVER_ACTIONS = [
  {
    selector: `${USE_SERVER} > ExportNamedDeclaration > FunctionDeclaration`,
    message: "Define server actions with defineAction.",
  },
  {
    selector: `${USE_SERVER} > ExportNamedDeclaration > VariableDeclaration > VariableDeclarator:not([init.callee.name='defineAction'])`,
    message: "Define server actions with defineAction.",
  },
];
const ROUTE_HANDLERS = [
  {
    selector: `ExportNamedDeclaration > FunctionDeclaration[id.name=${HTTP_METHOD}]`,
    message: "Define route handlers with defineRouteHandler or defineUnscopedRouteHandler.",
  },
  {
    selector: `ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name=${HTTP_METHOD}]:not([init.callee.name=/^define(Unscoped)?RouteHandler$/])`,
    message: "Define route handlers with defineRouteHandler or defineUnscopedRouteHandler.",
  },
];
// Only src/core/observability holds a Meter or the global providers.
const METRICS_MESSAGE = "Record through driver.getMetrics(). See src/core/observability/metrics.";
const METER_CALLS = [
  {
    selector: "CallExpression[callee.property.name='getMeter']",
    message: METRICS_MESSAGE,
  },
  {
    selector: "CallExpression[callee.property.name=/^(getMeterProvider|setGlobalMeterProvider)$/]",
    message: METRICS_MESSAGE,
  },
];
const LOGS_MESSAGE = "Log through createStudioLogger. See src/core/observability/logger.ts.";
const TELEMETRY_IMPORTS = {
  paths: [
    { name: "@opentelemetry/api", importNames: ["metrics"], message: METRICS_MESSAGE },
    { name: "@opentelemetry/api-logs", importNames: ["logs"], message: LOGS_MESSAGE },
  ],
  // The observability package, which re-exports the metrics API.
  patterns: [
    {
      group: ["@*/observability", "@*/observability/*"],
      importNames: ["metrics"],
      message: METRICS_MESSAGE,
    },
  ],
};
const SOURCES = ["src/**/*.ts", "src/**/*.tsx"];
const ROUTES = ["src/app/**/route.ts"];
const OBSERVABILITY_MODULE = ["src/core/observability/**"];

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Route handlers and server actions run inside the request's scope only through these wrappers.
  {
    files: SOURCES,
    rules: {
      "no-restricted-syntax": ["error", ...SERVER_ACTIONS],
    },
  },
  {
    files: SOURCES,
    ignores: OBSERVABILITY_MODULE,
    rules: {
      "no-restricted-syntax": ["error", ...SERVER_ACTIONS, ...METER_CALLS],
      "no-restricted-imports": ["error", TELEMETRY_IMPORTS],
    },
  },
  {
    files: ROUTES,
    rules: {
      "no-restricted-syntax": ["error", ...ROUTE_HANDLERS, ...METER_CALLS],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "dist/**",
  ]),
]);

export default eslintConfig;
