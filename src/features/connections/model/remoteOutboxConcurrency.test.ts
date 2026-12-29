// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { HostCommand } from "./protocol";
import {
  admitDurableRemoteCommand,
  durableRemoteOutboxIssues,
  hasUnfinishedCreate,
  noSavedRequestHoldsChat,
  readDurableRemoteCommand,
  settleDurableRemoteCommand,
} from "./remoteOutbox";

// In-memory stand-in for the durable outbox: one global revision, page cursors and a
// compare-and-set that fails when the expected bytes or the revision moved.
const store = vi.hoisted(() => ({
  entries: new Map<string, string>(),
  revision: 0,
  /** Runs once, before the next compare-and-set, as if another window wrote in between. */
  beforeChange: undefined as undefined | (() => void | Promise<void>),
  /** Runs once, before the page after the first one, as if a write landed mid-scan. */
  beforePage: undefined as undefined | (() => void),
}));

vi.mock("./remoteOutboxDatabase", async (original) => {
  const actual = await original<typeof import("./remoteOutboxDatabase")>();
  return {
    ...actual,
    readOutboxDatabasePage: async (
      kind: "entries" | "settlements",
      prefix: string,
      after?: string,
    ) => {
      if (kind !== "entries") return { values: [], revision: store.revision };
      if (after !== undefined) {
        const hook = store.beforePage;
        store.beforePage = undefined;
        hook?.();
      }
      const keys = [...store.entries.keys()]
        .filter((key) => key.startsWith(prefix) && (after === undefined || key > after))
        .sort();
      const [first] = keys;
      return {
        values: first === undefined ? [] : [{ key: first, raw: store.entries.get(first)! }],
        revision: store.revision,
        ...(keys.length > 1 && first !== undefined ? { next: first } : {}),
      };
    },
    readOutboxDatabaseRecord: async (key: string) => ({
      entry: store.entries.get(key),
      settlement: undefined,
      resolved: false,
      revision: store.revision,
    }),
    readOutboxLegacyPage: async () => ({ values: [], revision: store.revision }),
    readOutboxLegacyValue: async () => null,
    changeOutboxDatabase: async (
      key: string,
      expected: string | null,
      next: string | null,
      _settledLegacyRaw?: string,
      expectedRevision?: number,
    ) => {
      const hook = store.beforeChange;
      store.beforeChange = undefined;
      if (hook) await hook();
      const current = store.entries.get(key) ?? null;
      if (
        current !== expected ||
        (expectedRevision !== undefined && expectedRevision !== store.revision)
      )
        throw new actual.OutboxConflictError("The pending request changed.");
      if (next === null) store.entries.delete(key);
      else store.entries.set(key, next);
      store.revision++;
    },
    settleOutboxDatabase: async (key: string) => {
      store.entries.delete(key);
      store.revision++;
    },
  };
});

const prefix = 'bycoda.remote-command.v1:["project","env"]:';
const keyOf = (commandId: string) => `${prefix}${commandId}`;
const send = (commandId: string, sessionId = "session-a"): HostCommand => ({
  type: "send",
  commandId,
  sessionId,
  text: `hello ${commandId}`,
});
const savedAt = Date.now() - 60_000;
const raw = (command: HostCommand, at = savedAt) => JSON.stringify({ v: 1, savedAt: at, command });

let wait: Mock<(ms: number) => Promise<void>>;
/** Deterministic jitter: the shortest delay in each window. */
const retry = () => ({ wait, random: () => 0 });

beforeEach(() => {
  store.entries.clear();
  store.revision = 0;
  store.beforeChange = undefined;
  store.beforePage = undefined;
  wait = vi.fn(async () => {});
});

