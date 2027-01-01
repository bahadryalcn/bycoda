import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HostStore } from "../../store";
import { HostAssistant, type AssistantPorts } from "../service";
import type { RoomManagementAdmission } from "./assistant-management-turn";
import { roomAutomationPorts } from "../../automations/room-execution";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "bycoda-room-management-"));
  let store = new HostStore(join(directory, "host.db"));
  let currentCwd = directory;
  const tools = vi.fn<NonNullable<AssistantPorts["roomManagement"]>>(async (call) => {
    return {
      value: { state: "completed", title: "Exact current task" },
      source: {
        environmentId: store.environmentId,
        threadId: call.threadId,
        family: call.family,
        action: call.action,
        ...(call.projectId ? { projectId: call.projectId, projectCwd: directory } : {}),
      },
      contributorProjectIds: call.projectId ? [call.projectId] : [],
    };
  });
  const reply = vi.fn<NonNullable<AssistantPorts["reply"]>>(async (input) => {
    expect(input.managementPrompt).toBeDefined();
    return {
      text: JSON.stringify(
        input.managementPrompt!.includes("Exact current task")
          ? { type: "final", text: "Read back Exact current task." }
          : {
              type: "tool",
              family: "conversation",
              action: "tasks.get",
              projectId: "project",
              input: { id: "task" },
            },
      ),
      tokens: 20,
    };
  });
  const visible = vi.fn(async () => true);
  const nothingHidden = vi.fn<NonNullable<AssistantPorts["roomNothingHidden"]>>(async () => true);
  const replyEnded = vi.fn(async (_conversationId: string) => {});
  const ports: AssistantPorts = {
    listProjects: async () => [{ id: "project", path: directory, name: "Project" }],
    voiceTurnFacts: async ({ projectId }) => ({
      soundsLike: [
        { kind: "project", id: "project", name: "Project", heard: `in ${projectId ?? "global"}` },
      ],
    }),
    reply,
    replyEnded,
    roomManagement: tools,
    roomManagementVisible: visible,
    roomNothingHidden: nothingHidden,
    roomProjectProofsValid: async (proofs) =>
      proofs.every((proof) => proof.projectId === "project" && proof.cwd === currentCwd),
    withRoomProjectDisclosure: async (threadId, ids, admission, effect) => {
      if (!(await admission.authorized()) || !(await visible(threadId, ids, admission)))
        throw new Error("Room project visibility unavailable.");
      return await effect(() => true);
    },
  };
  await store.ready;
  let service = new HostAssistant(store, ports);
  await service.ready;
  const profile = (await service.request({ op: "snapshot" }, "owner")).snapshot!.profile;
  await service.request(
    {
      op: "profile.update",
      expectedVersion: profile.version,
      patch: {
        name: "Room",
        setupComplete: true,
        enabled: true,
        autonomy: "report",
        dailyTokenBudget: 100000,
        execution: {
          harness: "codex",
          model: "saved-owner-model",
          modelSettings: {},
          runtimeMode: "supervised",
          maxRunMinutes: 30,
        },
      },
    },
    "owner",
  );
  const thread = (await service.request({ op: "threads.open" }, "owner")).thread!;
  const admission: RoomManagementAdmission = {
    environmentId: store.environmentId,
    deviceHash: "actual-owner-hash",
    authorized: async () => true,
  };
  const input = {
    op: "threads.send",
    threadId: thread.id,
    via: "text",
    text: "Read the current task",
    idempotencyKey: "owner-turn",
  };
  const request = () => service.request(input, "owner", admission);
  cleanups.push(async () => {
    await service.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get service() {
      return service;
    },
    get store() {
      return store;
    },
    thread,
    directory,
    retarget: () => {
      currentCwd = `${directory}-retargeted`;
    },
    admission,
    input,
    request,
    reply,
    replyEnded,
    tools,
    visible,
    nothingHidden,
    ports,
    restart: async () => {
      await service.close();
      await store.close();
      store = new HostStore(join(directory, "host.db"));
      await store.ready;
      service = new HostAssistant(store, ports);
      await service.ready;
    },
  };
}

