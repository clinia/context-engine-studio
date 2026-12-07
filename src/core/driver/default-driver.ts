import "server-only";

import {
  RegistryChatModels,
  type ChatModels,
  createStudioModels,
  EncryptedStudioModelRegistry,
  STUDIO_ROLES,
  type StudioModelRegistry,
  type StudioModels,
} from "@/core/ai";
import {
  createAuth,
  UserInfoWorkspaceDirectory,
  type Auth,
  type WorkspaceDirectory,
} from "@/core/auth";
import { configFromEnv, env, type Config } from "@/core/config";
import { DefaultHealthCheck, type HealthCheck } from "@/core/health/health-check";
import { TelemetryAttributes } from "@/core/observability/attributes";
import { createStudioLogger } from "@/core/observability/logger";
import { noopMetrics, type StudioMetrics } from "@/core/observability/metrics";
import { loadSecretKeyRing, SecretBox } from "@/core/secrets";
import type { ModelRegistry } from "@clinia/ai";
import { CliniaError, type Result, type ResultError } from "@clinia/errorx";
import { getCurrentTenant, runWithTenant } from "@/core/scope";
import {
  LocalRequestScopeResolver,
  SessionRequestScopeResolver,
  type RequestScopeResolver,
} from "@/core/request-scope";
import {
  type ContextEngine,
  type ContextEngineConnector,
  SessionContextEngineConnector,
  StaticContextEngineConnector,
} from "@/core/engine/context-engine-connector";
import { errorMessage } from "@/lib/result";
import type { Repositories } from "@/persistence";
import { PgChatRepository } from "@/persistence/postgres/pg-chat-repository";
import { PgModelRegistryRepository } from "@/persistence/postgres/pg-model-registry-repository";
import { openDatabase, type DatabaseConnection } from "@/persistence/postgres/database/connection";
import type { LoggerAdapter } from "@clinia/observability/server";
import type { Driver } from "./driver";

export class DefaultDriver implements Driver {
  private readonly auth: Auth | undefined;
  private readonly workspaceDirectory: WorkspaceDirectory | undefined;
  private readonly requestScopeResolver: RequestScopeResolver;
  private readonly contextEngineConnector: ContextEngineConnector;
  private readonly repositories: Repositories;
  private readonly healthCheck: HealthCheck;
  private readonly database: DatabaseConnection;
  private closePromise?: Promise<void>;
  private startPromise?: Promise<void>;
  private modelRegistry?: StudioModelRegistry;
  private chatModels?: ChatModels;
  /** By tenant id, with the registry revision they were built at. */
  private readonly modelsByTenant = new Map<
    string,
    { revision: string; models: Promise<StudioModels> }
  >();

  constructor(
    private readonly config: Config,
    private readonly logger: LoggerAdapter = createStudioLogger({
      [TelemetryAttributes.COMPONENT]: "driver",
    }),
    private readonly metrics: StudioMetrics = noopMetrics,
  ) {
    if (config.auth.enabled) {
      const auth = createAuth(config.auth, this.logger);
      this.auth = auth;
      this.workspaceDirectory = new UserInfoWorkspaceDirectory(auth, config.auth.oauth);
      this.requestScopeResolver = new SessionRequestScopeResolver(auth);
      this.contextEngineConnector = new SessionContextEngineConnector(auth, config.auth.engine);
    } else {
      const { apiUrl, credentials } = config.auth.engine;
      this.auth = undefined;
      this.workspaceDirectory = undefined;
      this.requestScopeResolver = new LocalRequestScopeResolver();
      this.contextEngineConnector = new StaticContextEngineConnector(apiUrl, credentials);
    }
    this.database = openDatabase(config.database);
    this.repositories = {
      chats: new PgChatRepository(this.database.db),
      models: new PgModelRegistryRepository(this.database.db),
    };
    this.healthCheck = new DefaultHealthCheck(this.database.db);
  }

  getConfig(): Config {
    return this.config;
  }

  getAuth(): Auth | undefined {
    return this.auth;
  }

  getWorkspaceDirectory(): WorkspaceDirectory | undefined {
    return this.workspaceDirectory;
  }

