import { afterEach, expect, it, vi } from "vitest";
import type { HostSession } from "../../src/features/connections/model/protocol";
import { PROJECTLESS_PROJECT_ID } from "../../src/shared/model/host-contracts/projectless-sessions";
import type { WorkDraft } from "../../src/shared/model/host-contracts/work-draft";
import { HostStore } from "../store";
import { workRecordId } from "../work/compose";
import {
  MessageEpics,
  messageEpicDraft,
  orchestrationRefusal,
  type MessageEpicPorts,
} from "./message-epics";

const stores: HostStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

const source = {
  projectId: "shop",
  session: {
    id: "chat",
    harness: "codex",
    model: "codex:default",
    modelSettings: { effort: "high" },
    runtimeMode: "supervised",
  },
} as unknown as HostSession;
const message = { id: "m1", text: "Rebuild the checkout" };
const epicId = workRecordId(messageEpicDraft(source, message).requestId);

async function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  const epics = new Map<string, string>();
  const compose = vi.fn(async (draft: WorkDraft) => {
    const id = workRecordId(draft.requestId);
    if (!epics.has(id)) epics.set(id, "planning");
    return { kind: "goal" as const, id };
  });
  const cancel = vi.fn(async (id: string) => {
    epics.set(id, "cancelled");
  });
  const messageExists = vi.fn(async () => true);
  const ports: MessageEpicPorts = {
    store,
    compose,
    cancel,
    epicStatus: async (id) => epics.get(id),
    messageExists,
  };
  /** A new instance on the same data, as after a Host restart. */
  const open = async () => {
    const service = new MessageEpics(ports);
    await service.ready;
    return service;
  };
  const service = await open();
  const admit = () => store.transaction(() => service.admit(source, message));
  return { store, epics, compose, cancel, messageExists, open, service, admit };
}

it("makes a plan that the owner approves, with this conversation's own settings", () => {
  const draft = messageEpicDraft(source, message);
  expect(draft).toMatchObject({
    shape: "plan",
    when: { kind: "now" },
    projectIds: ["shop"],
    plan: { approvePlan: true, finalReview: true },
    execution: { harness: "codex", modelSettings: { effort: "high" }, runtimeMode: "supervised" },
    origin: { kind: "session", sessionId: "chat", messageId: "m1" },
  });
  expect(draft.autoMerge).toBeUndefined();
  expect(draft.continueUntilDone).toBeUndefined();
  expect(draft.request).toContain("Rebuild the checkout");
  const other = messageEpicDraft(source, { ...message, id: "m2" });
  expect(other.requestId).not.toBe(draft.requestId);
});

it("explains what it cannot take before the message is accepted", () => {
  const ok = { text: "Rebuild", attachments: false, cards: false };
  expect(orchestrationRefusal(source, ok)).toBeUndefined();
  expect(orchestrationRefusal(source, { ...ok, text: " " })).toMatch(/Add a request/);
  expect(orchestrationRefusal(source, { ...ok, attachments: true })).toMatch(/only text/);
  expect(orchestrationRefusal(source, { ...ok, cards: true })).toMatch(/only text/);
  expect(orchestrationRefusal(source, { ...ok, text: "x".repeat(250_001) })).toMatch(/too long/);
  const longest = { ...message, text: "x".repeat(250_000) };
  expect(orchestrationRefusal(source, { ...ok, text: longest.text })).toBeUndefined();
  expect(() => messageEpicDraft(source, longest)).not.toThrow();
  expect(orchestrationRefusal({ ...source, projectId: PROJECTLESS_PROJECT_ID }, ok)).toMatch(
    /needs a project/,
  );
  expect(
    orchestrationRefusal(
      { ...source, session: { ...source.session, orchestrationLeadId: "lead" } },
      ok,
    ),
  ).toMatch(/own conversations/);
});

it("creates one epic for a message, also when it is admitted and started again", async () => {
  const f = await setup();
  await f.admit();
  await f.admit();
  const notes = await Promise.all([f.service.start("chat", "m1"), f.service.start("chat", "m1")]);
  for (const note of notes) expect(note).toContain(epicId);
  expect(await (await f.open()).start("chat", "m1")).toContain(epicId);
  expect(f.compose).toHaveBeenCalledOnce();
  expect(f.epics.size).toBe(1);
});

it("starts nothing for a message that was not accepted", async () => {
  const f = await setup();
  await expect(
    f.store.transaction(async () => {
      await f.service.admit(source, message);
      throw new Error("refused");
    }),
  ).rejects.toThrow("refused");
  expect(await f.service.start("chat", "m1")).toBe("");
  expect(f.compose).not.toHaveBeenCalled();
});

it("finishes an accepted start after a Host restart, once", async () => {
  const f = await setup();
  await f.admit();
  await (await f.open()).resume();
  await (await f.open()).resume();
  expect(f.compose).toHaveBeenCalledOnce();
  expect(f.epics.get(epicId)).toBe("planning");
});

it("does not start a message that was rewound or deleted before its epic existed", async () => {
  const f = await setup();
  await f.admit();
  f.messageExists.mockResolvedValue(false);
  await (await f.open()).resume();
  f.messageExists.mockResolvedValue(true);
  await (await f.open()).resume();
  expect(f.compose).not.toHaveBeenCalled();
});

it("keeps a Stop that comes before the start, also after a restart", async () => {
  const f = await setup();
  await f.admit();
  await f.service.stop("chat", "m1");
  expect(await f.service.start("chat", "m1")).toMatch(/stopped this request/);
  await (await f.open()).resume();
  expect(f.compose).not.toHaveBeenCalled();
});

it("cancels the epic when Stop comes while it is being created", async () => {
  const f = await setup();
  await f.admit();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const create = f.compose.getMockImplementation()!;
  f.compose.mockImplementation(async (draft) => {
    await gate;
    return create(draft);
  });
  const started = f.service.start("chat", "m1");
  await vi.waitFor(() => expect(f.compose).toHaveBeenCalledOnce());
  const stopped = f.service.stop("chat", "m1");
  release();
  await Promise.all([started, stopped]);
  expect(f.cancel).toHaveBeenCalledExactlyOnceWith(epicId);
  expect(f.epics.get(epicId)).toBe("cancelled");
});

it("keeps a Stop that was only marked in the transaction that accepted it", async () => {
  const f = await setup();
  await f.admit();
  await f.store.transaction(() => f.service.markStopping("chat", "m1"));
  expect(await f.service.start("chat", "m1")).toMatch(/stopped this request/);
  await (await f.open()).resume();
  expect(f.epics.size).toBe(0);
  expect(f.compose).not.toHaveBeenCalled();
});

it("finishes a Stop whose cancel failed, after a Host restart", async () => {
  const f = await setup();
  await f.admit();
  await f.service.start("chat", "m1");
  f.cancel.mockRejectedValueOnce(new Error("busy"));
  await expect(f.service.stop("chat", "m1")).rejects.toThrow("busy");
  await (await f.open()).resume();
  expect(f.epics.get(epicId)).toBe("cancelled");
  expect(f.compose).toHaveBeenCalledOnce();
});

it("reports a failed creation and never tries it again on its own", async () => {
  const f = await setup();
  await f.admit();
  f.compose.mockRejectedValueOnce(new Error("Unknown project"));
  expect(await f.service.start("chat", "m1")).toContain("Unknown project");
  expect(await f.service.start("chat", "m1")).toContain("No work was started");
  await (await f.open()).resume();
  expect(f.compose).toHaveBeenCalledOnce();
});