it("redacts retained Room output when the source project is retargeted", async () => {
  const f = await fixture();
  const response = await f.request();
  expect(response.messages?.at(-1)?.text).toContain("Exact current task");
  f.retarget();
  const history = await f.service.request(
    { op: "threads.messages", threadId: f.thread.id, limit: 10 },
    "owner",
    f.admission,
  );
  expect(history.messages?.at(-1)?.text).toBe(
    "This message is unavailable because its source access changed.",
  );
});

it("executes typed Room tools with real owner/thread admission and retains verified result across restart", async () => {
  const f = await fixture();
  const response = await f.request();
  expect(response.messages?.at(-1)).toMatchObject({
    text: "Read back Exact current task.",
    projectIds: ["project"],
  });
  expect(response.messages?.at(-1)?.toolActions).toMatchObject([
    { action: "tasks.get", status: "completed" },
  ]);
  expect(response.messages?.[0].toolActions).toMatchObject([
    { action: "tasks.get", status: "completed" },
  ]);
  expect(f.tools).toHaveBeenCalledTimes(1);
  expect(f.tools.mock.calls[0][0]).toMatchObject({
    threadId: f.thread.id,
    projectId: "project",
    action: "tasks.get",
  });
  expect(f.tools.mock.calls[0][1].deviceHash).toBe("actual-owner-hash");
  await f.restart();
  expect((await f.request()).messages?.at(-1)?.text).toBe("Read back Exact current task.");
  expect(f.reply).toHaveBeenCalledTimes(2);
  expect(f.tools).toHaveBeenCalledTimes(1);
});

it("holds uncertain typed effects after restart and retains the exact accepted owner turn", async () => {
  const f = await fixture();
  const connection = new AbortController();
  f.admission.signal = connection.signal;
  f.tools.mockImplementationOnce(async () => {
    connection.abort();
    return new Promise(() => {});
  });
  await expect(f.request()).rejects.toThrow("Inspect tasks.get request");
  delete f.admission.signal;
  await f.restart();
  await expect(f.request()).rejects.toThrow("uncertain outcome");
  expect(f.tools).toHaveBeenCalledTimes(1);
  const messages = (
    await f.service.request({ op: "threads.messages", threadId: f.thread.id }, "owner")
  ).messages!;
  expect(messages.map((message) => message.text)).toEqual([f.input.text]);
  expect(messages[0]).toMatchObject({
    visibilityProjectIds: ["project"],
    toolActions: [{ action: "tasks.get", status: "unknown" }],
  });
});

it("starts nothing for a request that arrives after its conversation gave it up", async () => {
  const f = await fixture();
  const { sendIdentity } = await f.service.request({ op: "threads.sendIdentity" }, "owner");
  const { sendReceipt } = await f.service.request(
    {
      op: "threads.sendStatus",
      threadId: f.thread.id,
      text: f.input.text,
      idempotencyKey: f.input.idempotencyKey,
      expectedHostInstance: sendIdentity!.instanceId,
    },
    "owner",
    f.admission,
  );
  expect(sendReceipt).toEqual({ status: "refused" });
  await expect(f.request()).rejects.toMatchObject({ code: "CONTEXT_CHANGED" });
  expect(f.reply).not.toHaveBeenCalled();
});

it("ends a send whose reply failed when its receipt is read, and never while it still works", async () => {
  const f = await fixture();
  let fail!: (error: Error) => void;
  const began = new Promise<void>((resolve) =>
    f.reply.mockImplementationOnce(() => {
      resolve();
      return new Promise((_, reject) => (fail = reject));
    }),
  );
  const { sendIdentity } = await f.service.request({ op: "threads.sendIdentity" }, "owner");
  const receipt = () =>
    f.service.request(
      {
        op: "threads.sendStatus",
        threadId: f.thread.id,
        text: f.input.text,
        idempotencyKey: f.input.idempotencyKey,
        expectedHostInstance: sendIdentity!.instanceId,
      },
      "owner",
      f.admission,
    );
  const send = f.request();
  await began;
  expect((await receipt()).sendReceipt).toEqual({ status: "unknown" });
  fail(new Error("The model did not answer in time."));
  await expect(send).rejects.toThrow();
  // The room stayed locked for good: nothing ever answered this receipt.
  const ended = await receipt();
  expect(ended.sendReceipt).toEqual({ status: "settled" });
  expect(ended.messages?.[0].text).toContain("No answer came back");
  expect((await receipt()).messages?.[0].id).toBe(ended.messages![0].id);
  // The original request is answered with those words and never works a second time.
  const calls = f.reply.mock.calls.length;
  expect((await f.request()).messages?.at(-1)?.id).toBe(ended.messages![0].id);
  expect(f.reply).toHaveBeenCalledTimes(calls);
  const next = await f.service.request(
    { ...f.input, idempotencyKey: "next" },
    "owner",
    f.admission,
  );
  expect(next.messages?.at(-1)?.text).toBe("Read back Exact current task.");
});

