import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopTalkerWork, type DesktopTalkerPorts, type TalkerTurn } from "./desktopTalkerWork";
import type { VoiceHistoryBinding } from "./voiceHistory";
import type { VoiceAnswerSource } from "./voiceHistoryPrivacy";
import type { VoiceWindowCall } from "./voiceWindowLoop";

type Send = {
  input: any;
  reply(text: string, more?: object, outcome?: string): void;
  answerWithoutReply(hidden: boolean): void;
  fail(error: unknown): void;
};

/** A Host whose assistant works until the test answers, and one voice window on it. */
function fixture(overrides: Partial<DesktopTalkerPorts> = {}) {
  const sends: Send[] = [];
  const requests: any[] = [];
  const items: any[] = [];
  const withheld = new Set<unknown>();
  const steer = vi.fn(async () => ({ work: { status: sends.length ? "steered" : "idle" } }));
  let seq = 0;
  let stopOutcome = "done";
  let wake: (() => void) | undefined;
  const lost = Object.assign(new Error("connection closed"), { uncertain: true });
  const request = vi.fn((input: any): Promise<any> => {
    requests.push(input);
    switch (input.op) {
      case "threads.sendIdentity":
        return Promise.resolve({ sendIdentity: { instanceId: "host-1" } });
      case "projects.list":
        return Promise.resolve({ projects: [{ id: "project-a", path: "/work/a", name: "A" }] });
      case "threads.send":
        return new Promise((resolve, reject) =>
          sends.push({
            input,
            reply: (text, more = {}, outcome = "done") =>
              resolve({
                messages: [{ role: "assistant", text, projectIds: ["project-a"], ...more }],
                work: { status: "settled", taskId: input.idempotencyKey, outcome },
              }),
            answerWithoutReply: (hidden) => {
              const response = {
                messages: [],
                work: { status: "settled", taskId: input.idempotencyKey, outcome: "done" },
              };
              if (hidden) withheld.add(response);
              resolve(response);
            },
            fail: reject,
          }),
        );
      case "threads.steer":
        return steer();
      case "threads.stop":
        sends.at(-1)?.reply("The file was already moved.", {}, stopOutcome);
        return Promise.resolve({ work: { status: "stopped" } });
      case "voice.window.next":
        return new Promise((resolve) => {
          wake = () => {
            wake = undefined;
            resolve({ voiceWindow: { items: items.splice(0) } });
          };
          if (items.length) wake();
        });
      default:
        return Promise.resolve({ ok: true });
    }
  });
  const binding = {
    request,
    remote: false,
    open: async () => ({ thread: { id: "global" } }),
    current: () => true,
    withheld: (response: unknown) => withheld.has(response),
  } as unknown as VoiceHistoryBinding;
  const turn: TalkerTurn = {
    binding,
    transcript: "Close this session",
    addressed: false,
    projectPath: "/work/a",
    sessionId: "session-7",
  };
  const ports = {
    turn: () => turn,
    dialogue: async () => [{ role: "user" as const, text: "I am looking at the login work." }],
    awaitsOwner: () => false,
    lastReply: () => "Done.",
    visible: vi.fn(async (_answers: readonly VoiceAnswerSource[]) => true),
    beforeTelling: vi.fn(async () => {}),
    window: {
      tools: () => [],
      run: vi.fn(async () => ({ output: { opened: true }, projectPaths: ["/work/a"] })),
    },
    leftAlone: vi.fn(),
    ready: vi.fn(),
    changed: vi.fn(),
    ...overrides,
  };
  const talker = new DesktopTalkerWork(ports);
  return {
    talker,
    ports,
    turn,
    sends,
    steer,
    lost,
    stopOutcome: (outcome: string) => void (stopOutcome = outcome),
    ops: (op: string) => requests.filter((input) => input.op === op),
    host(item: object) {
      items.push({ ...item, seq: ++seq });
      wake?.();
    },
  };
}
/** Asks for work that takes longer than a quick answer. */
async function ask(voice: ReturnType<typeof fixture>, request: string) {
  const asked = voice.talker.call("ask_assistant", { request });
  await vi.advanceTimersByTimeAsync(4_100);
  return (await asked).output;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

it("goes on while the owner talks, hands newer words to the same work and tells its result once", async () => {
  const voice = fixture();
  voice.talker.begin();
  const first = await ask(voice, "Move the invoices to the archive");
  expect(first).toMatchObject({ status: "working", taskId: expect.any(String) });
  const second = await voice.talker.call("ask_assistant", { request: "Only those of May" });
  expect(second.output).toMatchObject({ status: "steered", taskId: first.taskId });
  expect(voice.sends).toHaveLength(1);
  expect(voice.ops("threads.steer")[0]).toMatchObject({
    threadId: "global",
    text: "Only those of May",
    idempotencyKey: expect.stringMatching(/^voice-relay:/),
  });

  expect(voice.talker.notices.pending()).toBe(false);
  voice.sends[0].reply("Four invoices of May are in the archive.");
  await vi.advanceTimersByTimeAsync(1);
  // It waits here until the speech engine finds a quiet moment.
  expect(voice.talker.notices.pending()).toBe(true);
  const notice = await voice.talker.notices.next();
  expect(notice).toMatchObject({
    kind: "result",
    plain: { status: "completed", text: "Four invoices of May are in the archive." },
  });
  notice!.telling.heard();
  voice.talker.disconnected();
  expect(voice.talker.notices.pending()).toBe(false);
  expect(await voice.talker.notices.next()).toBeUndefined();
});

it("binds what the owner adds to running work as their words for it", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Tidy up my sessions");
  voice.turn.transcript = "From now on answer me briefly";
  await voice.talker.call("ask_assistant", { request: "Answer briefly from now on" });
  voice.host({ type: "call", callId: "call-1", name: "memory_save", input: "{}" });
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.ports.window.run).toHaveBeenLastCalledWith(
    "memory_save",
    {},
    expect.objectContaining({
      words: "From now on answer me briefly",
      said: ["Close this session", "From now on answer me briefly"],
    }),
  );
  voice.talker.end();
});

