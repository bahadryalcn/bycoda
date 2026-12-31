import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebSocketServer, type WebSocket as ServerSocket } from "ws";
import type { VoiceWorkEvent } from "../../src/shared/model/host-contracts/assistant";
import { VoiceTurnContextSchema } from "../../src/shared/model/host-contracts/assistant";
import { VoiceRelayNextResultSchema } from "../../src/shared/model/host-contracts/voice";
import type { HostDomainContext } from "../domains/context";
import { DEFAULT_VOICE_CALL_SETTINGS } from "./voice-call-settings";
import { PAUSE_KEEP_ALIVE_MS, PauseLease, type PauseDetector } from "./voice-pause-lease";
import {
  encodeRelayPcm,
  VoiceRealtimeRelays,
  type VoiceRelayDependencies,
} from "./voice-realtime-relay";

type Event = Record<string, unknown>;
type Work = { status: string; taskId?: string; outcome?: string };
const servers: WebSocketServer[] = [];
const opened: VoiceRealtimeRelays[] = [];
afterEach(async () => {
  for (const relays of opened.splice(0)) relays.close();
  for (const server of servers.splice(0)) {
    for (const client of server.clients) client.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
const device: HostDomainContext = { principalId: "device-a", authorized: async () => true };

/** A call whose assistant answers when the test says so. */
async function call(overrides: Partial<VoiceRelayDependencies> = {}, workEvents = true) {
  const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  servers.push(server);
  await new Promise((resolve) => server.once("listening", resolve));
  const connections: { socket: ServerSocket; received: Event[] }[] = [];
  server.on("connection", (socket) => {
    const connection = { socket, received: [] as Event[] };
    connections.push(connection);
    socket.on("message", (data) => {
      const event = JSON.parse(String(data)) as Event;
      connection.received.push(event);
      if (event.type === "session.update") socket.send(JSON.stringify({ type: "session.updated" }));
    });
  });
  const sends: {
    raw: Event;
    answer(text: string, work?: Work, source?: Event): void;
    fail(error: Error): void;
  }[] = [];
  const steers: Event[] = [];
  let running = true;
  const stop = vi.fn<() => void | Promise<never>>();
  let ending = {
    text: "Stopped. The last action may already have taken effect.",
    outcome: "uncertain",
  };
  let emit!: (work: { threadId: string; event: VoiceWorkEvent }) => void;
  const relays = new VoiceRealtimeRelays({
    secret: async () => ({
      value: "secret",
      expires_at: Date.now() / 1000 + 60,
      model: "test-model",
      url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    }),
    settings: async () => DEFAULT_VOICE_CALL_SETTINGS,
    threadBinding: async (id) => ({ id, projectId: "project-1" }),
    projectDirectory: async () => ({ privacyReady: true, projects: [] }),
    nothingHidden: async () => false,
    onVoiceWork: (listener) => {
      emit = listener;
      return () => {};
    },
    assistantRequest: async (value) => {
      const raw = value as Event;
      if (raw.op === "threads.sendIdentity") return { sendIdentity: { instanceId: "host-1" } };
      if (raw.op === "threads.steer") {
        steers.push(raw);
        return { work: { status: running ? "steered" : "idle" } };
      }
      if (raw.op === "threads.stop") {
        await stop();
        const open = sends.at(-1);
        open?.answer(ending.text, { status: "settled", outcome: ending.outcome });
        return { work: { status: open ? "stopped" : "idle" } };
      }
      return new Promise((resolve, reject) => {
        sends.push({
          raw,
          answer: (text, work, source = { projectIds: [] }) =>
            resolve({ messages: [{ role: "assistant", text, ...source }], ...(work && { work }) }),
          fail: reject,
        });
      });
    },
    ...overrides,
  });
  opened.push(relays);
  let lease = "";
  const start = async (provider: "openai" | "xai" = "openai") => {
    ({ lease } = await relays.start(
      { threadId: "room-1", provider, ...(workEvents ? { workEvents } : {}) },
      device,
    ));
  };
  await start();
  const live = () => connections.at(-1)!;
  const say = (event: Event) => live().socket.send(JSON.stringify(event));
  let response = 0;
  let cursor = 0;
  /** One poll of the phone. It confirms what the last one delivered. */
  const poll = async () => {
    const next = VoiceRelayNextResultSchema.parse(await relays.next({ lease, cursor }, device));
    cursor = next.cursor;
    return next;
  };
  /** The provider's next reply: optional calls, optional words the owner hears. */
  const reply = (
    options: { calls?: [string, Event?][]; words?: string; open?: boolean; ms?: number } = {},
  ) => {
    const id = `response-${++response}`;
    say({ type: "response.created", response: { id } });
    if (options.words) {
      say({
        type: "response.output_audio.delta",
        response_id: id,
        item_id: `item-${id}`,
        content_index: 0,
        delta: encodeRelayPcm(new Int16Array(24 * (options.ms ?? 10))),
      });
      say({
        type: "response.output_audio_transcript.delta",
        response_id: id,
        delta: options.words,
      });
    }
    for (const [index, [name, args = {}]] of (options.calls ?? []).entries())
      say({
        type: "response.function_call_arguments.done",
        response_id: id,
        call_id: `${id}-call-${index}`,
        name,
        arguments: JSON.stringify(args),
      });
    if (!options.open) say({ type: "response.done", response: { id, status: "completed" } });
    return () => say({ type: "response.done", response: { id, status: "completed" } });
  };
  const items = () =>
    live()
      .received.filter((event) => event.type === "conversation.item.create")
      .map((event) => event.item as Event);
  return {
    relays,
    sends,
    steers,
    stop,
    connections,
    start,
    reply,
    say,
    items,
    emit: (event: VoiceWorkEvent) => emit({ threadId: "room-1", event }),
    nothingRuns: () => (running = false),
    endsAs: (text: string, outcome: string) => (ending = { text, outcome }),
    poll,
    /** What the owner says, as the provider writes it down. */
    heard: (transcript: string, more: Event = {}) =>
      say({ type: "conversation.item.input_audio_transcription.completed", transcript, ...more }),
    hangUp: () => relays.end({ lease }, device),
    /** The phone says how much of the reply it has played. */
    played: (playedMs: number, seq: number) =>
      relays.audio({ lease, seq, audio: encodeRelayPcm(new Int16Array(160)), playedMs }, device),
    text: (text: string) => relays.text({ lease, text }, device),
    tap: (stopWork?: boolean, playedMs = 0) =>
      relays.interrupt({ lease, playedMs, ...(stopWork ? { stopWork } : {}) }, device),
    /** One owner utterance as the phone streams it. */
    speak: (speechMs: number, silenceMs: number, seq = { value: 0 }) => {
      const total = ((speechMs + silenceMs) / 1000) * 16000;
      for (let at = 0; at < total; at += 1600) {
        const frame = new Int16Array(1600);
        if (at < (speechMs / 1000) * 16000)
          for (let i = 0; i < 1600; i++)
            frame[i] = Math.round(Math.sin((2 * Math.PI * 200 * (at + i)) / 16000) * 9000);
        relays.audio({ lease, seq: seq.value++, audio: encodeRelayPcm(frame) }, device);
      }
    },
    outputs: () =>
      items()
        .filter((item) => item.type === "function_call_output")
        .map((item) => JSON.parse(String(item.output)) as Event),
    notices: () =>
      items()
        .map((item) => JSON.stringify(item))
        .filter((item) => item.includes("Application notice")),
    creates: () => live().received.filter((event) => event.type === "response.create"),
    events: async () => {
      const next = await relays.next({ lease, cursor: 0 }, device);
      return VoiceRelayNextResultSchema.parse(next).events;
    },
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const ask = (request: string): [string, Event] => ["ask_assistant", { request }];

describe("the phone talker and its running work", () => {
  it("keeps the conversation open while work runs, and tells the result once nobody speaks", async () => {
    const c = await call();
    c.reply({ calls: [ask("Compute it in the calculator")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    // The owner goes on at once: no wait for the answer.
    c.text("How are you?");
    await vi.waitFor(() => expect(c.outputs()).toMatchObject([{ status: "working" }]));
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    const finish = c.reply({ words: "Fine.", open: true });
    c.sends[0]!.answer("56088 is in the calculator.");
    await settle();
    expect(c.notices()).toEqual([]);
    finish();
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).toContain("56088");
    expect(c.creates().at(-1)).toMatchObject({ response: { tool_choice: "none" } });
    c.reply({ words: "It shows 56088." });
    await settle();
    c.text("Thanks");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(3), 3_000);
    expect(c.notices()).toHaveLength(1);
    expect(c.sends).toHaveLength(1);
  });

  it("holds a result back while the owner is speaking", async () => {
    const c = await call();
    c.reply({ calls: [ask("Open the report")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    const seq = { value: 0 };
    c.speak(700, 0, seq);
    c.sends[0]!.answer("The report is open.");
    await vi.waitFor(() => expect(c.outputs()).toHaveLength(1));
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.reply({ words: "It is open." });
    await settle();
    // A second result, now from work nobody waits for.
    c.reply({ calls: [ask("Read it")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(2));
    c.speak(300, 1700, seq);
    await vi.waitFor(() => expect(c.outputs()).toHaveLength(2));
    c.reply({ words: "Yes?" });
    await settle();
    c.speak(700, 0, seq);
    c.sends[1]!.answer("It has three pages.");
    await new Promise((resolve) => setTimeout(resolve, 1_300));
    expect(c.notices()).toEqual([]);
  });

  it("gives newer words to the running work instead of starting a second request", async () => {
    const c = await call();
    c.reply({ calls: [ask("Write hello in Notepad")], words: "One moment." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.text("No, use WordPad");
    await vi.waitFor(() => expect(c.outputs()).toHaveLength(1));
    c.reply({ calls: [ask("No, use WordPad")] });
    await vi.waitFor(() =>
      expect(c.outputs()).toMatchObject([
        { status: "working", taskId: c.sends[0]!.raw.idempotencyKey },
        { status: "steered", taskId: c.sends[0]!.raw.idempotencyKey },
      ]),
    );
    expect(c.steers).toMatchObject([{ threadId: "room-1", text: "No, use WordPad" }]);
    expect(String(c.steers[0]!.idempotencyKey)).toMatch(/^voice-relay:/);
    expect(c.sends).toHaveLength(1);
    // Words that arrive too late were not saved, so they become a request of their own.
    c.nothingRuns();
    c.text("And bold");
    await settle();
    c.reply({ calls: [ask("And bold")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(2));
  });

  it("stops the work by tool, by tap and by the stop word, but not by a reply-only interrupt", async () => {
    const byTool = await call();
    byTool.reply({ calls: [ask("Fill the form")] });
    await vi.waitFor(() => expect(byTool.sends).toHaveLength(1));
    byTool.tap();
    await settle();
    expect(byTool.stop).not.toHaveBeenCalled();
    byTool.text("Stop that");
    await vi.waitFor(() => expect(byTool.outputs()).toHaveLength(1));
    byTool.reply({ calls: [["stop_work"]] });
    await vi.waitFor(() =>
      expect(byTool.outputs()[1]).toEqual({
        status: "uncertain",
        reply: "Stopped. The last action may already have taken effect.",
      }),
    );
    // The tool's output is the only report of the stopped work.
    byTool.reply({ words: "Stopped." });
    await settle();
    expect(byTool.notices()).toEqual([]);

    const byTap = await call();
    byTap.reply({ calls: [ask("Fill the form")] });
    await vi.waitFor(() => expect(byTap.sends).toHaveLength(1));
    byTap.tap(true);
    await vi.waitFor(() => expect(byTap.stop).toHaveBeenCalledTimes(1));

    const byWord = await call();
    byWord.reply({ calls: [ask("Fill the form")] });
    await vi.waitFor(() => expect(byWord.sends).toHaveLength(1));
    byWord.heard("Dur!");
    await vi.waitFor(() => expect(byWord.stop).toHaveBeenCalledTimes(1));
  });

  it("says what a word or a tap stopped only when it was more than a plain stop", async () => {
    const check = async (how: "word" | "tap", text: string, outcome: string, told: boolean) => {
      const c = await call();
      c.reply({ calls: [ask("Send the mail")], words: "On it." });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      c.endsAs(text, outcome);
      if (how === "tap") c.tap(true);
      else c.heard("Stop.");
      await vi.waitFor(() => expect(c.stop).toHaveBeenCalledTimes(1));
      if (told) await vi.waitFor(() => expect(c.notices().join()).toContain(text), 3_000);
      else await new Promise((resolve) => setTimeout(resolve, 1_300));
      expect(c.notices()).toHaveLength(told ? 1 : 0);
    };
    await Promise.all(
      (["word", "tap"] as const).flatMap((how) => [
        check(how, "It may have been sent.", "uncertain", true),
        check(how, "Mail is not connected.", "failed", true),
        check(how, "Stopped.", "stopped", false),
      ]),
    );
  });

  it("says that a stop by tap did not reach the work", async () => {
    const c = await call();
    c.reply({ calls: [ask("Send the mail")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.stop.mockRejectedValueOnce(new Error("offline"));
    c.tap(true);
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).toContain("not confirmed");
  });

  it("is only quiet when the owner says wait, and the work goes on", async () => {
    let skew = 0;
    const c = await call({ now: () => Date.now() + skew });
    c.reply({ calls: [ask("Fill the form")], words: "On it." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.speak(700, 1700);
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.reply({ words: "Sure, I am waiting for you.", open: true });
    await settle();
    c.heard("Bekle.");
    await vi.waitFor(() =>
      expect(c.connections[0]!.received.map(({ type }) => type)).toContain("response.cancel"),
    );
    c.say({ type: "response.done", response: { id: "response-2", status: "cancelled" } });
    expect(c.stop).not.toHaveBeenCalled();
    c.sends[0]!.answer("The form is filled.");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    // The owner asked for quiet a moment ago.
    expect(c.notices()).toEqual([]);
    skew = 10_000;
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).toContain("The form is filled.");
  });

  describe("what the owner heard of a result", () => {
    /** A result whose reply has started to sound on the phone. */
    const telling = async (ms: number, open = false) => {
      let skew = 0;
      const c = await call({ now: () => Date.now() + skew });
      c.reply({ calls: [ask("First")], words: "On it." });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      c.sends[0]!.answer("First result.");
      await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
      c.reply({ words: "First result.", ms, open });
      await settle();
      await c.poll();
      const reconnect = async () => {
        c.connections.at(-1)!.socket.close();
        await vi.waitFor(() => expect(c.relays.activeCount).toBe(0));
        await c.start();
        await new Promise((resolve) => setTimeout(resolve, 300));
        return c.notices().length;
      };
      return { c, reconnect, later: (by: number) => (skew += by) };
    };

    it("tells it again when the phone had only received it", async () => {
      const { reconnect } = await telling(3_000);
      expect(await reconnect()).toBe(1);
    });

    it("believes the phone's report, below and above half a second", async () => {
      const short = await telling(3_000);
      short.c.played(300, 0);
      expect(await short.reconnect()).toBe(1);
      const long = await telling(3_000);
      long.c.played(300, 0);
      long.c.played(700, 1);
      expect(await long.reconnect()).toBe(0);
    });

    it("tells it again after a tap that cut it at its start", async () => {
      const { c } = await telling(3_000);
      c.tap(false, 200);
      await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    });

    it("does not take the end of the reply before it for this one", async () => {
      const c = await call();
      c.reply({ calls: [ask("First")], words: "Let me look.", ms: 2_000 });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      await settle();
      await c.poll();
      c.played(900, 0);
      c.sends[0]!.answer("First result.");
      await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
      c.reply({ words: "First result.", ms: 3_000 });
      await settle();
      await c.poll();
      c.played(1_200, 1);
      c.connections[0]!.socket.close();
      await vi.waitFor(() => expect(c.relays.activeCount).toBe(0));
      await c.start();
      await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    });

    it("goes by the time since the phone took it when it never reports playback", async () => {
      const { c, later, reconnect } = await telling(3_000);
      await Promise.race([c.poll(), settle()]);
      later(800);
      c.text("Thanks");
      await c.poll();
      expect(await reconnect()).toBe(0);
    });
  });

  it("tells a result up to ten minutes after it came, also after the owner hung up", async () => {
    for (const [minutes, notices] of [
      [9, 1],
      [11, 0],
    ] as const) {
      let skew = 0;
      const c = await call({ now: () => Date.now() + skew });
      c.reply({ calls: [ask("Run the tests")], words: "On it." });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      c.hangUp();
      // The work itself may take as long as it needs.
      skew += 20 * 60_000;
      c.sends[0]!.answer("All tests passed.");
      await settle();
      skew += minutes * 60_000;
      await c.start();
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(c.notices()).toHaveLength(notices);
    }
  });

  it("tells a result after a reconnect and never sends its request again", async () => {
    const phone = await call({}, true);
    phone.reply({ calls: [ask("Run the tests")] });
    await vi.waitFor(() => expect(phone.sends).toHaveLength(1));
    phone.emit({
      type: "step",
      taskId: String(phone.sends[0]!.raw.idempotencyKey),
      action: "files.read",
    });
    phone.connections.at(-1)!.socket.close();
    await vi.waitFor(() => expect(phone.relays.activeCount).toBe(0));
    await phone.start();
    // The new call names the work, so the phone shows it and can lose the line once more.
    expect((await phone.events()).filter((event) => event.type === "work")).toMatchObject([
      { phase: "working", step: "files" },
    ]);

    const c = await call();
    c.reply({ calls: [ask("Run the tests")], words: "On it." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.connections[0]!.socket.close();
    await vi.waitFor(() => expect(c.relays.activeCount).toBe(0));
    await c.start();
    const session = c.connections[1]!.received[0]!.session as { instructions: string };
    expect(session.instructions).toContain("already running");
    expect(session.instructions).toContain("Run the tests");
    c.sends[0]!.answer("All tests passed.");
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).toContain("All tests passed.");
    expect(c.sends).toHaveLength(1);
  });

  it("repeats a result whose reply never made a sound", async () => {
    const c = await call();
    c.reply({ calls: [ask("First")], words: "On it." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.sends[0]!.answer("First result.");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.connections[0]!.socket.close();
    await vi.waitFor(() => expect(c.relays.activeCount).toBe(0));
    await c.start();
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
  });

  it("leaves speech alone without a reply, and tells only a phone that asked for it", async () => {
    const c = await call();
    c.speak(700, 1700);
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.reply({ calls: [["stay_silent"]] });
    await vi.waitFor(() => expect(c.outputs()).toEqual([{ status: "ok" }]));
    await settle();
    expect(c.creates()).toHaveLength(1);
    const events = await c.events();
    expect(events.map((event) => event.type)).toContain("left_alone");
    expect(events.filter((event) => event.type === "state").at(-1)).toMatchObject({
      state: "listening",
    });

    const older = await call({}, false);
    older.speak(700, 1700);
    await vi.waitFor(() => expect(older.creates()).toHaveLength(1));
    older.reply({ calls: [["stay_silent"], ask("Work")] });
    await vi.waitFor(() => expect(older.sends).toHaveLength(1));
    const seen = (await older.events()).map((event) => event.type);
    expect(seen).not.toContain("left_alone");
    expect(seen).not.toContain("work");
  });

  it.each(["before", "after", "much later"])(
    "keeps speech that was left alone from the assistant when its words come %s",
    async (when) => {
      const c = await call();
      const words = () => c.heard("The bank code is four two one", { item_id: "speech-1" });
      c.speak(700, 1700);
      await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
      c.say({ type: "input_audio_buffer.committed", item_id: "speech-1" });
      if (when === "before") words();
      c.reply({ calls: [["stay_silent"]] });
      await vi.waitFor(() => expect(c.outputs()).toEqual([{ status: "ok" }]));
      if (when === "after") words();
      await settle();
      c.text("Open the report");
      await vi.waitFor(() => expect(c.creates()).toHaveLength(2));
      if (when === "much later") words();
      await settle();
      c.reply({ calls: [ask("Open the report")] });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      expect((c.sends[0]!.raw.context as Event).dialogue).toEqual([
        { role: "user", text: "Open the report" },
      ]);
    },
  );

  it("never lets silence swallow an answer, a stop or typed words", async () => {
    const question = await call();
    question.reply({ words: "Which project do you mean?" });
    await settle();
    question.speak(700, 1700);
    await vi.waitFor(() => expect(question.creates()).toHaveLength(1));
    question.reply({ calls: [["stay_silent"]] });
    await vi.waitFor(() => expect(question.outputs()).toMatchObject([{ status: "refused" }]));
    await vi.waitFor(() => expect(question.creates()).toHaveLength(2));

    const typed = await call();
    typed.text("Hello");
    await vi.waitFor(() => expect(typed.creates()).toHaveLength(1));
    typed.reply({ calls: [["stay_silent"]] });
    await vi.waitFor(() => expect(typed.outputs()).toMatchObject([{ status: "refused" }]));

    const stop = await call();
    stop.speak(700, 1700);
    await vi.waitFor(() => expect(stop.creates()).toHaveLength(1));
    stop.say({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "Stop.",
    });
    stop.reply({ calls: [["stay_silent"]] });
    await vi.waitFor(() => expect(stop.outputs()).toMatchObject([{ status: "refused" }]));

    const approval = await call();
    approval.reply({ calls: [ask("Send it")] });
    await vi.waitFor(() => expect(approval.sends).toHaveLength(1));
    approval.sends[0]!.answer("Which address?", { status: "settled", outcome: "needs_owner" });
    await vi.waitFor(() => expect(approval.outputs()).toMatchObject([{ status: "needs_owner" }]));
    approval.reply({ calls: [["stay_silent"]] });
    await vi.waitFor(() => expect(approval.outputs()[1]).toMatchObject({ status: "refused" }));
  });

  it("gives the assistant the dialogue, the bound project and the open work as data", async () => {
    const c = await call();
    c.text("Look at the invoice");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.reply({ words: "Which one?" });
    await settle();
    c.text("The last one");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(2));
    c.reply({ calls: [ask("Open the last invoice")] });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    expect(VoiceTurnContextSchema.parse(c.sends[0]!.raw.context)).toEqual({
      surface: "phone",
      dialogue: [
        { role: "user", text: "Look at the invoice" },
        { role: "assistant", text: "Which one?" },
        { role: "user", text: "The last one" },
      ],
      bound: { projectId: "project-1" },
      openWork: [],
    });
  });

  it("reports progress without internal names, and shows it to the phone as a kind of work", async () => {
    let skew = 0;
    const c = await call({ now: () => Date.now() + skew });
    c.reply({ calls: [ask("Find the file")], words: "Looking." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    const taskId = String(c.sends[0]!.raw.idempotencyKey);
    c.text("ok");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    c.reply({ words: "Mm." });
    c.emit({ type: "step", taskId, action: "tools.search" });
    c.emit({ type: "step", taskId, action: "files.search" });
    await settle();
    expect(c.notices()).toEqual([]);
    skew = 8_100;
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).toContain("going through files");
    expect(c.notices()[0]).not.toContain("files.search");
    c.reply({ words: "Still going through your files." });
    skew = 20_000;
    c.emit({ type: "step", taskId, action: "files.read" });
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    // The same kind of step tells the owner nothing new.
    expect(c.notices()).toHaveLength(1);
    expect(await c.events()).toContainEqual(
      expect.objectContaining({ type: "work", phase: "working", step: "files" }),
    );
  });

  it("checks again right before it speaks that the phone may still hear the result", async () => {
    const projects = [{ id: "project-1", registered: true }];
    const c = await call({ projectDirectory: async () => ({ privacyReady: true, projects }) });
    c.reply({ calls: [ask("Status")], words: "One moment." });
    await vi.waitFor(() => expect(c.sends).toHaveLength(1));
    c.text("Go on");
    await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
    const finish = c.reply({ words: "Sure.", open: true });
    c.sends[0]!.answer("Private plan", undefined, { projectIds: ["project-1"] });
    await settle();
    projects.length = 0;
    finish();
    await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
    expect(c.notices()[0]).not.toContain("Private plan");
    expect(c.notices()[0]).toContain("in the conversation");
  });

  describe("a reply that cannot name all its projects", () => {
    const unproven = { unverifiedToolContext: true };
    /** What the voice receives for one quick answer. */
    const told = async (source: Event, overrides: Partial<VoiceRelayDependencies>) => {
      const c = await call(overrides);
      c.reply({ calls: [ask("What did I note?")] });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      c.sends[0]!.answer("Buy milk", { status: "settled", outcome: "completed" }, source);
      await vi.waitFor(() => expect(c.outputs()).toHaveLength(1));
      return JSON.stringify(c.outputs()[0]);
    };

    it("is told while nothing is hidden or locked for this phone", async () => {
      const nothingHidden = vi.fn(async (_context: HostDomainContext) => true);
      expect(await told(unproven, { nothingHidden })).toContain("Buy milk");
      expect(nothingHidden.mock.calls[0]![0].principalId).toBe("device-a");
    });

    it("stays unspoken, with the reason, while one project is hidden", async () => {
      const output = await told(unproven, { nothingHidden: async () => false });
      expect(output).not.toContain("Buy milk");
      expect(output).toContain("in the conversation");
      // The work itself succeeded, so nothing invites a second attempt.
      expect(output).toContain('"completed"');
    });

    it("stays unspoken when the Host cannot say what is hidden, or did not mark the reply", async () => {
      const failed = await told(unproven, {
        nothingHidden: async () => {
          throw new Error("no desktop");
        },
      });
      const noDirectory = await told(unproven, {
        projectDirectory: async () => ({ privacyReady: false, projects: [] }),
        nothingHidden: async () => true,
      });
      const unmarked = await told({}, { nothingHidden: async () => true });
      for (const output of [failed, noDirectory, unmarked]) {
        expect(output).not.toContain("Buy milk");
        expect(output).toContain("in the conversation");
      }
    });

    it("stays unspoken when it touched a project this phone does not see", async () => {
      const output = await told(
        { ...unproven, visibilityProjectIds: ["project-9"] },
        { nothingHidden: async () => true },
      );
      expect(output).not.toContain("Buy milk");
    });

    it("is not told when a project was hidden between the answer and the telling", async () => {
      let open = true;
      const c = await call({ nothingHidden: async () => open });
      c.reply({ calls: [ask("What did I note?")], words: "One moment." });
      await vi.waitFor(() => expect(c.sends).toHaveLength(1));
      c.text("Go on");
      await vi.waitFor(() => expect(c.creates()).toHaveLength(1));
      const finish = c.reply({ words: "Sure.", open: true });
      c.sends[0]!.answer("Buy milk", undefined, unproven);
      await settle();
      open = false;
      finish();
      await vi.waitFor(() => expect(c.notices()).toHaveLength(1), 3_000);
      expect(c.notices()[0]).not.toContain("Buy milk");
      expect(c.notices()[0]).toContain("in the conversation");
    });
  });
});

describe("the phone's pause check", () => {
  const speech = 800;
  /** Longer than the first check point, far shorter than the normal 1.2 s. */
  const shortPause = 400;
  const detector = (overrides: Partial<PauseDetector> = {}) => ({
    start: vi.fn<PauseDetector["start"]>(
      overrides.start ?? (async () => ({ lease: "pause-1", detectOnly: true })),
    ),
    detect: vi.fn<PauseDetector["detect"]>(overrides.detect ?? (async () => ({ complete: true }))),
    keepAlive: vi.fn<PauseDetector["keepAlive"]>(overrides.keepAlive),
    release: vi.fn<PauseDetector["release"]>(overrides.release),
  });
  const commits = (c: Awaited<ReturnType<typeof call>>) =>
    c.connections.at(-1)!.received.filter((event) => event.type === "input_audio_buffer.commit");

  it("ends a finished sentence at a short pause and frees the detector with the call", async () => {
    const pauseDetector = detector();
    const c = await call({ pauseDetector });
    await settle();
    c.speak(speech, shortPause);
    await vi.waitFor(() => expect(commits(c)).toHaveLength(1));
    expect(pauseDetector.release).not.toHaveBeenCalled();
    c.relays.close();
    expect(pauseDetector.release.mock.calls).toEqual([["pause-1"]]);
  });

  it("keeps the normal pause when the sentence is unfinished, unanswered or the check fails", async () => {
    const answers: PauseDetector["detect"][] = [
      async () => ({ complete: false }),
      async () => ({}),
      async () => {
        throw new Error("busy");
      },
    ];
    for (const answer of answers) {
      const pauseDetector = detector({ detect: answer });
      const c = await call({ pauseDetector });
      await settle();
      const seq = { value: 0 };
      c.speak(speech, shortPause, seq);
      await settle();
      expect(pauseDetector.detect).toHaveBeenCalled();
      expect(commits(c)).toHaveLength(0);
      c.speak(0, 1_600, seq);
      await vi.waitFor(() => expect(commits(c)).toHaveLength(1));
    }
  });

  it("goes on without a detector that is refused, missing or lost", async () => {
    const refused = detector({
      start: async () => {
        throw new Error("Voice setup is incomplete");
      },
    });
    // This recognizer has no pause model: nothing stays loaded for the call.
    const missing = detector({ start: async () => ({ lease: "pause-2" }) });
    for (const pauseDetector of [refused, missing]) {
      const c = await call({ pauseDetector });
      await settle();
      c.speak(speech, 1_600);
      await vi.waitFor(() => expect(commits(c)).toHaveLength(1));
      expect(pauseDetector.start).toHaveBeenCalledTimes(1);
      expect(pauseDetector.detect).not.toHaveBeenCalled();
    }
    expect(refused.release).not.toHaveBeenCalled();
    expect(missing.release.mock.calls).toEqual([["pause-2"]]);
  });

  it("starts the call before the detector opens, and frees a lease that opens after the call ended", async () => {
    let open!: (value: { lease: string; detectOnly: boolean }) => void;
    const pauseDetector = detector({
      start: () => new Promise((resolve) => (open = resolve)),
    });
    const c = await call({ pauseDetector });
    c.speak(speech, 1_600);
    await vi.waitFor(() => expect(commits(c)).toHaveLength(1));
    c.relays.close();
    expect(pauseDetector.release).not.toHaveBeenCalled();
    open({ lease: "late", detectOnly: true });
    await vi.waitFor(() => expect(pauseDetector.release.mock.calls).toEqual([["late"]]));
    expect(pauseDetector.detect).not.toHaveBeenCalled();
  });

  it("leaves the pause length the owner chose alone", async () => {
    const pauseDetector = detector();
    await call({
      pauseDetector,
      settings: async () => ({ ...DEFAULT_VOICE_CALL_SETTINGS, turnEndSilence: 2.5 }),
    });
    await settle();
    expect(pauseDetector.start).not.toHaveBeenCalled();
  });

  it("ends with the normal pause for the rest of the call once the computer took the recognizer", async () => {
    let take!: () => void;
    const pauseDetector = detector({
      start: async (taken) => {
        take = taken;
        return { lease: "pause-1", detectOnly: true };
      },
    });
    const c = await call({ pauseDetector });
    await settle();
    take();
    const seq = { value: 0 };
    c.speak(speech, shortPause, seq);
    await settle();
    expect(commits(c)).toHaveLength(0);
    c.speak(0, 1_600, seq);
    await vi.waitFor(() => expect(commits(c)).toHaveLength(1));
    expect(pauseDetector.detect).not.toHaveBeenCalled();
    expect(pauseDetector.start).toHaveBeenCalledTimes(1);
  });

  it("keeps the lease alive, and stops asking once the computer's own voice took it over", async () => {
    vi.useFakeTimers();
    try {
      let lost = false;
      const pauseDetector = detector({
        keepAlive: () => {
          if (lost) throw new Error("Voice connection expired. Start voice again.");
        },
      });
      const changed = vi.fn();
      const lease = new PauseLease(pauseDetector, changed);
      await vi.advanceTimersByTimeAsync(PAUSE_KEEP_ALIVE_MS);
      expect(await lease.check("AAA=")).toBe(true);
      lost = true;
      await vi.advanceTimersByTimeAsync(PAUSE_KEEP_ALIVE_MS * 3);
      expect(pauseDetector.keepAlive).toHaveBeenCalledTimes(2);
      expect(changed.mock.calls).toEqual([[true], [false]]);
      expect(await lease.check("AAA=")).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