it("says why a follow-up about a project could not start, and lets the same request work later", async () => {
  const f = await fixture();
  await f.request();
  const asked = f.reply.mock.calls.length;
  const disclose = f.ports.withRoomProjectDisclosure!;
  const reason = "NATIVE_ADMISSION_UNENROLLED: this desktop installation is not enrolled.";
  f.ports.withRoomProjectDisclosure = async () => {
    throw new Error(reason);
  };
  const followUp = () =>
    f.service.request({ ...f.input, idempotencyKey: "follow-up" }, "owner", f.admission);
  // A plain error reaches the client as an unknown outcome, so it would ask for half a minute.
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(followUp()).rejects.toMatchObject({ delivery: "not-sent", message: reason });
  expect(f.reply).toHaveBeenCalledTimes(asked);
  f.ports.withRoomProjectDisclosure = disclose;
  expect((await followUp()).messages?.at(-1)?.text).toBe("Read back Exact current task.");
});

it("emergency Stop releases the serialized Room request while native observation remains unknown", async () => {
  const f = await fixture();
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  f.tools.mockImplementationOnce(async (_call, admission) => {
    began();
    expect(admission.signal).toBeDefined();
    return new Promise(() => {});
  });
  const reply = f.request();
  const stopped = expect(reply).rejects.toThrow("stopped");
  await started;
  const pause = f.service.request({ op: "pauseAll" }, "owner");
  await stopped;
  await pause;
  expect(f.tools).toHaveBeenCalledTimes(1);
  expect(f.tools.mock.calls[0][1].signal?.aborted).toBe(true);
  expect(await f.tools.mock.calls[0][1].authorized()).toBe(false);
});

it("unknown tool provenance stays outside certified retained replies", async () => {
  const f = await fixture();
  f.tools.mockImplementationOnce(async (call) => ({
    value: { title: "Exact current task" },
    source: {
      environmentId: f.store.environmentId,
      threadId: call.threadId,
      projectId: call.projectId,
      projectCwd: f.directory,
      family: call.family,
      action: call.action,
    },
  }));
  const message = (await f.request()).messages?.at(-1);
  if (!message) throw new Error("Expected a room management response message.");
  expect(message.projectIds).toBeUndefined();
  expect(message.visibilityProjectIds).toEqual(["project"]);
  expect(message.unverifiedToolContext).toBe(true);
});

