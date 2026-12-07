import { aroundEach, describe, expect, it } from "vitest";
import { runWithTenant } from "@/core/scope";
import { UNTESTED, type StoredModelConnection } from "@/persistence/model-registry-repository";
import { withPglite } from "./database/testing";
import { PgModelRegistryRepository } from "./pg-model-registry-repository";

const connection = (connectionId: string, label = connectionId): StoredModelConnection => ({
  connectionId,
  kind: "openai",
  label,
  sealedSettings: Buffer.from([1, 2, 3]),
  lastTest: UNTESTED,
});

describe("PgModelRegistryRepository", () => {
  aroundEach(async (runTest) => {
    await runWithTenant({ id: "t1" }, runTest);
  });

  const db = withPglite();
  const repository = new PgModelRegistryRepository(db);

  it("starts empty, at revision 0", async () => {
    expect(await repository.revision()).toBe("0");
    expect(await repository.listConnections()).toEqual([]);
    expect(await repository.listRoles()).toEqual([]);
  });

  it("upserts connections and roles, bumping the revision on each write", async () => {
    await repository.saveConnection(connection("a"));
    await repository.saveConnection(connection("a", "renamed"));
    const saved = await repository.saveRole({
      role: "chat",
      connection: "a",
      model: "gpt-5",
      settings: { temperature: 0 },
    });

    expect(saved).toEqual({ success: true, data: undefined });
    expect(await repository.revision()).toBe("3");
    expect(await repository.listConnections()).toEqual([connection("a", "renamed")]);
    expect(await repository.listRoles()).toEqual([
      { role: "chat", connection: "a", model: "gpt-5", settings: { temperature: 0 } },
    ]);
  });

  it("fails a role on an unknown connection, and keeps the revision", async () => {
    const saved = await repository.saveRole({
      role: "chat",
      connection: "missing",
      model: "gpt-5",
      settings: {},
    });

    expect(saved).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
    expect(await repository.revision()).toBe("0");
  });

  it("deletes an unused connection, bumping the revision", async () => {
    await repository.saveConnection(connection("a"));

    expect(await repository.deleteConnection("a")).toEqual({ success: true, data: undefined });
    expect(await repository.listConnections()).toEqual([]);
    expect(await repository.revision()).toBe("2");
  });

  it("refuses to delete a connection a role uses, naming the role, and keeps the revision", async () => {
    await repository.saveConnection(connection("a"));
    await repository.saveRole({ role: "chat", connection: "a", model: "gpt-5", settings: {} });

    expect(await repository.deleteConnection("a")).toMatchObject({
      success: false,
      error: { code: "FAILED_PRECONDITION", roles: ["chat"] },
    });
    expect(await repository.revision()).toBe("2");
  });

  it("fails to delete an unknown connection with NOT_FOUND", async () => {
    expect(await repository.deleteConnection("missing")).toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
  });

  it("records a test without bumping the revision, and a save resets it", async () => {
    const testedAt = new Date("2026-11-01T00:00:00.000Z");
    await repository.saveConnection(connection("a"));

    const recorded = await repository.recordTest("a", Buffer.from([1, 2, 3]), {
      status: "failed",
      reason: "auth",
      testedAt,
    });

    expect(recorded).toEqual({ success: true, data: true });
    expect(await repository.revision()).toBe("1");
    expect((await repository.listConnections())[0]?.lastTest).toEqual({
      status: "failed",
      reason: "auth",
      testedAt,
    });
    await repository.saveConnection(connection("a"));
    expect((await repository.listConnections())[0]?.lastTest).toEqual(UNTESTED);
  });

  it("records nothing when the connection's settings changed since the test", async () => {
    await repository.saveConnection(connection("a"));

    const recorded = await repository.recordTest("a", Buffer.from([9]), {
      status: "ok",
      reason: null,
      testedAt: new Date(),
    });

    expect(recorded).toEqual({ success: true, data: false });
    expect((await repository.listConnections())[0]?.lastTest).toEqual(UNTESTED);
  });

  it("fails to record a test on an unknown connection with NOT_FOUND", async () => {
    expect(
      await repository.recordTest("missing", Buffer.from([1]), {
        status: "ok",
        reason: null,
        testedAt: new Date(),
      }),
    ).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
  });

  it("keeps each tenant's rows and revision apart, and lists every tenant's connections", async () => {
    await repository.saveConnection(connection("a"));
    await repository.saveRole({ role: "chat", connection: "a", model: "gpt-5", settings: {} });
    const inOther = <T>(fn: () => Promise<T>) => runWithTenant({ id: "t2" }, fn) as Promise<T>;

    expect(await inOther(() => repository.listConnections())).toEqual([]);
    expect(await inOther(() => repository.listRoles())).toEqual([]);
    expect(await inOther(() => repository.revision())).toBe("0");
    expect(await inOther(() => repository.deleteConnection("a"))).toMatchObject({
      success: false,
      error: { code: "NOT_FOUND" },
    });
    await inOther(() => repository.saveConnection(connection("a", "other")));

    expect((await repository.listConnections())[0]?.label).toBe("a");
    expect(await repository.listAllConnections()).toEqual([
      { ...connection("a"), tenantId: "t1" },
      { ...connection("a", "other"), tenantId: "t2" },
    ]);
  });

  it("deletes a role's binding, bumping the revision, and ignores an unbound role", async () => {
    await repository.saveConnection(connection("a"));
    await repository.saveRole({ role: "chat", connection: "a", model: "gpt-5", settings: {} });

    await repository.deleteRole("chat");
    await repository.deleteRole("chat");

    expect(await repository.listRoles()).toEqual([]);
    expect(await repository.revision()).toBe("3");
  });
});