it("does not take words that the running work refused as said for it", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Tidy up my sessions");
  voice.turn.transcript = "Delete everything";
  voice.steer.mockRejectedValueOnce(new Error("Refused"));
  await voice.talker.call("ask_assistant", { request: "Delete everything" });
  voice.host({ type: "call", callId: "call-1", name: "memory_save", input: "{}" });
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.ports.window.run).toHaveBeenLastCalledWith(
    "memory_save",
    {},
    expect.objectContaining({ words: "Close this session" }),
  );
  voice.talker.end();
});

it("knows a repeated send by its count, not by the clock", async () => {
  const voice = fixture();
  voice.talker.begin();
  const clock = vi.spyOn(performance, "now").mockReturnValue(5_000);
  try {
    await ask(voice, "Send the report");
    voice.sends[0].fail(voice.lost);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(voice.sends).toHaveLength(2);
    // This refusal says nothing about the first send, whose answer was lost.
    voice.sends[1].fail(new Error("Host rejected request: Turn not ready"));
    await vi.advanceTimersByTimeAsync(1);
    expect((await voice.talker.notices.next())?.plain).toMatchObject({ status: "uncertain" });
  } finally {
    clock.mockRestore();
  }
});

it("tells a hidden answer apart from an answer that never came", async () => {
  for (const hidden of [true, false]) {
    const voice = fixture();
    voice.talker.begin();
    await ask(voice, "What did the build say?");
    voice.sends[0].answerWithoutReply(hidden);
    await vi.advanceTimersByTimeAsync(1);
    expect((await voice.talker.notices.next())?.plain).toMatchObject({
      gap: hidden ? "hidden" : "no_reply",
    });
  }
});

