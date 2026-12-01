import { beforeEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../../features/connections/model/protocol";
import { newSession, type Block } from "../../../features/sessions/model/session";
import type { StartedChat } from "./startedChat";

const host = vi.hoisted(() => ({
  state: vi.fn(),
  status: vi.fn(),
  newest: vi.fn(),
  older: vi.fn(),
}));
vi.mock("./startedChat", () => ({
  readStartedChatState: host.state,
  startedChatClient: () => ({ commandStatus: host.status }),
  withProjectFolder: (_chat: unknown, value: unknown) => value,
}));
vi.mock("../../../features/connections/model/connections", () => ({
  loadRemoteSession: host.newest,
  loadRemoteHistoryPage: host.older,
}));
import { createChatWait } from "./chatWait";

const chat: StartedChat = {
  machineId: "machine",
  environmentId: "here",
  sessionId: "chat",
  projectId: "shop",
  outboxKey: "/shop",
  connected: false,
};
const PAGE = 100;
let now: HostSession;

const page = (end: number): HostSession => {
  const start = Math.max(0, end - PAGE);
  return {
    ...now,
    history: {
      before: start || undefined,
      revision: now.revision,
      totalBlocks: now.session.blocks.length,
    },
    session: { ...now.session, blocks: now.session.blocks.slice(start, end) },
  };
};
const change = (patch: Partial<HostSession>, ...blocks: Block[]) => {
  now = {
    ...now,
    ...patch,
    revision: now.revision + 1,
    session: { ...now.session, blocks: [...now.session.blocks, ...blocks] },
  };
};
const steps = (count: number, name: string): Block[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${name}-${index}`,
    role: "assistant",
    text: `Step ${index}`,
  }));
const ids = (blocks: Block[]) => blocks.map((block) => block.id);

beforeEach(() => {
  now = {
    session: {
      ...newSession("codex", "/shop"),
      id: "chat",
      blocks: [
        { id: "first", role: "user", text: "Earlier" },
        ...steps(999, "old"),
        { id: "turn", role: "user", text: "Check the shop" },
        ...steps(250, "work"),
      ],
    },
    projectId: "shop",
    revision: 1,
    runId: "run-1",
    status: "running",
    updatedAt: 1,
  };
  host.state
    .mockReset()
    .mockImplementation(async (_chat: StartedChat, revision?: number) =>
      revision === now.revision ? undefined : { ...now, session: { ...now.session, blocks: [] } },
    );
  host.status.mockReset().mockResolvedValue({ commandId: "turn", sessionId: "chat", revision: 1 });
  host.newest.mockReset().mockImplementation(async () => page(now.session.blocks.length));
  host.older
    .mockReset()
    .mockImplementation(async (_machine: string, _id: string, current: HostSession) => {
      const next = page(current.history!.before!);
      const blocks = [...next.session.blocks, ...current.session.blocks];
      return { ...next, session: { ...next.session, blocks } };
    });
});

it("finds the requested turn and reads no messages again while nothing changes", async () => {
  const read = createChatWait(chat, "turn");
  const first = await read(false);
  expect(first.busy).toBe(true);
  expect(ids(first.blocks)).toContain("turn");
  // Three pages reach the turn. The rest of the long chat is not read.
  expect(host.newest).toHaveBeenCalledTimes(1);
  expect(host.older).toHaveBeenCalledTimes(2);
  for (let poll = 0; poll < 15; poll += 1) await read(false);
  await read(true);
  expect(host.newest).toHaveBeenCalledTimes(1);
  expect(host.older).toHaveBeenCalledTimes(2);
});

it("reads a running chat's new text only at the end of the wait or of the run", async () => {
  const read = createChatWait(chat);
  await read(false);
  change({}, { id: "partial", role: "assistant", text: "Almost" });
  await read(false);
  expect(host.newest).toHaveBeenCalledTimes(1);
  expect(ids((await read(true)).blocks)).toContain("partial");
  expect(host.newest).toHaveBeenCalledTimes(2);

  change({ status: "idle", runId: undefined }, { id: "done", role: "assistant", text: "Done" });
  const ended = await read(false);
  expect(ended.busy).toBe(false);
  expect(ids(ended.blocks)).toContain("done");
});

it("sees a turn that ran completely between two reads of an idle chat", async () => {
  now = { ...now, status: "idle", runId: undefined };
  const read = createChatWait(chat);
  await read(false);
  change(
    {},
    { id: "next", role: "user", text: "Again" },
    { id: "answer", role: "assistant", text: "Done" },
  );
  expect(ids((await read(false)).blocks)).toEqual(expect.arrayContaining(["next", "answer"]));
});

it("searches older pages only for a turn that the Host took, and only once", async () => {
  now = {
    ...now,
    session: {
      ...now.session,
      blocks: [...now.session.blocks, { id: "newest", role: "user", text: "Newest" }],
    },
  };
  host.status.mockResolvedValue(null);
  await createChatWait(chat, "missing")(false);
  expect(host.older).not.toHaveBeenCalled();

  // It left the conversation, for example after a rewind.
  host.status.mockResolvedValue({ commandId: "missing", sessionId: "chat", revision: 1 });
  const read = createChatWait(chat, "missing");
  await read(false);
  const searched = host.older.mock.calls.length;
  expect(searched).toBeGreaterThan(0);
  change({ runId: "run-2" }, { id: "other", role: "user", text: "Other" });
  await read(false);
  expect(host.older).toHaveBeenCalledTimes(searched);
});

it("does not end a wait on old messages when the chat changes between two pages", async () => {
  now = { ...now, status: "idle" };
  const read = createChatWait(chat, "turn");
  host.older.mockRejectedValueOnce(new Error("Transcript changed; reload history"));
  expect((await read(false)).busy).toBe(true);
  const next = await read(false);
  expect(next.busy).toBe(false);
  expect(ids(next.blocks)).toContain("turn");

  host.newest.mockRejectedValueOnce(new Error("offline"));
  change({});
  await expect(read(false)).rejects.toThrow("offline");
});