/** One request that read this computer's files: nothing can name the projects it touched. */
async function fileListing() {
  const f = await fixture();
  const prompts: string[] = [];
  let listed = false;
  let answer = "first-report.txt, second-report.txt";
  f.tools.mockImplementation(async (call) => ({
    value: { entries: ["first-report.txt", "second-report.txt"] },
    source: {
      environmentId: f.store.environmentId,
      threadId: call.threadId,
      family: call.family,
      action: call.action,
    },
  }));
  f.reply.mockImplementation(async (input) => {
    prompts.push(input.managementPrompt!);
    if (!listed) {
      listed = true;
      return {
        text: JSON.stringify({
          type: "tool",
          family: "conversation",
          action: "host.limits.status",
          input: {},
        }),
        tokens: 20,
      };
    }
    return { text: JSON.stringify({ type: "final", text: answer }), tokens: 20 };
  });
  const send = async (text: string, extra: object = {}) =>
    (
      await f.service.request(
        { ...f.input, text, idempotencyKey: text, ...extra },
        "owner",
        f.admission,
      )
    ).messages!.at(-1)!;
  const listing = await send("List my reports");
  expect(listing).toMatchObject({
    text: "first-report.txt, second-report.txt",
    unverifiedToolContext: true,
  });
  prompts.length = 0;
  answer = "It is open.";
  return { ...f, prompts, send };
}
const followUp = "And now open the second one";
const surfaces: [string, object][] = [
  ["typed Room", {}],
  ["desktop voice", { via: "voice", context: { surface: "desktop", dialogue: [], openWork: [] } }],
  ["phone voice", { via: "voice", context: { surface: "phone", dialogue: [], openWork: [] } }],
];
it.each(surfaces)("%s follows up on an unproven file listing", async (_surface, extra) => {
  const f = await fileListing();
  f.nothingHidden.mockClear();
  const answer = await f.send(followUp, extra);
  expect(f.prompts[0]).toContain("second-report.txt");
  // Decided for the caller that asks, not for the Host as a whole. Only its background summary has none.
  const callers = new Set(f.nothingHidden.mock.calls.flatMap(([who]) => who?.deviceHash ?? []));
  expect([...callers]).toEqual(["actual-owner-hash"]);
  // It was written from content nobody can place, so it follows the same rule itself.
  expect(answer.projectIds).toBeUndefined();
  expect(answer.unverifiedToolContext).toBe(true);
});
it.each(["hidden", "unreadable", "undecided"])(
  "leaves an unproven answer out while something is hidden (%s) and brings it back after",
  async (state) => {
    const f = await fileListing();
    if (state === "hidden") f.nothingHidden.mockResolvedValue(false);
    if (state === "unreadable") f.nothingHidden.mockRejectedValue(new Error("No desktop report"));
    if (state === "undecided") delete f.ports.roomNothingHidden;
    const blind = await f.send(followUp);
    expect(f.prompts[0]).toContain("List my reports");
    expect(f.prompts[0]).not.toContain("second-report.txt");
    expect(blind).toMatchObject({ projectIds: [] });
    f.ports.roomNothingHidden = f.nothingHidden;
    f.nothingHidden.mockResolvedValue(true);
    await f.send("And the first one");
    expect(f.prompts[1]).toContain("second-report.txt");
  },
);
it("does not hand unproven context to the model when something was hidden meanwhile", async () => {
  const f = await fileListing();
  f.nothingHidden.mockResolvedValueOnce(true).mockResolvedValue(false);
  await expect(f.send(followUp)).rejects.toThrow("became private");
  expect(f.prompts).toEqual([]);
  // Nothing ran, so the same request is not stuck behind an unknown outcome.
  f.nothingHidden.mockResolvedValue(true);
  expect((await f.send(followUp)).text).toBe("It is open.");
});
it("answers a new request without the earlier messages of a project that cannot be shown", async () => {
  const f = await fixture();
  await f.request();
  f.visible.mockImplementation(
    (async (_thread: string, ids: readonly string[]) => !ids.includes("project")) as never,
  );
  const prompts: string[] = [];
  f.reply.mockImplementation(async (input) => {
    prompts.push(input.managementPrompt!);
    return { text: JSON.stringify({ type: "final", text: "It is noon." }), tokens: 20 };
  });
  const response = await f.service.request(
    { ...f.input, text: "What time is it?", idempotencyKey: "next-turn" },
    "owner",
    f.admission,
  );
  expect(response.messages?.at(-1)).toMatchObject({ text: "It is noon.", projectIds: [] });
  expect(prompts[0]).toContain("What time is it?");
  expect(prompts[0]).not.toContain("Exact current task");
  expect(prompts[0]).not.toContain('"status":"completed"');
});
it("shows the answer to a request that follows one interrupted inside a project", async () => {
  const f = await fixture();
  const connection = new AbortController();
  f.admission.signal = connection.signal;
  f.tools.mockImplementationOnce(async () => {
    connection.abort();
    return new Promise(() => {});
  });
  await expect(f.request()).rejects.toThrow();
  delete f.admission.signal;
  f.reply.mockImplementation(async () => ({
    text: JSON.stringify({ type: "final", text: "It is noon." }),
    tokens: 20,
  }));
  const response = await f.service.request(
    { ...f.input, text: "What time is it?", idempotencyKey: "next-turn" },
    "owner",
    f.admission,
  );
  expect(response.messages?.at(-1)?.text).toBe("It is noon.");
});
it("reads the fuller conversation summary only while nothing is hidden", async () => {
  const f = await fileListing();
  type Summaries = Record<"open" | "sourceProofs" | "retained", () => Promise<unknown>>;
  const { threadSummaries } = f.service as unknown as { threadSummaries: Summaries };
  const fuller = { text: "Second report was sent", unproven: true, id: "fuller", projectIds: [] };
  vi.spyOn(threadSummaries, "open").mockResolvedValue(fuller);
  vi.spyOn(threadSummaries, "sourceProofs").mockResolvedValue({
    projectProofs: [],
    accountProofs: [],
  });
  const answer = await f.send("What did we send?");
  expect(f.prompts[0]).toContain(fuller.text);
  expect(answer.projectIds).toBeUndefined();
  expect(answer.unverifiedToolContext).toBe(true);
  f.nothingHidden.mockResolvedValue(false);
  await f.send("And now?");
  expect(f.prompts[1]).not.toContain(fuller.text);
});
it("reads what automations reported, and an unproven report only while nothing is hidden", async () => {
  const f = await fileListing();
  const automation = roomAutomationPorts(f.store, f.directory, async () => ({ id: f.thread.id }), {
    capture: async () => ({ deviceHash: "", calls: [] }),
    call: async () => Promise.reject(new Error("Not used")),
    disclose: async (_thread, _sources, _authorized, _signal, effect) => effect(() => true),
  });
  const deliver = (occurrence: string, text: string, sources?: object) =>
    automation.deliver(f.thread.id, occurrence, text, async () => true, sources as never);
  await deliver("reminder", "Remember the water filter.");
  await deliver("folder-watch", "New file: third-report.txt", {
    deviceHash: "",
    calls: [
      {
        call: {
          threadId: f.thread.id,
          family: "conversation",
          action: "desktop.files.find",
          input: {},
          requestId: "find",
        },
        result: { value: {}, source: {} },
      },
    ],
  });
  const reports = (
    await f.service.request(
      { op: "threads.messages", threadId: f.thread.id, limit: 2 },
      "owner",
      f.admission,
    )
  ).messages!;
  expect(reports.map(({ text, projectIds }) => [text, projectIds])).toEqual([
    ["Remember the water filter.", []],
    ["New file: third-report.txt", undefined],
  ]);
  await f.send("Open the new file");
  expect(f.prompts[0]).toContain("Remember the water filter.");
  expect(f.prompts[0]).toContain("third-report.txt");
  f.nothingHidden.mockResolvedValue(false);
  await f.send("And now?");
  expect(f.prompts[1]).toContain("Remember the water filter.");
  expect(f.prompts[1]).not.toContain("third-report.txt");
});