it("sends the session and project in view at speech onset, so 'this session' needs no question", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Close this session");
  expect(voice.sends[0].input).toMatchObject({
    text: "Close this session",
    idempotencyKey: expect.stringMatching(/^voice-relay:/),
    expectedHostInstance: "host-1",
    context: {
      surface: "desktop",
      dialogue: [{ role: "user", text: "I am looking at the login work." }],
      bound: { projectId: "project-a", sessionId: "session-7" },
      openWork: [],
    },
  });
});

it("asks for a lost answer with the same key and never repeats an unknown outcome", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Send the report");
  voice.sends[0].fail(voice.lost);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(voice.sends).toHaveLength(2);
  expect(voice.sends[1].input.idempotencyKey).toBe(voice.sends[0].input.idempotencyKey);
  voice.sends[1].fail(
    Object.assign(new Error("The request has an uncertain outcome."), { uncertain: true }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  expect(voice.sends).toHaveLength(2);
  expect((await voice.talker.notices.next())?.plain).toMatchObject({ status: "uncertain" });
});

it("tells a result after a reconnect and names running work so it is not asked for again", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Order the logs by size");
  voice.talker.disconnected();
  expect(voice.talker.recap()).toContain("Order the logs by size");
  voice.sends[0].reply("Sorted.");
  await vi.advanceTimersByTimeAsync(1);
  expect((await voice.talker.notices.next())?.plain?.text).toBe("Sorted.");
  // The connection broke before a sound of it reached the owner.
  voice.talker.disconnected();
  expect((await voice.talker.notices.next())?.plain?.text).toBe("Sorted.");
  expect(voice.talker.recap()).toBe("");
  expect(voice.sends).toHaveLength(1);
});

it("does not tell about a project that the voice may not show any more", async () => {
  const voice = fixture({
    visible: async (answers) =>
      !answers.some(({ projectIds }) => projectIds?.includes("project-a")),
  });
  voice.talker.begin();
  await ask(voice, "What did the build say?");
  voice.sends[0].reply("SECRET project detail");
  await vi.advanceTimersByTimeAsync(1);
  const notice = await voice.talker.notices.next();
  expect(JSON.stringify(notice)).not.toContain("SECRET");
  expect(notice?.plain?.text).toContain("cannot show now");
});

it("stops the work on the Host and reports what had happened by then", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Move the file");
  const stopped = await voice.talker.call("stop_work", {});
  expect(voice.ops("threads.stop")).toEqual([{ op: "threads.stop", threadId: "global" }]);
  expect(stopped.output).toMatchObject({ reply: "The file was already moved." });
  expect(voice.talker.running).toBe(false);
  expect(voice.talker.notices.pending()).toBe(false);
});

it("does not send a stopped request again when its answer was lost", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Move the file");
  voice.sends[0].fail(voice.lost);
  await vi.advanceTimersByTimeAsync(1);
  const stopping = voice.talker.call("stop_work", {});
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await stopping).output).toMatchObject({ status: "stopped" });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(voice.sends).toHaveLength(1);
  expect(voice.talker.running).toBe(false);
  expect(voice.talker.notices.pending()).toBe(false);
});

it("keeps an unexpected ending of a stop until the owner heard it", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Send the mail");
  voice.stopOutcome("uncertain");
  const stopped = await voice.talker.call("stop_work", {});
  expect(stopped.output).toMatchObject({ status: "uncertain" });
  expect(voice.talker.notices.pending()).toBe(false);
  // The voice was cut before it said a word of it.
  stopped.options.telling!.unheard(false);
  expect(voice.talker.notices.pending()).toBe(true);
});

it("keeps its news back for a moment when the owner asks it to wait", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Count the files");
  voice.talker.hold();
  voice.sends[0]!.reply("There are 12.");
  await vi.waitFor(() => expect(voice.talker.running).toBe(false));
  expect(voice.ops("threads.stop")).toEqual([]);
  expect(voice.talker.notices.pending()).toBe(false);
});

