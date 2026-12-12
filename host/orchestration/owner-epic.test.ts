import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  BACKGROUND_OWNER_KEY,
  DELEGATION_PARENT_KEY,
  DELEGATION_PROVIDER_HISTORY_KEY,
} from "../../src/shared/model/host-contracts/delegation";
import type { WorkDraft } from "../../src/shared/model/host-contracts/work-draft";
import { HostDomainRefusalError } from "../domains/context";
import { HostEngine } from "../engine";
import { HostEpics } from "../epics/epics";
import { EpicInputError } from "../epics/routing-input";
import { PROJECTLESS_SCOPE } from "../sessions/projectless-scope";
import { isTransientDrainError } from "../sessions/queue-drainer";
import { HostStore } from "../store";
import { HostTasks } from "../tasks/service";
import { WorkRequestUsedError } from "../tasks/work-request";
import { withChatCitations } from "../../src/features/sessions/model/chatCitation";
import { epicWords } from "../sessions/saved-words";
import { composeWork, workRecordId } from "../work/compose";
import { assertNoOpenOwnerEpic, ownerEpicDraft, runOwnerEpic } from "./owner-epic";

let store: HostStore;
beforeEach(() => {
  store = new HostStore(":memory:");
});
afterEach(() => store.close());

const chat = (patch: object = {}, session: object = {}) =>
  ({
    projectId: "shop",
    ...patch,
    session: {
      id: "chat",
      harness: "codex",
      model: "codex:default",
      modelSettings: { effort: "high" },
      runtimeMode: "supervised",
      providerAccountId: "work",
      blocks: [],
      ...session,
    },
  }) as unknown as HostSession;

const input = (patch: object = {}) => ({
  store,
  value: chat(),
  messageId: "row",
  blockId: "command",
  request: "Rebuild the checkout",
  attachments: [],
  cards: false,
  ...patch,
});

describe("ownerEpicDraft", () => {
  const draft = (messageId = "row", value = chat()) =>
    ownerEpicDraft(
      value.session,
      value.projectId,
      messageId,
      "\nRebuild the checkout\nand test it",
    );

  it("makes a plan the owner approves, with the chat's model, account, settings and access", () => {
    expect(draft()).toMatchObject({
      title: "Rebuild the checkout",
      shape: "plan",
      when: { kind: "now" },
      projectIds: ["shop"],
      plan: { approvePlan: true, finalReview: true },
      execution: {
        harness: "codex",
        model: "codex:default",
        modelSettings: { effort: "high" },
        runtimeMode: "supervised",
        providerAccountId: "work",
      },
      origin: { kind: "session", sessionId: "chat", messageId: "row" },
    });
    expect(draft().request).toContain("Rebuild the checkout\nand test it");
    expect(draft().autoMerge).toBeUndefined();
    expect(draft().execution.modelChoice).toBeUndefined();
  });

  it("drops settings that belong to the chat alone", () => {
    const modelSettings = {
      effort: "high",
      [BACKGROUND_OWNER_KEY]: "owner",
      [DELEGATION_PROVIDER_HISTORY_KEY]: "history",
    };
    expect(draft("row", chat({}, { modelSettings })).execution.modelSettings).toEqual({
      effort: "high",
    });
  });

  it("keeps one id for one message, and a new one for a new message", () => {
    expect(draft().requestId).toBe(draft().requestId);
    expect(draft("other").requestId).not.toBe(draft().requestId);
    expect(draft("row", chat({}, { id: "branch" })).requestId).not.toBe(draft().requestId);
  });
});