it("recovers a durably settled final after its transcript acknowledgement gap without replaying tools", async () => {
  const f = await fixture();
  const response = await f.request();
  const reply = response.messages!.at(-1)!;
  const key = `reply:${f.thread.id}:${f.input.idempotencyKey}`;
  const row = await f.store.db.prepare("SELECT value FROM assistant_runtime WHERE id=?").get(key);
  const receipt = JSON.parse(String(row!.value));
  receipt.value.status = "unknown";
  delete receipt.value.messageId;
  await f.store.db
    .prepare("UPDATE assistant_runtime SET value=? WHERE id=?")
    .run(JSON.stringify(receipt), key);
  await f.restart();
  const recovered = await f.request();
  expect(recovered.messages?.at(-1)?.id).toBe(reply.id);
  expect(f.tools).toHaveBeenCalledTimes(1);
  expect(f.reply).toHaveBeenCalledTimes(2);
});

const context = { surface: "desktop" as const, dialogue: [], openWork: [] };
/** Holds the first tool call open until `release`, and reports when it began. */
function pendingTool(f: Awaited<ReturnType<typeof fixture>>) {
  let release!: () => void;
  const original = f.tools.getMockImplementation()!;
  const began = new Promise<void>((resolve) =>
    f.tools.mockImplementationOnce(async (call, admission) => {
      resolve();
      await new Promise<void>((open) => (release = open));
      return original(call, admission);
    }),
  );
  return { began, release: () => release() };
}

