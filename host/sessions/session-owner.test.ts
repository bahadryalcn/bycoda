import { afterEach, beforeEach, expect, it } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  BACKGROUND_OWNER_KEY,
  CREW_MEMBER_KEY,
  CREW_TOOLS_KEY,
  DELEGATION_CHAT_ONLY_KEY,
  DELEGATION_PARENT_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import { HostStore } from "../store";
import { ownedByOtherWork, ownsSessionId } from "./session-owner";

let store: HostStore;
beforeEach(() => {
  store = new HostStore(":memory:");
});
afterEach(() => store.close());

const chat = (patch: object = {}, session: object = {}) =>
  ({ ...patch, session: { id: "chat", modelSettings: {}, ...session } }) as unknown as HostSession;

it("leaves an ordinary chat to the owner, also before any work has started", async () => {
  expect(await ownedByOtherWork(store, chat())).toBe(false);
});

it("finds owners saved on the chat", async () => {
  for (const value of [
    chat({ managedBy: { assistant: true } }),
    chat({}, { managedBy: { assistant: true } }),
    chat({}, { orchestrationLeadId: "lead" }),
    chat({}, { inboxAsk: {} }),
    ...[
      BACKGROUND_OWNER_KEY,
      DELEGATION_PARENT_KEY,
      DELEGATION_CHAT_ONLY_KEY,
      CREW_MEMBER_KEY,
      CREW_TOOLS_KEY,
    ].map((key) => chat({}, { modelSettings: { [key]: "on" } })),
  ])
    expect(await ownedByOtherWork(store, value)).toBe(true);
});

it("finds task, reviewer, planner and final review chats", async () => {
  await store.db.exec(
    "CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  await store.db.exec(
    "CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
  );
  const rows = [
    ["tasks", "worker", { sessionId: "worker" }],
    ["tasks", "reviewer", { reviewer: { sessionId: "reviewer" } }],
    ["goals", "planner", { plannerSessionId: "planner" }],
    ["goals", "final", { finalAcceptance: { sessionId: "final" } }],
  ] as const;
  for (const [table, id, value] of rows)
    await store.db
      .prepare(`INSERT INTO ${table}(id,value) VALUES(?,?)`)
      .run(id, JSON.stringify(value));
  for (const [, id] of rows) {
    expect(await ownedByOtherWork(store, chat({}, { id }))).toBe(true);
    // Work can save the id before its conversation exists.
    expect(await ownsSessionId(store, id)).toBe(true);
  }
  expect(await ownsSessionId(store, "chat")).toBe(false);
  expect(await ownedByOtherWork(store, chat())).toBe(false);
});

it("does not read a failed check as an ordinary chat", async () => {
  const db = {
    prepare: () => ({ get: async () => Promise.reject(new Error("disk I/O error")) }),
  };
  await expect(ownedByOtherWork({ db } as unknown as HostStore, chat())).rejects.toThrow("disk");
});
