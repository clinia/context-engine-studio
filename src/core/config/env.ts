import { createEnv } from "@t3-oss/env-nextjs";
import { PHASE_PRODUCTION_BUILD } from "next/constants";
import { envSchema, serverShape } from "./env-schema";

/** True during `next build`, which imports every route but runs without the server's environment. */
const building = process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD;

/** The validated environment. Throws at startup, one line per invalid variable. */
export const env = createEnv({
  server: serverShape,
  createFinalSchema: () => envSchema,
  experimental__runtimeEnv: process.env,
  skipValidation: building,
  onValidationError: (issues) => {
    throw new Error(
      issues.map((issue) => `${issue.path?.join(".") ?? "env"}: ${issue.message}`).join("\n"),
    );
  },
});

export type Env = typeof env;
