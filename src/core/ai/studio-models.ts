import "server-only";

import { createModelFactory, type ModelFactory, type ModelRegistry } from "@clinia/ai";
import { studioRoles } from "./studio-roles";

export type StudioModels = ModelFactory<typeof studioRoles>;

/**
 * The studio's models over `registry`, rebuilt after the registry's revision changes.
 * - A rebuild that fails keeps the previous models and reports to `onRefreshError`.
 * @throws when the registry's current definition does not bind every studio role.
 */
export async function createStudioModels(
  registry: ModelRegistry,
  { onRefreshError }: { onRefreshError?: (error: unknown) => void } = {},
): Promise<StudioModels> {
  return createModelFactory({ roles: studioRoles, registry, onRefreshError });
}