  getRequestScopeResolver(): RequestScopeResolver {
    return this.requestScopeResolver;
  }

  getRepositories(): Repositories {
    return this.repositories;
  }

  getContextEngine(): Promise<ContextEngine> {
    return this.contextEngineConnector.connect();
  }

  getHealthCheck(): HealthCheck {
    return this.healthCheck;
  }

  getMetrics(): StudioMetrics {
    return this.metrics;
  }

  getLogger(): LoggerAdapter {
    return this.logger;
  }

  getModelRegistry(): StudioModelRegistry {
    if (!this.modelRegistry) {
      throw new CliniaError("FAILED_PRECONDITION", "driver not started");
    }
    return this.modelRegistry;
  }

  getChatModels(): ChatModels {
    if (!this.chatModels) {
      throw new CliniaError("FAILED_PRECONDITION", "driver not started");
    }
    return this.chatModels;
  }

  async getModels(): Promise<Result<StudioModels, ResultError<"FAILED_PRECONDITION">>> {
    const registry = this.getModelRegistry();
    const tenant = getCurrentTenant();
    const revision = await registry.revision();
    const cached = this.modelsByTenant.get(tenant.id);
    if (cached?.revision === revision) return { success: true, data: await cached.models };

    const { roles } = await registry.load();
    const unbound = STUDIO_ROLES.filter((role) => !Object.hasOwn(roles, role));
    if (unbound.length > 0) {
      return {
        success: false,
        error: {
          code: "FAILED_PRECONDITION",
          message: `no model is configured for ${unbound.join(", ")}`,
        },
      };
    }
    // The factory refreshes outside any request, so its registry carries the tenant.
    const tenantRegistry: ModelRegistry = {
      load: async () => runWithTenant(tenant, () => registry.load()),
      revision: async () => runWithTenant(tenant, () => registry.revision()),
    };
    const models = createStudioModels(tenantRegistry, {
      onRefreshError: (error) =>
        this.logger.error("model registry changed but its models do not build", {
          "tenant.id": tenant.id,
          "exception.message": errorMessage(error),
        }),
    }).catch((cause: unknown) => {
      if (this.modelsByTenant.get(tenant.id)?.models === models) {
        this.modelsByTenant.delete(tenant.id);
      }
      throw new CliniaError("INTERNAL", "studio models failed to build", { cause });
    });
    this.modelsByTenant.set(tenant.id, { revision, models });
    return { success: true, data: await models };
  }

  start(): Promise<void> {
    return (this.startPromise ??= this.startModelRegistry());
  }

  private async startModelRegistry(): Promise<void> {
    const keys = loadSecretKeyRing(this.config.secrets);
    const box = new SecretBox(keys.current, keys.previous);
    const registry = new EncryptedStudioModelRegistry(this.repositories.models, box, this.logger);
    this.modelRegistry = registry;
    this.chatModels = new RegistryChatModels(registry, this.logger);
    if (!box.rotating) return;
    // Boot logs and carries on when the database is down; `pnpm cli secrets rotate` retries.
    try {
      const resealed = await registry.resealStale();
      this.logger.info("model connections sealed again with the current secret key", {
        "secret.resealed.count": resealed,
      });
    } catch (error) {
      this.logger.error("model connections could not be sealed again", {
        "exception.message": errorMessage(error),
      });
    }
  }

  close(): Promise<void> {
    return (this.closePromise ??= this.database.close());
  }
}

// Cached on globalThis so Next's dev hot reload reuses one driver and its connection.
const globalForDriver = globalThis as unknown as { studioDriver?: Driver };

/** Creates the process-wide driver recording through `metrics`, or returns the existing one. */
export function initDriver(metrics: StudioMetrics): Driver {
  globalForDriver.studioDriver ??= new DefaultDriver(
    configFromEnv(env),
    createStudioLogger({ [TelemetryAttributes.COMPONENT]: "driver" }),
    metrics,
  );
  return globalForDriver.studioDriver;
}

/** The process-wide driver; created with no-op recorders when {@link initDriver} has not run. */
export function getDriver(): Driver {
  return initDriver(noopMetrics);
}