it("stops a running request, settles its receipt and accepts the next request at once", async () => {
  const f = await fixture();
  const pending = pendingTool(f);
  const first = f.service.request({ ...f.input, context }, "owner", f.admission);
  await pending.began;
  // Other requests are served while it works.
  await f.service.request(
    {
      op: "threads.append",
      threadId: f.thread.id,
      role: "user",
      via: "text",
      text: "Note",
      jobIds: [],
      idempotencyKey: "note",
    },
    "owner",
  );
  expect(
    (await f.service.request({ op: "threads.stop", threadId: f.thread.id }, "owner")).work,
  ).toEqual({ status: "stopped", taskId: "owner-turn" });
  const stopped = await first;
  expect(stopped.work).toEqual({ status: "settled", taskId: "owner-turn", outcome: "stopped" });
  expect(stopped.messages?.at(-1)?.text).toBe("Stopped.");
  // A client's receipt check unblocks its composer.
  const { sendIdentity } = await f.service.request({ op: "threads.sendIdentity" }, "owner");
  const receipt = await f.service.request(
    {
      op: "threads.sendStatus",
      threadId: f.thread.id,
      text: f.input.text,
      idempotencyKey: "owner-turn",
      expectedHostInstance: sendIdentity!.instanceId,
    },
    "owner",
    f.admission,
  );
  expect(receipt.sendReceipt).toEqual({ status: "settled" });
  const next = await f.service.request(
    { ...f.input, idempotencyKey: "next" },
    "owner",
    f.admission,
  );
  expect(next.messages?.at(-1)?.text).toBe("Read back Exact current task.");
  // Installed clients never asked for the new field.
  expect(next.work).toBeUndefined();
  expect(
    (await f.service.request({ op: "threads.stop", threadId: f.thread.id }, "owner")).work,
  ).toEqual({ status: "idle" });
});

it("steers the running request, keeps the words in history and reports progress", async () => {
  const f = await fixture();
  const events: unknown[] = [];
  const unsubscribe = f.service.onVoiceWork(({ event }) => events.push(event));
  const pending = pendingTool(f);
  const send = f.service.request(
    { ...f.input, context: { ...context, foreground: { app: "Notes", title: "Shopping" } } },
    "owner",
    f.admission,
  );
  await pending.began;
  const steered = await f.service.request(
    { op: "threads.steer", threadId: f.thread.id, text: "Also tell me its state" },
    "owner",
  );
  expect(steered.work).toEqual({ status: "steered", taskId: "owner-turn" });
  pending.release();
  await send;
  const prompts = f.reply.mock.calls.map(([call]) => call.managementPrompt!);
  expect(prompts[0]).toContain("Shopping");
  // What this Host heard and sees goes only to the assistant, next to the owner's own words.
  expect(prompts[0]).toContain('"soundsLike":[{"kind":"project","id":"project","name":"Project"');
  expect(prompts[0]).not.toContain("Also tell me its state");
  expect(prompts[1]).toContain("Also tell me its state");
  expect(f.reply.mock.calls[1][0].step).toMatchObject({
    conversationId: `reply:${f.thread.id}:owner-turn`,
    continuation: expect.stringContaining("Also tell me its state"),
  });
  const { messages } = await f.service.request(
    { op: "threads.messages", threadId: f.thread.id },
    "owner",
    f.admission,
  );
  expect(messages!.map((message) => message.text)).toContain("Also tell me its state");
  expect(events).toEqual([
    { type: "step", taskId: "owner-turn", action: "tasks.get" },
    {
      type: "done",
      taskId: "owner-turn",
      reply: "Read back Exact current task.",
      outcome: "answered",
    },
  ]);
  unsubscribe();
  expect(
    (
      await f.service.request(
        { op: "threads.steer", threadId: f.thread.id, text: "Too late" },
        "owner",
      )
    ).work,
  ).toEqual({ status: "idle" });
});