describe("the mark of an unfinished create", () => {
  const create: Extract<HostCommand, { type: "create" }> = {
    type: "create",
    commandId: "create",
    projectId: "shop",
    harness: "codex",
    model: "codex:test",
    runtimeMode: "supervised",
  };
  const admit = () =>
    admitDurableRemoteCommand("project", "env", create, "draft", undefined, retry());
  const read = (project = "project") =>
    readDurableRemoteCommand(project, "env", null, "draft", retry());

  beforeEach(() => localStorage.clear());

  it("is there before the create is saved, and goes only when it is settled", async () => {
    let markedFirst = false;
    store.beforeChange = () => {
      markedFirst = hasUnfinishedCreate("draft");
    };
    await admit();
    expect(markedFirst).toBe(true);
    // It survives a restart, and neither this place nor another one may clear it.
    await read();
    await read("other");
    expect(hasUnfinishedCreate("draft")).toBe(true);
    expect(hasUnfinishedCreate("other-draft")).toBe(false);
    await settleDurableRemoteCommand("project", "env", create);
    expect(hasUnfinishedCreate("draft")).toBe(false);
  });

  it("is back after the save when a read cleared it just before", async () => {
    let clearedFirst = false;
    store.beforeChange = async () => {
      await read();
      clearedFirst = !hasUnfinishedCreate("draft");
    };
    await admit();
    expect(clearedFirst).toBe(true);
    expect(hasUnfinishedCreate("draft")).toBe(true);
  });

  it("goes with the next read when the create was never saved", async () => {
    store.beforeChange = () => {
      throw new Error("The database is full");
    };
    await expect(admit()).rejects.toThrow("The database is full");
    expect(hasUnfinishedCreate("draft")).toBe(true);
    await read("other");
    expect(hasUnfinishedCreate("draft")).toBe(true);
    await read();
    expect(hasUnfinishedCreate("draft")).toBe(false);
  });

  it("saves no create that could not be marked", async () => {
    const full = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    try {
      await expect(admit()).rejects.toThrow("Cannot save your request locally");
    } finally {
      full.mockRestore();
    }
    expect(store.entries.size).toBe(0);
  });
});

describe("what is known without reading storage", () => {
  const clear = (sessionId: string | null = "session-a", project = "project") =>
    noSavedRequestHoldsChat(project, "env", { sessionId, shellId: "draft" });
  const read = () => readDurableRemoteCommand("project", "env", "session-a", "draft", retry());
  beforeEach(() => {
    localStorage.clear();
  });

  it("clears only the chats that no saved request holds", async () => {
    store.entries.set(keyOf("held"), raw(send("held", "session-b")));
    await read();
    expect(clear()).toBe(true);
    expect(clear("session-b")).toBe(false);
    expect(clear("session-b", "other")).toBe(true);
  });

  it("clears nothing after a change until the next scan", async () => {
    await read();
    expect(clear()).toBe(true);
    await admitDurableRemoteCommand("project", "env", send("new"), undefined, undefined, retry());
    expect(clear()).toBe(false);
    await read();
    expect(clear()).toBe(false);
    await settleDurableRemoteCommand("project", "env", send("new"));
    expect(clear()).toBe(false);
    await read();
    expect(clear()).toBe(true);
  });

  it("does not clear a new chat with an unfinished create or an unreadable request", async () => {
    await read();
    expect(clear(null)).toBe(true);
    localStorage.setItem("bycoda.unfinishedCreate:draft", "mark");
    expect(clear(null)).toBe(false);
    store.entries.set(keyOf("bad"), "{unreadable");
    await expect(read()).rejects.toThrow("requires recovery");
    await readDurableRemoteCommand("other", "env", "session-a", "draft", retry());
    expect(clear()).toBe(false);
  });
});

it("retries a concurrent unrelated write and the send is still admitted", async () => {
  const command = send("first");
  store.beforeChange = () => {
    store.entries.set(keyOf("elsewhere"), raw(send("elsewhere", "session-b")));
    store.revision++;
  };

  await expect(
    admitDurableRemoteCommand("project", "env", command, undefined, undefined, retry()),
  ).resolves.toBeUndefined();

  expect(JSON.parse(store.entries.get(keyOf("first"))!).command).toEqual(command);
  expect(store.entries.has(keyOf("elsewhere"))).toBe(true);
  expect(wait).toHaveBeenCalledTimes(1);
});

it("re-reads a scan that another writer changed between pages", async () => {
  store.entries.set(keyOf("alpha"), raw(send("alpha", "session-a")));
  store.entries.set(keyOf("zeta"), raw(send("zeta", "session-b")));
  store.revision = 1;
  store.beforePage = () => {
    store.entries.set(keyOf("middle"), raw(send("middle", "session-c")));
    store.revision++;
  };

  const observed = await readDurableRemoteCommand(
    "project",
    "env",
    "session-a",
    undefined,
    retry(),
  );

  expect(observed.command?.commandId).toBe("alpha");
  expect(wait).toHaveBeenCalledTimes(1);
});

