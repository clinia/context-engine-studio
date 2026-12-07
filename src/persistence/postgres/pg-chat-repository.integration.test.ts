import type { ChatUIMessage } from "@/lib/chat-types";
import { asc, eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { runWithTenant, runWithUser } from "@/core/scope";
import { PgChatRepository } from "./pg-chat-repository";
import { withPglite } from "./database/testing";
import { chatsTable, messagesTable } from "./schema";

type ChatScope = { tenantId: string; userId: string };

const scope: ChatScope = { tenantId: "t1", userId: "u1" };

/** Runs `fn` as the user of `owner`. */
const as = <T>(owner: ChatScope, fn: () => Promise<T>): Promise<T> =>
  runWithTenant({ id: owner.tenantId }, () => runWithUser({ id: owner.userId }, fn)) as Promise<T>;

const message = (id: string, role: "user" | "assistant", text: string): ChatUIMessage => ({
  id,
  role,
  parts: [{ type: "text", text }],
});

describe("PgChatRepository on PGlite", () => {
  const db = withPglite();
  const repository = new PgChatRepository(db);

  it("lists a patient's chats most recent first, with ISO timestamps", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-01-01T00:00:00Z") });
    await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "first")]));
    vi.setSystemTime(new Date("2026-01-01T00:00:01Z"));
    await as(scope, () => repository.saveChat("p1", "s2", [message("m2", "user", "second")]));
    vi.setSystemTime(new Date("2026-01-01T00:00:02Z"));
    await as(scope, () =>
      repository.saveChat("p1", "s1", [
        message("m1", "user", "first"),
        message("m3", "assistant", "hi"),
      ]),
    );
    vi.useRealTimers();

    const chats = await as(scope, () => repository.listChats("p1"));

    expect(chats.map((chat) => [chat.chatId, chat.updatedAt])).toEqual([
      ["s1", "2026-01-01T00:00:02.000Z"],
      ["s2", "2026-01-01T00:00:01.000Z"],
    ]);
  });

  it("hides another patient's chats and messages", async () => {
    await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "mine")]));

    expect(await as(scope, () => repository.listChats("p2"))).toEqual([]);
    expect(await as(scope, () => repository.getMessages("p2", "s1"))).toEqual([]);
  });

  it.each<[string, ChatScope]>([
    ["user", { tenantId: "t1", userId: "u2" }],
    ["tenant", { tenantId: "t2", userId: "u1" }],
  ])("hides a chat from another %s", async (_, other) => {
    await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "mine")]));

    expect(await as(other, () => repository.listChats("p1"))).toEqual([]);
    expect(await as(other, () => repository.getMessages("p1", "s1"))).toEqual([]);
  });

  it("keeps the same session id under another user as a separate chat", async () => {
    const other: ChatScope = { tenantId: "t1", userId: "u2" };
    await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "mine")]));
    await as(other, () => repository.saveChat("p1", "s1", [message("m2", "user", "theirs")]));

    expect(await as(scope, () => repository.getMessages("p1", "s1"))).toEqual([
      message("m1", "user", "mine"),
    ]);
    expect(await as(other, () => repository.getMessages("p1", "s1"))).toEqual([
      message("m2", "user", "theirs"),
    ]);
    expect((await as(scope, () => repository.listChats("p1")))[0].title).toBe("mine");
  });

  it("throws outside a tenant and user scope", async () => {
    await expect(repository.listChats("p1")).rejects.toThrow(/tenant scope/);
    await expect(
      runWithTenant({ id: "t1" }, () => repository.getMessages("p1", "s1")),
    ).rejects.toThrow(/user scope/);
    await expect(
      runWithUser({ id: "u1" }, () => repository.saveChat("p1", "s1", [])),
    ).rejects.toThrow(/tenant scope/);
  });

  it("returns no messages for an unknown session", async () => {
    expect(await as(scope, () => repository.getMessages("p1", "missing"))).toEqual([]);
  });

  it("replaces the transcript on every save, keeping ordinals contiguous", async () => {
    const long = [
      message("a", "user", "1"),
      message("b", "assistant", "2"),
      message("c", "user", "3"),
    ];
    await as(scope, () => repository.saveChat("p1", "s1", long));
    await as(scope, () => repository.saveChat("p1", "s1", [message("x", "user", "only")]));

    expect(await as(scope, () => repository.getMessages("p1", "s1"))).toEqual([
      message("x", "user", "only"),
    ]);
    const ordinals = await db
      .select({ ordinal: messagesTable.ordinal })
      .from(messagesTable)
      .where(eq(messagesTable.chatId, "s1"))
      .orderBy(asc(messagesTable.ordinal));
    expect(ordinals).toEqual([{ ordinal: 0 }]);

    await as(scope, () => repository.saveChat("p1", "s1", []));
    expect(await as(scope, () => repository.getMessages("p1", "s1"))).toEqual([]);
    expect(await as(scope, () => repository.listChats("p1"))).toHaveLength(1);
  });

  it("derives the title from the first user message once", async () => {
    await as(scope, () =>
      repository.saveChat("p1", "s1", [
        message("m1", "assistant", "hello"),
        message("m2", "user", "  Labs?  "),
      ]),
    );
    await as(scope, () =>
      repository.saveChat("p1", "s1", [message("m3", "user", "something else")]),
    );

    expect((await as(scope, () => repository.listChats("p1")))[0].title).toBe("Labs?");
  });

  it("truncates long titles and falls back to a default", async () => {
    await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "x".repeat(80))]));
    await as(scope, () => repository.saveChat("p1", "s2", []));

    const titles = Object.fromEntries(
      (await as(scope, () => repository.listChats("p1"))).map((c) => [c.chatId, c.title]),
    );
    expect(titles.s1).toBe(`${"x".repeat(59)}…`);
    expect(titles.s2).toBe("New chat");
  });

  it("round-trips message parts and metadata", async () => {
    const rich: ChatUIMessage = {
      id: "m1",
      role: "assistant",
      metadata: { steps: [{ inputTokens: 10, outputTokens: 3 }] },
      parts: [
        { type: "step-start" },
        { type: "text", text: 'Ünïcode ✓ and "quotes"', state: "done" },
      ],
    };
    await as(scope, () => repository.saveChat("p1", "s1", [rich]));

    expect(await as(scope, () => repository.getMessages("p1", "s1"))).toEqual([rich]);
  });

  it("deletes a chat's messages with the chat", async () => {
    await as(scope, () =>
      repository.saveChat("p1", "s1", [
        message("m1", "user", "a"),
        message("m2", "assistant", "b"),
      ]),
    );

    await db.delete(chatsTable).where(eq(chatsTable.chatId, "s1"));

    expect(await db.select().from(messagesTable)).toEqual([]);
  });

  describe("renameChat", () => {
    it("sets the title, which a later save keeps", async () => {
      await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "first")]));

      expect(await as(scope, () => repository.renameChat("p1", "s1", "Renamed"))).toBe(true);
      await as(scope, () =>
        repository.saveChat("p1", "s1", [
          message("m1", "user", "first"),
          message("m2", "assistant", "hi"),
        ]),
      );

      const [chat] = await as(scope, () => repository.listChats("p1"));
      expect(chat?.title).toBe("Renamed");
    });

    it("renames nothing of another user or patient, or an unknown chat", async () => {
      await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "first")]));

      expect(
        await as({ ...scope, userId: "u2" }, () => repository.renameChat("p1", "s1", "x")),
      ).toBe(false);
      expect(await as(scope, () => repository.renameChat("p2", "s1", "x"))).toBe(false);
      expect(await as(scope, () => repository.renameChat("p1", "unknown", "x"))).toBe(false);
      const [chat] = await as(scope, () => repository.listChats("p1"));
      expect(chat?.title).toBe("first");
    });
  });

  describe("deleteChat", () => {
    it("deletes the chat and its messages, leaving the user's other chats", async () => {
      await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "first")]));
      await as(scope, () => repository.saveChat("p1", "s2", [message("m2", "user", "second")]));

      expect(await as(scope, () => repository.deleteChat("p1", "s1"))).toBe(true);

      const chats = await as(scope, () => repository.listChats("p1"));
      expect(chats.map((chat) => chat.chatId)).toEqual(["s2"]);
      expect(await as(scope, () => repository.getMessages("p1", "s1"))).toEqual([]);
      const orphans = await db.select().from(messagesTable).where(eq(messagesTable.chatId, "s1"));
      expect(orphans).toEqual([]);
    });

    it("deletes nothing of another user or patient, or an unknown chat", async () => {
      await as(scope, () => repository.saveChat("p1", "s1", [message("m1", "user", "first")]));

      expect(await as({ ...scope, userId: "u2" }, () => repository.deleteChat("p1", "s1"))).toBe(
        false,
      );
      expect(await as(scope, () => repository.deleteChat("p2", "s1"))).toBe(false);
      expect(await as(scope, () => repository.deleteChat("p1", "unknown"))).toBe(false);
      expect(await as(scope, () => repository.listChats("p1"))).toHaveLength(1);
    });
  });

  describe("model choice", () => {
    const choice = { connectionId: "a", model: "claude-opus-4-8" };

    it("stores the model a save names, and keeps it when a later save names none", async () => {
      await as(scope, () => repository.saveChat("p1", "c1", [message("m1", "user", "hi")], choice));
      await as(scope, () => repository.saveChat("p1", "c1", [message("m1", "user", "hi")]));

      expect(await as(scope, () => repository.getModelChoice("p1", "c1"))).toEqual(choice);
    });

    it("has no choice for an unknown chat, another user's chat, or one never given a model", async () => {
      await as(scope, () => repository.saveChat("p1", "c1", [message("m1", "user", "hi")], choice));
      await as(scope, () => repository.saveChat("p1", "c2", [message("m1", "user", "hi")]));

      expect(await as(scope, () => repository.getModelChoice("p1", "missing"))).toBeNull();
      expect(await as(scope, () => repository.getModelChoice("p1", "c2"))).toBeNull();
      expect(
        await as({ tenantId: "t1", userId: "u2" }, () => repository.getModelChoice("p1", "c1")),
      ).toBeNull();
    });

    it("keeps a choice whose connection no longer exists", async () => {
      const gone = { connectionId: "gone", model: "claude-opus-4-8" };
      await as(scope, () => repository.saveChat("p1", "c1", [message("m1", "user", "hi")], gone));

      expect(await as(scope, () => repository.getModelChoice("p1", "c1"))).toEqual(gone);
    });
  });
});
