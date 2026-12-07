import type { ChatModels, StudioModelRegistry, StudioModels } from "@/core/ai";
import type { Auth, WorkspaceDirectory } from "@/core/auth";
import type { Result, ResultError } from "@clinia/errorx";
import type { Config } from "@/core/config";
import type { LoggerAdapter } from "@clinia/observability/server";
import type { HealthCheck } from "@/core/health/health-check";
import type { StudioMetrics } from "@/core/observability/metrics";
import type { RequestScopeResolver } from "@/core/request-scope";
import type { ContextEngine } from "@/core/engine/context-engine-connector";
import type { Repositories } from "@/persistence";

/** The studio process's state and external dependencies. */
export interface Driver {
  getConfig(): Config;
  /** `undefined` when sign-in is disabled. */
  getAuth(): Auth | undefined;
  /** `undefined` when sign-in is disabled. */
  getWorkspaceDirectory(): WorkspaceDirectory | undefined;
  getRequestScopeResolver(): RequestScopeResolver;
  getRepositories(): Repositories;
  /**
   * The engine clients for the current request: the selected workspace's with sign-in enabled,
   * the configured engine's otherwise.
   * @throws CliniaError `UNAUTHENTICATED` when sign-in is enabled and the request carries no
   *   workspace token.
   */
  getContextEngine(): Promise<ContextEngine>;
  getHealthCheck(): HealthCheck;
  getMetrics(): StudioMetrics;
  getLogger(): LoggerAdapter;
  /** @throws CliniaError `FAILED_PRECONDITION` before {@link start} resolves. */
  getModelRegistry(): StudioModelRegistry;
  /** @throws CliniaError `FAILED_PRECONDITION` before {@link start} resolves. */
  getChatModels(): ChatModels;
  /**
   * The models, built from the model registry on first success and rebuilt as it changes.
   * - Fails with `FAILED_PRECONDITION` while a studio role has no model.
   * @throws CliniaError `FAILED_PRECONDITION` before {@link start} resolves.
   * @throws CliniaError `INTERNAL` when the registry binds every role but its models do not build.
   */
  getModels(): Promise<Result<StudioModels, ResultError<"FAILED_PRECONDITION">>>;
  /**
   * Loads the secret keys, generating the key file when there is none, then seals again any model
   * connection sealed with a previous key. Idempotent.
   * - A failure to seal again is logged, not thrown.
   * @throws CliniaError `INTERNAL` when the keys cannot be loaded.
   */
  start(): Promise<void>;
  /** Closes the database. Idempotent. */
  close(): Promise<void>;
}