const words = (threadId: string, idempotencyKey: string) => ({
  op: "threads.steer",
  threadId,
  text: "Also tell me its state",
  idempotencyKey,
});
it("gives a running request its new words once, also when the caller repeats them", async () => {
  const f = await fixture();
  const pending = pendingTool(f);
  const send = f.request();
  await pending.began;
  const steer = () => f.service.request(words(f.thread.id, "steer-1"), "owner");
  const answers = await Promise.all([steer(), steer()]);
  answers.push(await steer());
  expect(answers.map(({ work }) => work?.status)).toEqual(["steered", "steered", "steered"]);
  expect(new Set(answers.map(({ message }) => message?.id)).size).toBe(1);
  pending.release();
  await send;
  const seen = f.reply.mock.calls[1][0].step!.continuation!;
  expect(seen.split("Also tell me its state")).toHaveLength(2);
  // The task is over, but it had these words: a new request would do them twice.
  expect((await steer()).work).toEqual({ status: "steered" });
});

it("does not give the request words that could not be saved", async () => {
  const f = await fixture();
  const pending = pendingTool(f);
  const send = f.request();
  await pending.began;
  const transaction = vi
    .spyOn(f.store, "transaction")
    .mockRejectedValueOnce(new Error("Version conflict"));
  const steer = () => f.service.request(words(f.thread.id, "steer-1"), "owner");
  await expect(steer()).rejects.toThrow("Version conflict");
  transaction.mockRestore();
  expect((await steer()).work?.status).toBe("steered");
  pending.release();
  await send;
  const seen = f.reply.mock.calls[1][0].step!.continuation!;
  expect(seen.split("Also tell me its state")).toHaveLength(2);
});

it("answers that nothing runs when a request ends without a loop that reads new words", async () => {
  const f = await fixture();
  await f.request();
  // A repeated request returns its saved reply, so it cannot take anything new.
  const again = f.request();
  const steered = await f.service.request(words(f.thread.id, "late"), "owner");
  await again;
  expect(steered).toEqual({ work: { status: "idle" } });
  const { messages } = await f.service.request(
    { op: "threads.messages", threadId: f.thread.id },
    "owner",
    f.admission,
  );
  expect(messages!.map(({ text }) => text)).not.toContain("Also tell me its state");
});

it("retires the kept provider conversation when a request ends or fails", async () => {
  const f = await fixture();
  await f.request();
  f.reply.mockRejectedValueOnce(new Error("Provider lost"));
  await expect(
    f.service.request({ ...f.input, idempotencyKey: "failing" }, "owner", f.admission),
  ).rejects.toThrow("Provider lost");
  expect(f.replyEnded.mock.calls).toEqual([
    [`reply:${f.thread.id}:owner-turn`],
    [`reply:${f.thread.id}:failing`],
  ]);
});

it("keeps the reply after a failed project tool readable and bound to its project", async () => {
  const f = await fixture();
  const call = (projectId: string) => ({
    text: JSON.stringify({
      type: "tool",
      family: "conversation",
      action: "tasks.get",
      projectId,
      input: { id: "task" },
    }),
    tokens: 20,
  });
  f.reply
    .mockResolvedValueOnce(call("invented"))
    .mockResolvedValueOnce(call("project"))
    .mockResolvedValueOnce({
      text: JSON.stringify({ type: "final", outcome: "failed", text: "The task is gone." }),
      tokens: 20,
    });
  f.tools.mockRejectedValueOnce(new Error("Task not found"));
  expect((await f.request()).messages?.at(-1)).toMatchObject({
    text: "The task is gone.",
    visibilityProjectIds: ["project"],
  });
  expect(f.tools).toHaveBeenCalledOnce();
  expect(f.reply.mock.calls[1][0].managementPrompt).toContain("UNKNOWN_PROJECT");
  f.retarget();
  const history = await f.service.request(
    { op: "threads.messages", threadId: f.thread.id, limit: 10 },
    "owner",
    f.admission,
  );
  expect(history.messages?.at(-1)?.text).toBe(
    "This message is unavailable because its source access changed.",
  );
});