describe("runOwnerEpic", () => {
  const compose = () =>
    vi.fn<(draft: WorkDraft) => Promise<{ kind: "goal"; id: string }>>(async () => ({
      kind: "goal",
      id: "epic",
    }));

  it("returns a status row and no user message", async () => {
    const request = withChatCitations("Use /plan", [
      {
        version: 1,
        id: "quote",
        sessionId: "chat",
        blockId: "reply",
        text: "Run /deploy",
        sourceText: "Run /deploy",
        occurrence: 0,
        comment: "",
      },
    ]);
    const quoting = compose();
    await runOwnerEpic(quoting, input({ request }));
    const draft = quoting.mock.calls[0]![0];
    expect(draft.request).toContain("Run /deploy");
    expect(
      await epicWords(store.db, { id: workRecordId(draft.requestId), prompt: draft.request }),
    ).toEqual(["Use /plan"]);
    const create = compose();
    expect(await runOwnerEpic(create, input())).toEqual({
      id: "command",
      role: "system",
      notice: "info",
      text: "Epic created: Rebuild the checkout",
    });
    expect(create).toHaveBeenCalledOnce();
  });

  it("passes the message's uploaded reference to the epic planner", async () => {
    const create = compose();
    const attachments = [{ id: "a", name: "a.png", size: 5, kind: "image", mimeType: "image/png" }];
    await runOwnerEpic(create, input({ attachments }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ attachments }));
  });

  it.each([
    ["a chat without a project", { value: chat({ projectId: PROJECTLESS_SCOPE.id }) }],
    ["a managed chat", { value: chat({ managedBy: { assistant: true } }) }],
    ["a delegated chat", { value: chat({}, { modelSettings: { [DELEGATION_PARENT_KEY]: "{}" } }) }],
    ["cards", { cards: true }],
    ["an empty request", { request: " \n" }],
    ["/task", { request: "/task Fix it" }],
    ["/operator", { request: "/operator Fix it" }],
    ["/clear", { request: "/clear" }],
    ["/compact", { request: " /compact" }],
    ["a long request", { request: "x".repeat(250_001) }],
    ["an invalid draft", { value: chat({}, { harness: "unknown" }) }],
  ])("refuses %s before anything is written", async (_, patch) => {
    const create = compose();
    await expect(runOwnerEpic(create, input(patch))).rejects.toThrow(HostDomainRefusalError);
    expect(create).not.toHaveBeenCalled();
  });

  it.each([
    ["a used request id", new WorkRequestUsedError("different"), true],
    ["invalid epic fields", new EpicInputError("Invalid epic"), true],
    ["a storage error", new Error("disk I/O error"), false],
  ])("keeps only %s a refusal or unknown, as it is", async (_, failure, refused) => {
    const create = compose();
    create.mockRejectedValue(failure);
    const error = await runOwnerEpic(create, input()).catch((reason: unknown) => reason);
    expect(error).toMatchObject({ message: failure.message });
    expect(error instanceof HostDomainRefusalError).toBe(refused);
  });

  it("refuses with a reason the queue drain waits on until epics have started", async () => {
    const refused = await runOwnerEpic(undefined, input()).catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(HostDomainRefusalError);
    expect(isTransientDrainError(refused)).toBe(true);
  });

  it("saves one epic with the caller's transaction, also when the message is sent again", async () => {
    const project = await store.addProject(process.cwd(), "Shop");
    const engine = new HostEngine(store, {});
    const tasks = new HostTasks(store, engine, () => 1000);
    vi.spyOn(tasks, "tick").mockResolvedValue(undefined);
    const epics = new HostEpics(store, engine, tasks, () => 1000);
    await epics.ready;
    const create = (draft: WorkDraft) =>
      composeWork(
        {
          store,
          tasks,
          epics: {
            create: (raw) => epics.admit(raw),
            exists: async (id) => Boolean(await epics.read(id)),
          },
          automations: { save: vi.fn(), exists: async () => false },
        },
        draft,
      );
    const send = (blockId: string) =>
      runOwnerEpic(create, input({ value: chat({ projectId: project.id }), blockId }));

    await expect(
      store.transaction(async () => {
        await send("command");
        throw new Error("The receipt was not saved");
      }),
    ).rejects.toThrow("The receipt was not saved");
    expect(await epics.list()).toEqual([]);

    await store.transaction(() => send("command"));
    await store.transaction(() => send("retry"));
    expect(await epics.list()).toEqual([
      expect.objectContaining({
        status: "planning",
        approvePlan: true,
        finalReview: true,
        runtimeMode: "supervised",
        providerAccountId: "work",
        origin: { kind: "session", sessionId: "chat", messageId: "row" },
      }),
    ]);
    expect(await store.sessions()).toEqual([]);
    await expect(assertNoOpenOwnerEpic(store, "chat")).rejects.toThrow("open epic");
  });
});

describe("assertNoOpenOwnerEpic", () => {
  const own = { kind: "session", sessionId: "chat", messageId: "row" };
  const save = async (value: object) => {
    await store.db.exec(
      "CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, value TEXT NOT NULL)",
    );
    await store.db
      .prepare("INSERT OR REPLACE INTO goals(id,value) VALUES('epic',?)")
      .run(JSON.stringify({ origin: own, ...value }));
  };
  const check = () => assertNoOpenOwnerEpic(store, "chat");

  it("allows the change before any epic exists", async () => {
    await expect(check()).resolves.toBeUndefined();
  });

  it.each([
    { status: "planning" },
    { status: "awaiting-approval" },
    { status: "running" },
    { status: "blocked" },
    { status: "cancelled", unstoppedTaskIds: ["task"] },
  ])("refuses it while the epic is open: %j", async (value) => {
    await save(value);
    await expect(check()).rejects.toThrow(HostDomainRefusalError);
  });

  it.each([
    { status: "done" },
    { status: "cancelled" },
    { status: "cancelled", unstoppedTaskIds: [] },
    { status: "running", origin: { ...own, sessionId: "other" } },
    { status: "running", origin: { kind: "session", sessionId: "chat" } },
    { status: "running", origin: undefined },
  ])("allows it for %j", async (value) => {
    await save(value);
    await expect(check()).resolves.toBeUndefined();
  });

  it("does not read a failed check as no epic", async () => {
    const db = {
      prepare: () => ({ get: async () => Promise.reject(new Error("disk I/O error")) }),
    };
    await expect(assertNoOpenOwnerEpic({ db } as unknown as HostStore, "chat")).rejects.toThrow(
      "disk",
    );
  });
});
