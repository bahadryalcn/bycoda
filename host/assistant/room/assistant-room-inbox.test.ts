import { expect, it, vi } from "vitest";
import { AssistantRoomInbox } from "./assistant-room-inbox";

const source = {
  environmentId: "host",
  threadId: "room",
  projectId: "project",
  projectCwd: "/actual/project",
  deviceHash: "a".repeat(64),
};
it("revalidates the Native account before redisclosing cached Inbox data", async () => {
  const rows = new Map<string, any>();
  let current = true;
  const execute = vi.fn(async (input) => {
    if (input.operation.action === "source-check") {
      if (!current) throw new Error("Account changed");
      return { current: true };
    }
    return { accountProof: "native-opaque", items: [{ id: "record" }] };
  });
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    execute,
  });
  const input = { provider: "jira", requestId: "list" };
  expect(
    await inbox.call("inbox.providers.list", input, source, "list", async () => true),
  ).toMatchObject({ state: "completed" });
  current = false;
  await expect(
    inbox.call("inbox.result", { requestId: "list" }, source, "read", async () => true),
  ).rejects.toThrow("Account changed");
  await expect(
    inbox.call(
      "inbox.result",
      { requestId: "list" },
      { ...source, projectCwd: "/retargeted" },
      "read",
      async () => true,
    ),
  ).rejects.toThrow("source identity changed");
});

it("answers a finished request again after its project was merged", async () => {
  const rows = new Map<string, any>();
  const execute = vi.fn(async (input: Record<string, unknown>) =>
    (input.operation as { action: string }).action === "source-check"
      ? { current: true }
      : { accepted: true },
  );
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    mergedProjects: (id) =>
      id === "survivor" ? [{ id: source.projectId, cwd: source.projectCwd }] : [],
    execute,
  });
  const item = { provider: "github", kind: "issue", number: 1, repo: "owner/repo" };
  const comment = (from: typeof source, body = "Reviewed body") =>
    inbox.call(
      "inbox.comment",
      {
        requestId: "comment",
        accountProof: "native-proof",
        item: { ...item, projectPath: from.projectCwd },
        body,
      },
      from,
      "comment",
      async () => true,
    );
  const comments = () =>
    execute.mock.calls.filter(
      ([input]) => (input.operation as { action: string }).action === "comment",
    );
  expect(await comment(source)).toMatchObject({ state: "completed" });
  const survivor = { ...source, projectId: "survivor", projectCwd: "/actual/project/" };
  expect(await comment(survivor)).toMatchObject({ state: "completed" });
  expect(
    await inbox.call("inbox.result", { requestId: "comment" }, survivor, "read", async () => true),
  ).toMatchObject({ state: "completed" });
  await expect(comment(survivor, "Changed")).rejects.toThrow("changed input");
  expect(comments()).toHaveLength(1);
});

it("retains uncertain Native writes without replay and rejects changed original input", async () => {
  const rows = new Map<string, any>();
  const execute = vi.fn(async () => {
    throw new Error("Native effect reply lost");
  });
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    execute,
  });
  const input = {
    requestId: "comment",
    accountProof: "native-proof",
    item: {
      provider: "github",
      kind: "issue",
      number: 1,
      repo: "owner/repo",
      projectPath: source.projectCwd,
    },
    body: "Reviewed body",
  };
  expect(
    await inbox.call("inbox.comment", input, source, "comment", async () => true),
  ).toMatchObject({ state: "uncertain" });
  expect(
    await inbox.call("inbox.comment", input, source, "comment", async () => true),
  ).toMatchObject({ state: "uncertain" });
  await expect(
    inbox.call("inbox.comment", { ...input, body: "Changed" }, source, "comment", async () => true),
  ).rejects.toThrow("changed input");
  expect(execute).toHaveBeenCalledOnce();
});

it("reports a failed provider read with its reason instead of an unknown outcome", async () => {
  const rows = new Map<string, any>();
  const execute = vi.fn(async () => {
    throw new Error("gh: not logged in");
  });
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    execute,
  });
  const input = { provider: "github", requestId: "list" };
  expect(await inbox.call("inbox.providers.list", input, source, "list", async () => true)).toEqual(
    { requestId: "list", state: "failed", error: "gh: not logged in" },
  );
  expect(
    await inbox.call("inbox.result", { requestId: "list" }, source, "read", async () => true),
  ).toEqual({ requestId: "list", state: "failed", error: "gh: not logged in" });
});

it("supplies the captured CWD for canonical list items and rejects foreign item paths", async () => {
  const rows = new Map<string, any>();
  const execute = vi.fn(async (_input: Record<string, unknown>) => ({ accepted: true }));
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    execute,
  });
  const input = {
    requestId: "canonical-comment",
    accountProof: "native-proof",
    item: { provider: "github", kind: "issue", number: 1, repo: "owner/repo" },
    body: "Owner reviewed",
  };
  await inbox.call("inbox.comment", input, source, input.requestId, async () => true);
  expect(execute.mock.calls[0][0]).toMatchObject({
    operation: { action: "comment", item: { projectPath: source.projectCwd } },
  });
  await expect(
    inbox.call(
      "inbox.comment",
      { ...input, requestId: "foreign", item: { ...input.item, projectPath: "/foreign" } },
      source,
      "foreign",
      async () => true,
    ),
  ).rejects.toThrow("another project");
  expect(execute).toHaveBeenCalledOnce();
});

it("sends connection and Jira board requests to Native without a discovery proof", async () => {
  const rows = new Map<string, any>();
  const execute = vi.fn(async (input) => ({ echoed: input.operation.action }));
  const inbox = new AssistantRoomInbox({
    read: async (key) => rows.get(key),
    write: async (key, value) => {
      rows.set(key, value);
    },
    execute,
  });
  const call = (action: string, input: Record<string, unknown>) =>
    inbox.call(action, input, source, String(input.requestId), async () => true);
  await call("inbox.providers.connections", { requestId: "connections" });
  await call("inbox.jira.board", { requestId: "board", boardId: 7, scope: "board" });
  expect(execute.mock.calls.map(([input]) => input)).toEqual([
    { requestId: "connections", provider: "all", operation: { action: "providers" } },
    {
      requestId: "board",
      provider: "jira",
      operation: { action: "jira-board-read", cwd: source.projectCwd, boardId: 7, scope: "board" },
    },
  ]);
  // A board readback is pinned by its native snapshot, so no account source-check runs.
  expect(
    await inbox.call("inbox.result", { requestId: "board" }, source, "read", async () => true),
  ).toEqual({ requestId: "board", state: "completed", result: { echoed: "jira-board-read" } });
  expect(execute).toHaveBeenCalledTimes(2);
  await expect(
    call("inbox.jira.boards", { requestId: "proof", accountProof: "native-opaque" }),
  ).rejects.toThrow("no accountProof");
});