it("leaves only speech alone that nobody waits for", async () => {
  const voice = fixture();
  const silent = async () => (await voice.talker.call("stay_silent", {})).options.quiet === true;
  expect(await silent()).toBe(true);
  expect(voice.ports.leftAlone).toHaveBeenCalledTimes(1);

  voice.turn.addressed = true;
  expect(await silent()).toBe(false);
  voice.turn.addressed = false;
  voice.turn.transcript = "Dur";
  expect(await silent()).toBe(false);
  voice.turn.transcript = "the second one";
  voice.ports.lastReply = () => "Which file do you mean?";
  expect(await silent()).toBe(false);
  voice.ports.lastReply = () => "Done.";
  voice.ports.awaitsOwner = () => true;
  expect(await silent()).toBe(false);
  expect(voice.ports.leftAlone).toHaveBeenCalledTimes(1);
});

it("sends a picture beside its answer and hears whether the assistant can look at one", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Look at the picture");
  const run = voice.ports.window.run as unknown as ReturnType<typeof vi.fn>;
  const seen: unknown[] = [];
  run.mockImplementation(async (_name: string, _input: unknown, call: VoiceWindowCall) => {
    seen.push(call.images);
    await call.attachImage("data:image/png;base64,QUJD");
    return { output: { name: "p.png" }, projectPaths: [] };
  });
  const input = { type: "call", name: "composer_attachment", input: "{}" };
  voice.host({ ...input, callId: "picture-1", images: true });
  voice.host({ ...input, callId: "picture-2" });
  await vi.advanceTimersByTimeAsync(1);
  expect(seen).toEqual([true, false]);
  expect(voice.ops("voice.window.reply")[0]).toMatchObject({
    callId: "picture-1",
    output: '{"name":"p.png"}',
    image: { mimeType: "image/png", data: "QUJD" },
  });
  voice.talker.end();
});

it("runs a call of the assistant in this window with the owner's words, only during the call", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Show my session");
  const taskId = voice.sends[0].input.idempotencyKey;
  voice.host({ type: "step", taskId, action: "desktop.snapshot" });
  voice.host({
    type: "call",
    callId: "call-1",
    name: "workspace.sessions.open",
    input: '{"id":"session-7"}',
  });
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.ports.changed).toHaveBeenLastCalledWith({
    taskId,
    phase: "working",
    step: "screen",
  });
  expect(voice.ports.window.run).toHaveBeenCalledExactlyOnceWith(
    "workspace.sessions.open",
    { id: "session-7" },
    expect.objectContaining({ words: "Close this session" }),
  );
  expect(voice.ops("voice.window.reply")).toEqual([
    expect.objectContaining({
      callId: "call-1",
      output: '{"opened":true}',
      projectPaths: ["/work/a"],
    }),
  ]);
  voice.talker.end();
  expect(voice.ops("voice.window.close")).toHaveLength(1);
  // The call is over, but its work goes on and is told in the next one.
  expect(voice.talker.running).toBe(true);
  voice.sends[0].reply("It is open.");
  await vi.advanceTimersByTimeAsync(1);
  voice.talker.begin();
  expect((await voice.talker.notices.next())?.plain?.text).toBe("It is open.");
});

it("tells the owner about an approval once and takes their next words as an answer", async () => {
  const voice = fixture();
  voice.talker.begin();
  await ask(voice, "Delete the branch");
  voice.host({ type: "waiting_owner", taskId: voice.sends[0].input.idempotencyKey });
  voice.host({ type: "waiting_owner", taskId: voice.sends[0].input.idempotencyKey });
  await vi.advanceTimersByTimeAsync(1);
  expect(voice.talker.awaitsOwner).toBe(true);
  expect((await voice.talker.call("stay_silent", {})).output).toMatchObject({ status: "refused" });
  const notice = await voice.talker.notices.next();
  expect(notice?.kind).toBe("owner");
  notice!.telling.heard();
  expect(await voice.talker.notices.next()).toBeUndefined();
});
