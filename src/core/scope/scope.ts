import "server-only";

import { AsyncLocalStorage } from "node:async_hooks";
import { CliniaError } from "@clinia/errorx";

/** The workspace a request acts in. */
export type Tenant = { id: string };

export type User = {
  /** The user's token `sub`. */
  id: string;
};

type Scope = { tenant?: Tenant; user?: User };

// On globalThis: each server bundle gets its own copy of this module, and the driver
// instrumentation.ts creates must see the scope a request sets.
const SCOPE_STORAGE = Symbol.for("context-engine-studio.scope");
const globalForScope = globalThis as { [SCOPE_STORAGE]?: AsyncLocalStorage<Scope> };
const storage = (globalForScope[SCOPE_STORAGE] ??= new AsyncLocalStorage<Scope>());

/** Runs `fn` with `tenant` as the current tenant for its whole async call tree, keeping the user. */
export function runWithTenant<T>(tenant: Tenant, fn: () => Promise<T> | T): Promise<T> | T {
  return storage.run({ ...storage.getStore(), tenant }, fn);
}

/** Runs `fn` with `user` as the current user for its whole async call tree, keeping the tenant. */
export function runWithUser<T>(user: User, fn: () => Promise<T> | T): Promise<T> | T {
  return storage.run({ ...storage.getStore(), user }, fn);
}

export function tryGetCurrentTenant(): Tenant | undefined {
  return storage.getStore()?.tenant;
}

/** @throws CliniaError `INTERNAL` outside {@link runWithTenant}. */
export function getCurrentTenant(): Tenant {
  const tenant = tryGetCurrentTenant();
  if (!tenant) {
    throw new CliniaError("INTERNAL", "missing tenant scope: call runWithTenant() to establish it");
  }
  return tenant;
}

/** @throws CliniaError `INTERNAL` outside {@link runWithTenant}. */
export function getCurrentTenantId(): string {
  return getCurrentTenant().id;
}

export function tryGetCurrentUser(): User | undefined {
  return storage.getStore()?.user;
}

/** @throws CliniaError `INTERNAL` outside {@link runWithUser}. */
export function getCurrentUser(): User {
  const user = tryGetCurrentUser();
  if (!user) {
    throw new CliniaError("INTERNAL", "missing user scope: call runWithUser() to establish it");
  }
  return user;
}