describe("an unreadable saved request", () => {
  const read = (sessionId: string | null, shellId = "draft") =>
    readDurableRemoteCommand("project", "env", sessionId, shellId, retry());
  const save = (value: string) => store.entries.set(keyOf("bad"), value);
  beforeEach(() => localStorage.clear());

  it("holds only the conversation it belongs to", async () => {
    save(JSON.stringify({ v: 2, command: send("bad", "session-a") }));
    await expect(read("session-a")).rejects.toThrow("requires recovery");
    await expect(read("session-b")).resolves.toMatchObject({ command: undefined });
    await expect(read(null)).resolves.toMatchObject({ command: undefined });
  });

  it("holds only the new chat whose create it is", async () => {
    save(JSON.stringify({ v: 1, shellId: "draft", command: { type: "create", commandId: "bad" } }));
    await expect(read(null, "draft")).rejects.toThrow("requires recovery");
    await expect(read(null, "other-draft")).resolves.toMatchObject({ command: undefined });
    await expect(read("session-a")).resolves.toMatchObject({ command: undefined });
  });

  it("with no known owner holds existing chats and a draft with an unfinished create only", async () => {
    save("{unreadable");
    await expect(read("session-a")).rejects.toThrow("requires recovery");
    await expect(read(null)).resolves.toMatchObject({ command: undefined });
    localStorage.setItem("bycoda.unfinishedCreate:draft", "mark");
    await expect(read(null)).rejects.toThrow("requires recovery");
    expect(hasUnfinishedCreate("draft")).toBe(true);
  });

  it("is reported with its message, date and owner, to its own chat only", async () => {
    save(JSON.stringify({ v: 2, savedAt, command: send("bad", "session-a") }));
    const issues = (chat?: { sessionId: string | null; shellId: string }) =>
      durableRemoteOutboxIssues("project", "env", chat);
    await expect(issues()).resolves.toMatchObject([{ text: "hello bad", savedAt }]);
    await expect(issues({ sessionId: "session-a", shellId: "x" })).resolves.toHaveLength(1);
    await expect(issues({ sessionId: null, shellId: "x" })).resolves.toEqual([]);
  });
});

it("does not duplicate a request that another window admitted identically", async () => {
  const command = send("twice");
  store.beforeChange = () => {
    store.entries.set(keyOf("twice"), raw(command, savedAt + 1));
    store.revision++;
  };

  await admitDurableRemoteCommand("project", "env", command, undefined, undefined, retry());

  expect(store.entries.size).toBe(1);
  expect(JSON.parse(store.entries.get(keyOf("twice"))!).savedAt).toBe(savedAt + 1);
  expect(wait).toHaveBeenCalledTimes(1);
});

it("still errors when the same request was changed by another writer", async () => {
  const other = { ...send("contested"), text: "a different prompt" };
  store.beforeChange = () => {
    store.entries.set(keyOf("contested"), raw(other));
    store.revision++;
  };

  await expect(
    admitDurableRemoteCommand("project", "env", send("contested"), undefined, undefined, retry()),
  ).rejects.toThrow("The pending request changed. Recover the original request");

  // One retry after the lost compare-and-set, then the re-read refuses without another wait.
  expect(wait).toHaveBeenCalledTimes(1);
  expect(JSON.parse(store.entries.get(keyOf("contested"))!).command).toEqual(other);
});

it("still errors when another request for the same session appears", async () => {
  store.beforeChange = () => {
    store.entries.set(keyOf("rival"), raw(send("rival", "session-a")));
    store.revision++;
  };

  await expect(
    admitDurableRemoteCommand(
      "project",
      "env",
      send("mine", "session-a"),
      undefined,
      undefined,
      retry(),
    ),
  ).rejects.toThrow("The pending request changed. Recover the original request");

  expect(store.entries.has(keyOf("mine"))).toBe(false);
});

it("gives up after five attempts with a bounded backoff", async () => {
  const noisy = () => {
    const commandId = `noise-${store.revision}`;
    store.entries.set(keyOf(commandId), raw(send(commandId, "session-b")));
    store.revision++;
    store.beforeChange = noisy;
  };
  store.beforeChange = noisy;

  await expect(
    admitDurableRemoteCommand("project", "env", send("starved"), undefined, undefined, retry()),
  ).rejects.toThrow("The pending request changed.");

  expect(wait.mock.calls.map(([ms]) => ms)).toEqual([10, 20, 40, 80]);
  expect(store.entries.has(keyOf("starved"))).toBe(false);
});
