// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { RealtimeVoice, realtimeSession, VOICE_RESPONSE_TIMEOUT_MS } from "./realtimeVoice";
import {
  VOICE_OUTPUT_NOTICES,
  VOICE_OUTPUT_RESUME_MS,
  VOICE_OUTPUT_SWITCH_MS,
} from "./voiceOutputDevice";
import { MICROPHONE_KEPT_NOTICE } from "./microphoneSwap";
import { VOICE_MICROPHONE_STEP_MS } from "./voiceConnectionStep";
import {
  setVoiceApprovalPort,
  VOICE_TOOL_TIMEOUT_MS,
  type VoiceToolWait,
} from "./voiceRuntimeDeadline";
import { stopMicrophone } from "./microphoneAccess";
import { TalkerReply } from "./voiceTalkerReply";
import { voiceRelayInstructions } from "../../../shared/model/voice-realtime/voiceRelay";

const localPreview = vi.hoisted(() => ({
  show: undefined as ((text: string) => void) | undefined,
  detect: vi.fn<() => Promise<boolean | undefined>>(async () => undefined),
  created: vi.fn(),
  next: vi.fn(),
  close: vi.fn(),
}));
vi.mock("./localPreview", () => ({
  LocalPreview: class {
    canDetect = true;
    constructor(...args: unknown[]) {
      localPreview.created(...args);
      queueMicrotask(() => (args[2] as (() => void) | undefined)?.());
    }
    update(_rate: number, _speech: unknown, show: (text: string) => void) {
      localPreview.show = show;
    }
    detect = localPreview.detect;
    next = localPreview.next;
    close = localPreview.close;
  },
}));

const track = { stop: vi.fn(), enabled: true, onended: null as null | (() => void) };
const stream = {
  getTracks: () => [track],
  getAudioTracks: () => [track],
};
const node = () => ({
  connect: vi.fn(),
  disconnect: vi.fn(),
  port: { onmessage: null as unknown },
});
let sockets: Socket[] = [];
let contexts: Context[] = [];
let captures: ReturnType<typeof node>[] = [];
let autoSessionUpdate = true;
let workletGate: Promise<void> | undefined;
class Socket {
  static OPEN = 1;
  readyState = 1;
  bufferedAmount = 0;
  onopen?: () => void;
  onclose?: ((event?: { code: number; wasClean?: boolean }) => void) | null;
  onerror?: (() => void) | null;
  onmessage?: ((message: { data: string }) => void) | null;
  send = vi.fn((raw: string) => {
    const event = JSON.parse(raw);
    if (event.type === "conversation.item.delete")
      this.emit({ type: "conversation.item.deleted", item_id: event.item_id });
  });
  close = vi.fn();
  constructor(
    public url: string,
    public protocols: string[],
  ) {
    sockets.push(this);
    queueMicrotask(() => {
      this.onopen?.();
      // The provider confirms the session; connect resolves on it.
      if (autoSessionUpdate) queueMicrotask(() => this.emit({ type: "session.updated" }));
    });
  }
  emit(event: Record<string, unknown>) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }
  sent() {
    return this.send.mock.calls.map(([data]) => JSON.parse(data as string));
  }
}
class Context {
  sampleRate: number;
  state = "running";
  currentTime = 0;
  destination = {};
  suspend = vi.fn(async () => {
    this.state = "suspended";
  });
  resume = vi.fn(async () => {});
  close = vi.fn(async () => {
    this.state = "closed";
  });
  audioWorklet = {
    addModule: vi.fn(async () => {
      await workletGate;
    }),
  };
  createMediaStreamSource = vi.fn(node);
  addEventListener = vi.fn();
  createAnalyser = vi.fn(node);
  createGain = vi.fn(() => ({ ...node(), gain: { value: 1 } }));
  createBuffer = vi.fn(() => ({ getChannelData: () => new Float32Array(1), duration: 1 / 24000 }));
  createBufferSource = vi.fn(() => ({
    ...node(),
    start: vi.fn(),
    stop: vi.fn(),
    onended: null as null | (() => void),
    buffer: null,
  }));
  constructor(options?: { sampleRate?: number }) {
    this.sampleRate = options?.sampleRate ?? 48000;
    contexts.push(this);
  }
}
function setup() {
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal(
    "AudioWorkletNode",
    class {
      constructor() {
        const capture = node();
        captures.push(capture);
        return capture;
      }
    },
  );
  const getUserMedia = vi.fn(async () => stream);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  return getUserMedia;
}
const callbacks = () => ({
  state: vi.fn(),
  reply: vi.fn(),
  transcript: vi.fn(),
  turnStart: vi.fn(),
  playback: vi.fn(),
  tool: vi.fn(async (): Promise<unknown> => ({ accepted: true })),
  error: vi.fn(),
});
const secret = (provider: "xai" | "openai") => ({
  value: "temporary",
  expires_at: 1,
  model: provider === "xai" ? "grok-voice-latest" : "gpt-realtime-2.1",
  url: `wss://example/${provider}`,
});

function pushFrame(frame: Int16Array) {
  (captures[0].port.onmessage as (event: { data: ArrayBuffer }) => void)({
    data: frame.buffer as ArrayBuffer,
  });
}

it("does not certify retirement until provider socket and audio contexts actually close", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  const audio = Promise.withResolvers<void>();
  let closeEvent: (() => void) | undefined;
  Object.assign(socket, {
    addEventListener: (_name: string, listener: () => void) => {
      closeEvent = listener;
    },
  });
  Object.defineProperty(track, "readyState", { configurable: true, value: "live", writable: true });
  track.stop.mockImplementation(() => {
    Reflect.set(track, "readyState", "ended");
  });
  for (const context of contexts)
    context.close.mockImplementation(async () => {
      await audio.promise;
      context.state = "closed";
    });
  let retired = false;
  const retirement = voice.retire().then(() => {
    retired = true;
  });
  try {
    await Promise.resolve();
    expect(retired).toBe(false);
    socket.readyState = 3;
    closeEvent!();
    await Promise.resolve();
    expect(retired).toBe(false);
    audio.resolve();
    await retirement;
    expect(retired).toBe(true);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalled();
  } finally {
    audio.resolve();
    socket.readyState = 3;
    closeEvent?.();
    await retirement;
    track.stop.mockReset();
    Reflect.deleteProperty(track, "readyState");
  }
});

function candidateInput(socket: Socket, id: string, created = true) {
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  // End-of-turn silence (REALTIME_END_SILENCE) at 1024-sample frames.
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
  socket.emit({ type: "input_audio_buffer.committed", item_id: id });
  if (created)
    socket.emit({
      type: socket.url.endsWith("/xai") ? "conversation.item.added" : "conversation.item.created",
      item: { id, type: "message", role: "user" },
    });
}

function acceptInput(socket: Socket, text: string, id = "input1") {
  candidateInput(socket, id);
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: id,
    transcript: text,
  });
}

it.each(["openai", "xai"] as const)(
  "keeps %s actions in silent mode without false playback receipts",
  async (provider) => {
    setup();
    let mode: "silent" | "auto" = "silent";
    const events = {
      ...callbacks(),
      replyMode: () => mode,
      replyPlayed: vi.fn(),
      replyDisplayed: vi.fn(),
    };
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets.at(-1)!;
    acceptInput(socket, "Raporu aç.");
    const request = () =>
      socket
        .sent()
        .filter((e) => e.type === "response.create")
        .at(-1);
    expect(request()).toEqual(
      provider === "openai"
        ? { type: "response.create", response: { output_modalities: ["text"] } }
        : { type: "response.create" },
    );
    socket.emit({ type: "response.created", response: { id: "tool" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "tool",
      name: "app_context",
      call_id: "read",
      arguments: "{}",
    });
    socket.emit({ type: "response.done", response: { id: "tool", status: "completed" } });
    await vi.waitFor(() =>
      expect(socket.sent().filter((e) => e.type === "response.create")).toHaveLength(2),
    );
    expect(events.tool).toHaveBeenCalledOnce();
    if (provider === "openai") expect(request().response.output_modalities).toEqual(["text"]);
    socket.emit({ type: "response.created", response: { id: "quiet" } });
    socket.emit({
      type:
        provider === "openai" ? "response.output_text.delta" : "response.audio_transcript.delta",
      response_id: "quiet",
      delta: "Açıldı.",
    });
    socket.emit({ type: "response.audio.delta", response_id: "quiet", delta: "AAAAAA==" });
    socket.emit({ type: "response.done", response: { id: "quiet", status: "completed" } });
    expect(events.reply).toHaveBeenCalledWith("Açıldı.", false, "quiet");
    expect(events.replyDisplayed).toHaveBeenCalledWith("quiet");
    expect(events.replyPlayed).not.toHaveBeenCalled();
    expect(events.playback).not.toHaveBeenCalledWith(true);
    mode = "auto";
    acceptInput(socket, "Son toplantıyı özetle.", "next");
    expect(request()).toEqual({ type: "response.create" });
    voice.close();
  },
);

it("semantic VAD binds provider commit to acoustic onset and never manually commits", async () => {
  setup();
  autoSessionUpdate = false;
  const activated = vi.fn();
  let target = "original";
  const events = {
    ...callbacks(),
    captureTurn: () => {
      const captured = target;
      return () => activated(captured);
    },
  };
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  const socket = sockets[0];
  const detection = socket.sent()[0].session.audio.input.turn_detection;
  expect(detection).toEqual({
    type: "semantic_vad",
    eagerness: "auto",
    create_response: false,
    interrupt_response: false,
  });
  socket.emit({
    type: "session.updated",
    session: { audio: { input: { turn_detection: detection } } },
  });
  await connecting;
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  socket.emit({ type: "input_audio_buffer.speech_started", item_id: "semantic-1" });
  target = "later";
  socket.emit({ type: "input_audio_buffer.committed", item_id: "semantic-1" });
  expect(socket.sent().some((event) => event.type === "input_audio_buffer.commit")).toBe(false);
  expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "semantic-1",
    transcript: "Merhaba",
  });
  expect(activated).toHaveBeenCalledExactlyOnceWith("original");
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
  voice.close();
});

it("yields to local speech in semantic mode before the final transcript cancels playback", async () => {
  setup();
  autoSessionUpdate = false;
  const activate = vi.fn();
  const events = { ...callbacks(), captureTurn: () => activate };
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  const socket = sockets[0];
  socket.emit({
    type: "session.updated",
    session: {
      audio: { input: { turn_detection: socket.sent()[0].session.audio.input.turn_detection } },
    },
  });
  await connecting;
  voice.speak("Update");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
  const output = contexts[1];
  const player = output.createBufferSource.mock.results[0].value;
  socket.emit({ type: "input_audio_buffer.speech_started", item_id: "s" });
  expect(output.suspend).not.toHaveBeenCalled();
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  expect(output.suspend).toHaveBeenCalledOnce();
  expect(activate).not.toHaveBeenCalled();
  expect(player.stop).not.toHaveBeenCalled();
  socket.emit({ type: "input_audio_buffer.committed", item_id: "s" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "s",
    transcript: "Şu anki oturumda düzelttir.",
  });
  expect(activate).toHaveBeenCalledOnce();
  expect(player.stop).toHaveBeenCalledOnce();
  expect(socket.sent().filter((event) => event.type === "response.cancel")).toHaveLength(1);
  voice.close();
});

it("reports a speaker it cannot switch to as a notice, not an error", async () => {
  setup();
  localStorage.setItem("bycoda.voice", JSON.stringify({ speakerOutputId: "desk-speaker" }));
  const events = { ...callbacks(), speakerNotice: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  await vi.waitFor(() =>
    expect(events.speakerNotice).toHaveBeenCalledWith(
      VOICE_OUTPUT_NOTICES.unsupported,
      "desk-speaker",
    ),
  );
  expect(events.error).not.toHaveBeenCalled();
  voice.close();
  localStorage.removeItem("bycoda.voice");
});

it("rejects semantic VAD with manual turn mode before opening the microphone", async () => {
  const microphone = setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
    manualTurnEnd: true,
  });
  await expect(voice.connect(secret("openai"))).rejects.toThrow(
    "Semantic VAD requires OpenAI and automatic turn mode.",
  );
  expect(microphone).not.toHaveBeenCalled();
});

it("rejects semantic VAD when the provider does not confirm safe settings", async () => {
  setup();
  autoSessionUpdate = false;
  const voice = new RealtimeVoice("openai", callbacks(), "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  const rejected = expect(connecting).rejects.toThrow(
    "Semantic VAD configuration was not confirmed.",
  );
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  sockets[0].emit({
    type: "session.updated",
    session: {
      audio: {
        input: {
          turn_detection: {
            type: "semantic_vad",
            create_response: true,
            interrupt_response: false,
          },
        },
      },
    },
  });
  await rejected;
  expect(sockets[0].close).toHaveBeenCalledOnce();
});

it("fails closed on a semantic commit with the wrong item identity", async () => {
  setup();
  autoSessionUpdate = false;
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  const socket = sockets[0];
  socket.emit({
    type: "session.updated",
    session: {
      audio: { input: { turn_detection: socket.sent()[0].session.audio.input.turn_detection } },
    },
  });
  await connecting;
  socket.emit({ type: "input_audio_buffer.speech_started", item_id: "first" });
  socket.emit({ type: "input_audio_buffer.committed", item_id: "different" });
  expect(events.error).toHaveBeenCalledWith(
    "Semantic voice commit identity could not be confirmed.",
    true,
    expect.anything(),
  );
  expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
  expect(socket.close).toHaveBeenCalledOnce();
});

it("does not admit provider-only semantic speech without a local onset snapshot", async () => {
  setup();
  autoSessionUpdate = false;
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  const socket = sockets[0];
  socket.emit({
    type: "session.updated",
    session: {
      audio: { input: { turn_detection: socket.sent()[0].session.audio.input.turn_detection } },
    },
  });
  await connecting;
  socket.emit({ type: "input_audio_buffer.speech_started", item_id: "noise" });
  socket.emit({ type: "input_audio_buffer.committed", item_id: "noise" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "noise",
    transcript: "hello",
  });
  expect(events.transcript).not.toHaveBeenCalled();
  expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
  expect(
    socket
      .sent()
      .some((event) => event.type === "conversation.item.delete" && event.item_id === "noise"),
  ).toBe(true);
  voice.close();
});

/** A connected call with semantic turn detection; `activate` records the target of each utterance. */
async function semanticCall() {
  setup();
  autoSessionUpdate = false;
  const activate = vi.fn();
  let target = "first";
  const events = {
    ...callbacks(),
    captureTurn: () => {
      const captured = target;
      return () => activate(captured);
    },
  };
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, "", "auto", {
    experimentalSemanticVad: true,
  });
  const connecting = voice.connect(secret("openai"));
  await vi.waitFor(() => expect(sockets[0]?.sent()).toHaveLength(1));
  const socket = sockets[0];
  socket.emit({
    type: "session.updated",
    session: {
      audio: { input: { turn_detection: socket.sent()[0].session.audio.input.turn_detection } },
    },
  });
  await connecting;
  return {
    voice,
    socket,
    events,
    activate,
    aim: (next: string) => (target = next),
    started: (id: string) =>
      socket.emit({ type: "input_audio_buffer.speech_started", item_id: id }),
    committed: (id: string) => {
      socket.emit({ type: "input_audio_buffer.committed", item_id: id });
      socket.emit({
        type: "conversation.item.created",
        item: { id, type: "message", role: "user" },
      });
    },
    heard: (id: string, transcript: string) =>
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: id,
        transcript,
      }),
    words: () => events.transcript.mock.calls.map(([text]) => text),
    sent: (type: string) => socket.sent().filter((event) => event.type === type),
  };
}

it("keeps the call when the owner speaks again before the previous transcript", async () => {
  const call = await semanticCall();
  speechFrames(9, 0);
  call.started("a");
  call.committed("a");
  speechFrames(0, 30);
  const appended = call.sent("input_audio_buffer.append").length;
  call.aim("second");
  speechFrames(9, 0);
  call.started("b");
  // The second utterance still reaches the provider while the first waits for its transcript.
  expect(call.sent("input_audio_buffer.append").length).toBe(appended + 9);
  speechFrames(0, 30);
  call.committed("b");
  // The short second transcript may arrive first; turns keep their spoken order.
  call.heard("b", "Sekmeyi kapat.");
  call.heard("a", "Raporu aç.");
  await answers();
  expect(call.events.error).not.toHaveBeenCalled();
  expect(call.words()).toEqual(["Raporu aç.", "Sekmeyi kapat."]);
  expect(call.activate.mock.calls).toEqual([["first"], ["second"]]);
  expect(call.sent("response.create")).toHaveLength(1);
  expect(call.sent("input_audio_buffer.commit")).toHaveLength(0);
  call.voice.close();
});

it("accepts a resumed sentence that local speech detection still counts as one", async () => {
  const call = await semanticCall();
  speechFrames(9, 0);
  call.started("a");
  call.committed("a");
  // Speech resumes within the local pause, so no new local onset fires.
  speechFrames(0, 5);
  call.aim("second");
  speechFrames(9, 0);
  call.started("b");
  call.heard("a", "Raporu aç.");
  call.committed("b");
  call.heard("b", "Sonra kapat.");
  await answers();
  expect(call.words()).toEqual(["Raporu aç.", "Sonra kapat."]);
  expect(call.activate.mock.calls).toEqual([["first"], ["second"]]);
  call.voice.close();
});

it("does not admit a later provider-only utterance while an earlier one waits", async () => {
  const call = await semanticCall();
  speechFrames(9, 0);
  call.started("a");
  call.committed("a");
  speechFrames(0, 30);
  call.started("noise");
  call.committed("noise");
  call.heard("noise", "hello");
  call.heard("a", "Raporu aç.");
  await answers();
  await answers();
  expect(call.words()).toEqual(["Raporu aç."]);
  expect(call.sent("conversation.item.delete").map((event) => event.item_id)).toEqual(["noise"]);
  expect(call.sent("response.create")).toHaveLength(1);
  call.voice.close();
});

it("still fails closed on a second semantic utterance before the first is committed", async () => {
  const call = await semanticCall();
  call.started("a");
  call.started("b");
  expect(call.events.error).toHaveBeenCalledWith(
    "Semantic voice input identity could not be confirmed.",
    true,
    expect.anything(),
  );
});

it("holds a long utterance while the owner speaks, up to the joined-turn limit", async () => {
  const call = await semanticCall();
  vi.useFakeTimers();
  speechFrames(9, 0);
  call.started("a");
  for (let second = 0; second < 130; second += 10) {
    await vi.advanceTimersByTimeAsync(10_000);
    speechFrames(9, 0);
  }
  expect(call.events.error).not.toHaveBeenCalled();
  for (let second = 130; second < 190; second += 10) {
    await vi.advanceTimersByTimeAsync(10_000);
    speechFrames(9, 0);
  }
  expect(call.events.error).toHaveBeenCalledExactlyOnceWith(SPEECH_LOST, false, {
    recoverable: true,
    code: "speech-dropped",
    speechLost: true,
  });
  expect(call.socket.close).not.toHaveBeenCalled();
  call.voice.close();
});

it("drops an utterance the provider never ends and takes the next one", async () => {
  const call = await semanticCall();
  vi.useFakeTimers();
  speechFrames(9, 0);
  call.started("a");
  speechFrames(0, 30);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(call.sent("input_audio_buffer.clear")).toHaveLength(1);
  expect(call.events.error).toHaveBeenCalledExactlyOnceWith(SPEECH_LOST, false, {
    recoverable: true,
    code: "speech-dropped",
    speechLost: true,
  });
  // The provider's late answers about it change nothing, and its audio leaves the context.
  call.committed("a");
  call.heard("a", "Eski söz.");
  expect(call.sent("conversation.item.delete").map((event) => event.item_id)).toEqual(["a"]);
  call.aim("second");
  speechFrames(9, 0);
  call.started("b");
  call.committed("b");
  call.heard("b", "Raporu aç.");
  await vi.advanceTimersByTimeAsync(0);
  expect(call.words()).toEqual(["Raporu aç."]);
  expect(call.events.error).toHaveBeenCalledOnce();
  call.voice.close();
});

it("keeps the call when the microphone is muted during a semantic utterance", async () => {
  const call = await semanticCall();
  speechFrames(9, 0);
  call.started("a");
  call.voice.mute(true);
  call.committed("a");
  call.heard("a", "Yarım");
  // Detection of audio sent before the mute may also arrive after it.
  call.started("late");
  call.committed("late");
  call.heard("late", "söz");
  call.voice.mute(false);
  call.aim("second");
  speechFrames(9, 0);
  call.started("b");
  call.committed("b");
  call.heard("b", "Raporu aç.");
  await answers();
  expect(call.events.error).not.toHaveBeenCalled();
  expect(call.words()).toEqual(["Raporu aç."]);
  expect(call.sent("response.create")).toHaveLength(1);
  call.voice.close();
});

it("does not time out an accepted turn while the owner is still speaking the next", async () => {
  const call = await semanticCall();
  vi.useFakeTimers();
  speechFrames(9, 0);
  call.started("a");
  call.committed("a");
  speechFrames(0, 30);
  speechFrames(9, 0);
  call.started("b");
  call.heard("a", "Raporu aç.");
  for (let second = 0; second < 20; second += 5) {
    await vi.advanceTimersByTimeAsync(5_000);
    speechFrames(9, 0);
  }
  expect(call.events.error).not.toHaveBeenCalled();
  expect(call.sent("response.create")).toHaveLength(0);
  call.committed("b");
  call.heard("b", "Sonra kapat.");
  await vi.advanceTimersByTimeAsync(0);
  expect(call.sent("response.create")).toHaveLength(1);
  call.voice.close();
});

it.each(["openai", "xai"] as const)(
  "shows partial words of the pending %s turn only where they stream",
  async (provider) => {
    setup();
    const events = { ...callbacks(), partial: vi.fn() };
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    const delta = (item_id: string, text: string) =>
      socket.emit({
        type: "conversation.item.input_audio_transcription.delta",
        item_id,
        delta: text,
      });
    delta("input1", "early");
    candidateInput(socket, "input1");
    delta("other", "foreign");
    expect(events.partial).not.toHaveBeenCalled();
    delta("input1", "Mer");
    delta("input1", "haba");
    if (provider === "openai")
      expect(events.partial).toHaveBeenLastCalledWith({
        id: "input1",
        source: "microphone",
        text: "Merhaba",
        final: false,
      });
    else expect(events.partial).not.toHaveBeenCalled();
    // Partial words start no turn and no reply.
    expect(events.transcript).not.toHaveBeenCalled();
    expect(events.turnStart).not.toHaveBeenCalled();
    expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "input1",
      transcript: "Merhaba dünya",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Merhaba dünya");
    if (provider === "openai") expect(events.partial).toHaveBeenLastCalledWith(undefined);
    const settled = events.partial.mock.calls.length;
    delta("input1", "late");
    expect(events.partial).toHaveBeenCalledTimes(settled);
    voice.close();
  },
);

it.each(["openai", "xai"] as const)(
  "ends a completed %s command early but waits for the provider before acting",
  async (provider) => {
    const { voice, events, socket } = await localWords(provider);
    try {
      localPreview.detect.mockResolvedValueOnce(true);
      speechFrames(10, 6);
      await Promise.resolve();
      expect(commitsOf(socket)).toHaveLength(1);
      expect(events.tool).not.toHaveBeenCalled();
      expect(socket.sent().some((item) => item.type === "response.create")).toBe(false);
    } finally {
      voice.close();
    }
  },
);

const answers = () => new Promise((resolve) => setTimeout(resolve, 0));

it("asks a cloud turn's pause check again until it has an answer", async () => {
  const { voice, socket } = await localWords("openai");
  try {
    localPreview.detect.mockResolvedValueOnce(undefined).mockResolvedValueOnce(true);
    speechFrames(10, 6);
    await answers();
    expect(commitsOf(socket)).toHaveLength(0);
    speechFrames(0, 7);
    await answers();
    expect(localPreview.detect).toHaveBeenCalledTimes(2);
    expect(commitsOf(socket)).toHaveLength(1);
  } finally {
    voice.close();
  }
});

it("waits longer before ending a cloud turn that sounds mid-thought", async () => {
  const { voice, socket } = await localWords("openai");
  try {
    localPreview.detect.mockResolvedValue(false);
    speechFrames(10, 6);
    await answers();
    // 1.3 s of quiet: past the normal 1.2 s pause.
    speechFrames(0, 24);
    expect(commitsOf(socket)).toHaveLength(0);
    speechFrames(0, 12);
    expect(commitsOf(socket)).toHaveLength(1);
    expect(localPreview.detect).toHaveBeenCalledOnce();
  } finally {
    voice.close();
  }
});

it("honors a fixed pause and falls back to silence when a local decision fails", async () => {
  const { voice, socket } = await localWords("openai");
  try {
    voice.configureConversation({ turnEndSilence: 1.5 });
    speechFrames(10, 10);
    expect(localPreview.detect).not.toHaveBeenCalled();
    voice.configureConversation({ turnEndSilence: undefined });
    localPreview.detect.mockRejectedValueOnce(new Error("busy"));
    speechFrames(5, 6);
    await Promise.resolve();
    expect(localPreview.detect).toHaveBeenCalledOnce();
    expect(commitsOf(socket)).toHaveLength(0);
    speechFrames(0, 25);
    expect(commitsOf(socket)).toHaveLength(1);
  } finally {
    voice.close();
  }
});

it("ignores a late pause decision after more speech or a switch to manual finish", async () => {
  const { voice, socket } = await localWords("openai");
  try {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    localPreview.detect.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    speechFrames(10, 6);
    speechFrames(10, 0);
    first.resolve(true);
    await answers();
    expect(commitsOf(socket)).toHaveLength(0);
    speechFrames(4, 6);
    voice.configureConversation({ manualTurnEnd: true });
    second.resolve(true);
    await Promise.resolve();
    expect(commitsOf(socket)).toHaveLength(0);
    expect(localPreview.detect).toHaveBeenCalledTimes(2);
    voice.finishTurn();
    expect(commitsOf(socket)).toHaveLength(1);
  } finally {
    voice.close();
  }
});

async function localWords(provider: "openai" | "xai") {
  setup();
  localPreview.show = undefined;
  localPreview.detect.mockReset().mockResolvedValue(undefined);
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new RealtimeVoice(provider, events, "en", undefined, undefined, "", "auto", {
    localPreview: { natural: false },
  });
  await voice.connect(secret(provider));
  pushFrame(new Int16Array(1024));
  localPreview.show!("open the");
  return { voice, events, socket: sockets[0], shown: () => events.partial.mock.lastCall?.[0] };
}

it.each(["openai", "xai"] as const)(
  "shows local words during speech and accepts only the %s transcript",
  async (provider) => {
    const { voice, events, socket, shown } = await localWords(provider);
    expect(shown()).toMatchObject({ text: "open the", final: false });
    const { id } = shown();
    // An unrelated provider event does not remove them.
    socket.emit({ type: "rate_limits.updated" });
    expect(shown()).toMatchObject({ id, text: "open the" });
    candidateInput(socket, "input1");
    // The provider's first piece is shorter than the words on screen.
    socket.emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id: "input1",
      delta: "open",
    });
    // Words of the next speech must not replace the turn that waits.
    localPreview.show!("something else");
    expect(shown()).toMatchObject({ id, text: "open the" });
    expect(events.transcript).not.toHaveBeenCalled();
    expect(events.turnStart).not.toHaveBeenCalled();
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "input1",
      transcript: "Open the shop",
    });
    expect(shown()).toBeUndefined();
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Open the shop");
    localPreview.show!("next words");
    expect(shown()).toMatchObject({ text: "next words" });
    expect(shown().id).not.toBe(id);
    localPreview.close.mockClear();
    voice.close();
    expect(shown()).toBeUndefined();
    expect(localPreview.close).toHaveBeenCalledOnce();
  },
);

it("removes local words when muted and when the turn has no words", async () => {
  const { voice, events, socket, shown } = await localWords("xai");
  voice.mute(true);
  expect(shown()).toBeUndefined();
  localPreview.show!("late words");
  expect(shown()).toBeUndefined();
  voice.mute(false);
  localPreview.show!("open the");
  candidateInput(socket, "input1");
  expect(shown()).toMatchObject({ text: "open the" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "input1",
    transcript: "",
  });
  expect(shown()).toBeUndefined();
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it.each(["mute", "failure", "close"] as const)("removes partial words on %s", async (reason) => {
  setup();
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  candidateInput(sockets[0], "input1");
  sockets[0].emit({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "input1",
    delta: "Mer",
  });
  expect(events.partial).toHaveBeenLastCalledWith(expect.objectContaining({ text: "Mer" }));
  if (reason === "mute") voice.mute(true);
  else if (reason === "close") voice.close();
  else
    sockets[0].emit({
      type: "conversation.item.input_audio_transcription.failed",
      item_id: "input1",
    });
  expect(events.partial).toHaveBeenLastCalledWith(undefined);
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("measures accepted transcription without reporting speech contents", async () => {
  setup();
  const events = { ...callbacks(), timing: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Merhaba");
  expect(events.timing).toHaveBeenCalledWith({
    stage: "accepted_transcription",
    durationMs: expect.any(Number),
  });
  expect(Object.keys(events.timing.mock.calls[0][0]).sort()).toEqual(["durationMs", "stage"]);
  voice.close();
});

it.each(["present_choices", "give_jobs"])(
  "keeps explicit %s owner waits live after the tool deadline",
  async (name) => {
    vi.useFakeTimers();
    let answer!: (value: unknown) => void;
    const events = {
      ...callbacks(),
      tool: vi.fn((_name: string, _args: Record<string, unknown>, wait?: VoiceToolWait) => {
        wait?.waitForOwner();
        return new Promise((resolve) => {
          answer = resolve;
        });
      }),
    };
    const voice = await connectedWithFakeTimers(events),
      socket = sockets[0];
    acceptInput(socket, "Seçenekleri göster");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "human",
      name,
      arguments: "{}",
    });
    socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
    await vi.advanceTimersByTimeAsync(VOICE_TOOL_TIMEOUT_MS * 2);
    expect(socket.sent().some((event) => event.item?.type === "function_call_output")).toBe(false);
    answer({ kind: "answered" });
    await vi.advanceTimersByTimeAsync(0);
    expect(
      socket.sent().filter((event) => event.item?.type === "function_call_output"),
    ).toHaveLength(1);
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
    voice.close();
  },
);

it("says once that a tool waits for approval, and drops the line if the answer came first", async () => {
  vi.useFakeTimers();
  const listeners = new Set<() => void>();
  let pending = "";
  setVoiceApprovalPort({
    pending: (id) => id === pending,
    subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
  });
  const show = (id: string) => {
    pending = id;
    for (const listener of listeners) listener();
  };
  try {
    let answer!: (value: unknown) => void;
    const events = {
      ...callbacks(),
      tool: vi.fn(() => new Promise<unknown>((resolve) => (answer = resolve))),
    };
    const voice = await connectedWithFakeTimers(events),
      socket = sockets[0];
    const notices = () =>
      socket
        .sent()
        .filter((event) => JSON.stringify(event).includes("waits for the owner's approval"));
    const call = (response: string, requestId: string) => {
      socket.emit({ type: "response.created", response: { id: response } });
      socket.emit({
        type: "response.function_call_arguments.done",
        response_id: response,
        call_id: requestId,
        name: "app_tool_call",
        arguments: JSON.stringify({ requestId, action: "mail.send", input: {} }),
      });
    };
    acceptInput(socket, "Gönder");
    call("r1", "mail-1");
    // The reply is still running, so the line waits; the answer then makes it untrue.
    show("mail-1");
    expect(notices()).toHaveLength(0);
    answer({ status: "done" });
    await vi.advanceTimersByTimeAsync(0);
    show("");
    socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
    await vi.advanceTimersByTimeAsync(0);
    expect(notices()).toHaveLength(0);
    call("r2", "mail-2");
    socket.emit({ type: "response.done", response: { id: "r2", output: [] } });
    show("mail-2");
    show("mail-2");
    await vi.advanceTimersByTimeAsync(VOICE_TOOL_TIMEOUT_MS * 2);
    expect(notices()).toHaveLength(1);
    voice.close();
  } finally {
    setVoiceApprovalPort(undefined);
  }
});

it("does not suspend an ordinary tool deadline even if its handler requests owner waiting", async () => {
  vi.useFakeTimers();
  const events = {
    ...callbacks(),
    tool: vi.fn((_name: string, _args: Record<string, unknown>, wait?: VoiceToolWait) => {
      expect(wait).toBeUndefined();
      return new Promise(() => {});
    }),
  };
  const voice = await connectedWithFakeTimers(events),
    socket = sockets[0];
  acceptInput(socket, "Oturumları bul");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "tool",
    name: "app_tool_call",
    arguments: "{}",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  await vi.advanceTimersByTimeAsync(VOICE_TOOL_TIMEOUT_MS);
  expect(socket.sent().filter((event) => event.item?.type === "function_call_output")).toHaveLength(
    1,
  );
  voice.close();
});

it.each(["openai", "xai"] as const)(
  "%s push-to-talk preserves delayed accepted input after release without reopening the mic",
  async (provider) => {
    const getUserMedia = setup(),
      events = callbacks(),
      voice = new RealtimeVoice(provider, events, "tr");
    expect(voice.beginPushToTalk()).toBe(false);
    await voice.connect(secret(provider));
    voice.mute(true);
    expect(voice.beginPushToTalk()).toBe(true);
    const speech = Int16Array.from({ length: 1024 }, (_, i) =>
      Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
    );
    for (let i = 0; i < 9; i++) pushFrame(speech);
    for (let i = 0; i < 40; i++) pushFrame(new Int16Array(1024));
    const socket = sockets[0];
    expect(
      socket.sent().filter((event) => event.type === "input_audio_buffer.commit"),
    ).toHaveLength(0);
    voice.endPushToTalk();
    expect(
      socket.sent().filter((event) => event.type === "input_audio_buffer.commit"),
    ).toHaveLength(1);
    expect(track.enabled).toBe(false);
    expect(voice.level.current).toBe(0);
    expect(voice.beginPushToTalk()).toBe(true);
    voice.endPushToTalk();
    socket.emit({ type: "input_audio_buffer.committed", item_id: "ptt" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "ptt",
      transcript: "Merhaba",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Merhaba");
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    expect(getUserMedia).toHaveBeenCalledOnce();
    voice.close();
    expect(voice.beginPushToTalk()).toBe(false);
  },
);

it("explicit mute cancels push-to-talk input awaiting provider transcription", async () => {
  setup();
  const events = callbacks(),
    voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  voice.mute(true);
  voice.beginPushToTalk();
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  voice.endPushToTalk();
  voice.mute(true);
  sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "ptt" });
  sockets[0].emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "ptt",
    transcript: "Merhaba",
  });
  expect(events.transcript).not.toHaveBeenCalled();
  expect(sockets[0].sent().filter((event) => event.type === "response.create")).toHaveLength(0);
  voice.close();
});

it.each(["openai", "xai"] as const)(
  "%s releases a rejected response.create so the next owner turn can respond",
  async (provider) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    acceptInput(socket, "Merhaba");
    socket.emit({
      type: "error",
      error: { code: "invalid_request", message: "Response rejected" },
    });
    expect(events.state).toHaveBeenLastCalledWith("listening");
    socket.emit({ type: "response.created", response: { id: "late-rejected" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "late-rejected",
      call_id: "late",
      name: "submit_work",
      arguments: "{}",
    });
    expect(events.tool).not.toHaveBeenCalled();
    acceptInput(socket, "Şimdi konuş", "input2");
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
    voice.close();
  },
);

it("does not mark a dropped response request as running", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  sockets[0].readyState = 3;
  voice.speak("Status");
  expect(voice.canRotate).toBe(true);
  voice.close();
});

it("closes an idle response but keeps a long streaming reply alive", async () => {
  vi.useFakeTimers();
  const events = callbacks(),
    voice = await connectedWithFakeTimers(events),
    socket = sockets[0];
  acceptInput(socket, "Merhaba");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  await vi.advanceTimersByTimeAsync(VOICE_RESPONSE_TIMEOUT_MS - 1);
  socket.emit({ type: "response.audio_transcript.delta", response_id: "r1", delta: "Hello" });
  await vi.advanceTimersByTimeAsync(VOICE_RESPONSE_TIMEOUT_MS - 1);
  expect(socket.close).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(socket.close).toHaveBeenCalledOnce();
  expect(events.error).toHaveBeenCalledWith(
    expect.stringContaining("timed out"),
    true,
    expect.anything(),
  );
  voice.close();
  expect(socket.close).toHaveBeenCalledOnce();
});

it.each(["timeout", "sync"])(
  "releases a %s tool failure, reports uncertainty and never delivers a late duplicate",
  async (failure) => {
    vi.useFakeTimers();
    let finish!: (output: unknown) => void;
    const events = callbacks();
    events.tool.mockImplementation(() => {
      if (failure === "sync") throw new Error("sync failure");
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    const voice = await connectedWithFakeTimers(events),
      socket = sockets[0];
    acceptInput(socket, "İşi başlat");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "c1",
      name: "app_tool_call",
      arguments: '{"requestId":"stable-1"}',
    });
    socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
    await vi.advanceTimersByTimeAsync(VOICE_TOOL_TIMEOUT_MS);
    const outputs = () =>
      socket.sent().filter((event) => event.item?.type === "function_call_output");
    expect(outputs()).toHaveLength(1);
    expect(JSON.parse(outputs()[0].item.output)).toMatchObject({
      status: "uncertain",
      requestId: "stable-1",
    });
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
    finish?.({ accepted: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(outputs()).toHaveLength(1);
    expect(events.tool).toHaveBeenCalledOnce();
    voice.close();
  },
);

it("reports a Host failure that changed nothing as failed with its code, not uncertain", async () => {
  vi.useFakeTimers();
  const events = callbacks();
  events.tool.mockRejectedValue(
    new Error("Host rejected request: [DESKTOP_RELAY_TIMEOUT] Desktop relay timed out."),
  );
  const voice = await connectedWithFakeTimers(events),
    socket = sockets[0];
  acceptInput(socket, "Notlari listele");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: '{"requestId":"read-1"}',
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  await vi.advanceTimersByTimeAsync(0);
  const output = socket.sent().find((event) => event.item?.type === "function_call_output");
  expect(JSON.parse(output.item.output)).toMatchObject({
    status: "failed",
    code: "DESKTOP_RELAY_TIMEOUT",
    requestId: "read-1",
    error: "Desktop relay timed out.",
  });
  voice.close();
});

it("keeps an effect failure that only mentions a code mid-text uncertain", async () => {
  vi.useFakeTimers();
  const events = callbacks();
  events.tool.mockRejectedValue(new Error("Host said [DESKTOP_RELAY_TIMEOUT] while writing."));
  const voice = await connectedWithFakeTimers(events),
    socket = sockets[0];
  acceptInput(socket, "Dosyayi yaz");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: '{"requestId":"write-1"}',
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  await vi.advanceTimersByTimeAsync(0);
  const output = socket.sent().find((event) => event.item?.type === "function_call_output");
  const parsed = JSON.parse(output.item.output);
  expect(parsed.status).toBe("uncertain");
  expect(parsed.code).toBeUndefined();
  voice.close();
});

it("bounds large tool output and restores listening after a suppressed tool", async () => {
  vi.useFakeTimers();
  const events = callbacks();
  events.tool.mockResolvedValue({ sessions: "record ".repeat(20_000) });
  const voice = await connectedWithFakeTimers(events),
    socket = sockets[0];
  acceptInput(socket, "Oturumları bul");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: "{}",
  });
  voice.pause();
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  await vi.advanceTimersByTimeAsync(0);
  const output = socket.sent().find((event) => event.item?.type === "function_call_output")
    .item.output;
  expect(output.length).toBeLessThan(48_000);
  expect(JSON.parse(output)).toMatchObject({ truncated: true });
  expect(events.state).toHaveBeenLastCalledWith("listening");
  voice.close();
});

it("mutes the output gain without stopping playback or microphone capture", async () => {
  setup();
  const events = callbacks(),
    voice = new RealtimeVoice("openai", events, "tr");
  voice.setOutputMuted(true);
  await voice.connect(secret("openai"));
  expect(contexts[1].resume).toHaveBeenCalledOnce();
  const gain = contexts[1].createGain.mock.results[0].value;
  expect(gain.gain.value).toBe(0);
  acceptInput(sockets[0], "Merhaba");
  sockets[0].emit({ type: "response.created", response: { id: "r1" } });
  sockets[0].emit({ type: "response.audio.delta", response_id: "r1", delta: btoa("\0\0") });
  const player = contexts[1].createBufferSource.mock.results[0].value;
  expect(player.connect).toHaveBeenCalledWith(gain);
  expect(events.playback).toHaveBeenLastCalledWith(true);
  voice.setOutputMuted(false);
  expect(gain.gain.value).toBe(1);
  expect(player.stop).not.toHaveBeenCalled();
  expect(track.enabled).toBe(true);
  voice.close();
});

it("retries declined rotation only when idle", async () => {
  vi.useFakeTimers();
  const rotate = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  const events = { ...callbacks(), rotate };
  const voice = await connectedWithFakeTimers(events);
  await vi.advanceTimersByTimeAsync(55 * 60_000);
  expect(rotate).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(rotate).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(rotate).toHaveBeenCalledTimes(2);
  voice.close();
});

it.each(["xai", "openai"] as const)(
  "%s does not delete a startup ambient candidate before the provider confirms the committed item actually exists",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      const id = "86671bb0-3d26-4947-a776-7403517bc7a3";
      let exists = false;
      socket.send.mockImplementation((raw: string) => {
        const event = JSON.parse(raw);
        if (event.type === "conversation.item.delete")
          queueMicrotask(() => {
            if (!exists)
              socket.emit({
                type: "error",
                error: { code: "item_not_found", message: `Item not found: ${id}` },
              });
            else {
              exists = false;
              socket.emit({ type: "conversation.item.deleted", item_id: id });
            }
          });
      });
      candidateInput(socket, id, false);
      await vi.advanceTimersByTimeAsync(15001);
      expect(events.transcript).not.toHaveBeenCalled();
      expect(events.tool).not.toHaveBeenCalled();
      expect(events.error).not.toHaveBeenCalled();
      expect(
        socket.sent().filter((event) => event.type === "conversation.item.delete"),
      ).toHaveLength(0);
      socket.emit({ type: "conversation.item.added", item: { id: "unrelated-created-item" } });
      expect(
        socket.sent().filter((event) => event.type === "conversation.item.delete"),
      ).toHaveLength(0);
      exists = true;
      socket.emit({
        type: provider === "xai" ? "conversation.item.added" : "conversation.item.created",
        item: { id, type: "message", role: "user" },
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(socket.sent().filter((event) => event.type === "conversation.item.delete")).toEqual([
        { type: "conversation.item.delete", item_id: id },
      ]);
      expect(events.error).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);
it.each(["xai", "openai"] as const)(
  "%s holds new responses and candidate uploads until rejected input deletion is acknowledged",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      socket.send.mockImplementation(() => {});
      candidateInput(socket, "rejected");
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "rejected",
        transcript: "",
      });
      voice.speak("An existing job finished");
      candidateAudio();
      expect(
        socket.sent().filter((event) => event.type === "input_audio_buffer.commit"),
      ).toHaveLength(1);
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
      socket.emit({ type: "conversation.item.deleted", item_id: "different-item" });
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
      socket.emit({ type: "conversation.item.deleted", item_id: "rejected" });
      expect(
        socket.sent().filter((event) => event.type === "input_audio_buffer.commit"),
      ).toHaveLength(2);
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
      socket.emit({ type: "input_audio_buffer.committed", item_id: "real" });
      socket.emit({ type: "conversation.item.created", item: { id: "real" } });
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "real",
        transcript: "Continue my full request",
      });
      expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Continue my full request");
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
      expect(events.tool).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s gives an actually sent delete its full cleanup ACK lifetime",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      const inserted = new Set<string>();
      socket.send.mockImplementation((raw: string) => {
        const event = JSON.parse(raw);
        if (event.type !== "conversation.item.delete") return;
        expect(inserted.has(event.item_id)).toBe(true);
        setTimeout(() => {
          inserted.delete(event.item_id);
          socket.emit({ type: "conversation.item.deleted", item_id: event.item_id });
        }, 200);
      });
      candidateInput(socket, "delayed-insertion", false);
      // No transcript: the ASR deadline moves this acknowledged commit into cleanup.
      await vi.advanceTimersByTimeAsync(15_000);
      await vi.advanceTimersByTimeAsync(14_900);
      expect(socket.sent().filter((event) => event.type === "conversation.item.delete")).toEqual(
        [],
      );
      inserted.add("delayed-insertion");
      socket.emit({
        type: provider === "xai" ? "conversation.item.added" : "conversation.item.created",
        item: { id: "delayed-insertion", type: "message", role: "user" },
      });
      await vi.advanceTimersByTimeAsync(200);
      expect(events.error).not.toHaveBeenCalled();
      expect(socket.close).not.toHaveBeenCalled();
      expect(inserted.size).toBe(0);
      acceptInput(socket, "Keep my complete request", "next-accepted");
      expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Keep my complete request");
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
      expect(events.tool).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s cleans an empty final ASR item without requiring a separate added notification",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      const history = new Set(["empty-asr"]);
      socket.send.mockImplementation((raw: string) => {
        const event = JSON.parse(raw);
        if (event.type !== "conversation.item.delete") return;
        expect(history.delete(event.item_id)).toBe(true);
        queueMicrotask(() =>
          socket.emit({ type: "conversation.item.deleted", item_id: event.item_id }),
        );
      });
      candidateInput(socket, "empty-asr", false);
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "empty-asr",
        transcript: "",
      });
      expect(socket.sent().filter((event) => event.type === "conversation.item.delete")).toEqual([
        { type: "conversation.item.delete", item_id: "empty-asr" },
      ]);
      expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(30_001);
      expect(events.error).not.toHaveBeenCalled();
      acceptInput(socket, "Continue the complete request", "real-words");
      expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Continue the complete request");
      expect(events.tool).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s preserves a late genuine transcript before any deletion was sent",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const activate = vi.fn(),
        events = { ...callbacks(), captureTurn: () => activate };
      const voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      socket.send.mockImplementation(() => {});
      candidateInput(socket, "late-words", false);
      await vi.advanceTimersByTimeAsync(20_000);
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "late-words",
        transcript: "Keep every part of my original request",
      });
      expect(activate).toHaveBeenCalledOnce();
      expect(events.transcript).toHaveBeenCalledExactlyOnceWith(
        "Keep every part of my original request",
      );
      expect(events.turnStart).toHaveBeenCalledExactlyOnceWith(
        "Keep every part of my original request",
      );
      expect(socket.sent().some((event) => event.type === "conversation.item.delete")).toBe(false);
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
      socket.emit({ type: "response.created", response: { id: "r1" } });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(events.error).not.toHaveBeenCalled();
      expect(events.tool).not.toHaveBeenCalled();
      // The restore re-armed a fresh deadline and the accepted transcript cleared it.
      const timers = vi.getTimerCount();
      voice.close();
      expect(vi.getTimerCount()).toBeLessThanOrEqual(timers);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s does not treat a cleared buffer or a foreign ASR item as deletion proof",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      socket.send.mockImplementation(() => {});
      candidateInput(socket, "unknown-history", false);
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "foreign",
        transcript: "Unrelated words",
      });
      socket.emit({ type: "input_audio_buffer.cleared" });
      await vi.advanceTimersByTimeAsync(15_001);
      voice.speak("Pending application status");
      candidateAudio();
      expect(
        socket
          .sent()
          .some(
            (event) =>
              event.type === "conversation.item.delete" || event.type === "response.create",
          ),
      ).toBe(false);
      expect(
        socket.sent().filter((event) => event.type === "input_audio_buffer.commit"),
      ).toHaveLength(1);
      events.error.mockImplementation(() => {
        expect(socket.close).toHaveBeenCalledOnce();
        expect(track.stop).toHaveBeenCalledOnce();
      });
      await vi.advanceTimersByTimeAsync(15_000);
      expect(events.error).toHaveBeenCalledExactlyOnceWith(
        "Voice input cleanup was not confirmed. Start voice again.",
        true,
        { recoverable: true, code: "input_cleanup_unconfirmed", speechLost: true },
      );
      socket.emit({ type: "conversation.item.added", item: { id: "unknown-history" } });
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "unknown-history",
        transcript: "Stale closed-socket words",
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(events.transcript).not.toHaveBeenCalled();
      expect(events.tool).not.toHaveBeenCalled();
      expect(sockets).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s retains known pending-item insertion across unrelated conversation history",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      candidateInput(socket, "pending-noise");
      for (let index = 0; index < 70; index++)
        socket.emit({
          type: "conversation.item.added",
          item: { id: `unrelated-${index}`, role: "assistant" },
        });
      await vi.advanceTimersByTimeAsync(15_001);
      expect(socket.sent().filter((event) => event.type === "conversation.item.delete")).toEqual([
        { type: "conversation.item.delete", item_id: "pending-noise" },
      ]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(events.error).not.toHaveBeenCalled();
      expect(events.transcript).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each(["xai", "openai"] as const)(
  "%s never restores a timed-out utterance across an owner mute epoch",
  async (provider) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      candidateInput(socket, "old-epoch", false);
      await vi.advanceTimersByTimeAsync(20_000);
      voice.mute(true);
      voice.mute(false);
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "old-epoch",
        transcript: "Cancelled words",
      });
      expect(events.transcript).not.toHaveBeenCalled();
      expect(events.turnStart).not.toHaveBeenCalled();
      expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);
      acceptInput(socket, "Current owner request", "current-epoch");
      expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Current owner request");
      expect(events.error).not.toHaveBeenCalled();
      voice.close();
    } finally {
      vi.useRealTimers();
    }
  },
);

it.each([
  ["xai", "expire"],
  ["xai", "close"],
  ["openai", "expire"],
  ["openai", "close"],
] as const)(
  "%s bounds unresolved input cleanup and preserves explicit %s without silently replying",
  async (provider, outcome) => {
    vi.useFakeTimers();
    try {
      const events = callbacks(),
        voice = await connectedWithFakeTimers(events, provider),
        socket = sockets[0];
      socket.send.mockImplementation(() => {});
      candidateInput(socket, "uncertain");
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "uncertain",
        transcript: "",
      });
      voice.speak("Pending status");
      if (outcome === "close") voice.close();
      await vi.advanceTimersByTimeAsync(15001);
      if (outcome === "expire")
        expect(events.error).toHaveBeenCalledExactlyOnceWith(
          "Voice input cleanup was not confirmed. Start voice again.",
          true,
          { recoverable: true, code: "input_cleanup_unconfirmed" },
        );
      else expect(events.error).not.toHaveBeenCalled();
      expect(socket.close).toHaveBeenCalledOnce();
      expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
      expect(track.stop).toHaveBeenCalledOnce();
      const sent = socket.sent().length;
      await vi.advanceTimersByTimeAsync(30000);
      expect(socket.sent()).toHaveLength(sent);
      expect(sockets).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("does not re-delete an input already removed by the provider, or hide unrelated provider item errors", async () => {
  setup();
  const events = callbacks(),
    voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets[0];
  candidateInput(socket, "provider-removed", false);
  socket.emit({ type: "conversation.item.deleted", item_id: "provider-removed" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "provider-removed",
    transcript: "",
  });
  expect(socket.sent().filter((event) => event.type === "conversation.item.delete")).toHaveLength(
    0,
  );
  socket.emit({
    type: "error",
    error: { code: "item_not_found", message: "Item not found: foreign-provider-item" },
  });
  expect(events.error).toHaveBeenCalledExactlyOnceWith(
    "Item not found: foreign-provider-item",
    false,
    { recoverable: true, code: "item_not_found" },
  );
  voice.close();
});

it("does not commit manual audio across a long pause until Finish turn", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr", undefined, undefined, undefined, "auto", {
    manualTurnEnd: true,
  });
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  const speech = Int16Array.from({ length: 1024 }, (_, index) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * index) / 24000)),
  );
  for (let n = 0; n < 9; n++) pushFrame(speech);
  for (let n = 0; n < 1000; n++) pushFrame(new Int16Array(1024));
  expect(socket.sent().some((event) => event.type === "input_audio_buffer.commit")).toBe(false);
  voice.finishTurn();
  expect(socket.sent().some((event) => event.type === "input_audio_buffer.commit")).toBe(true);
  voice.close();
});

it("switches an active cloud utterance to manual completion before its automatic endpoint without losing its capture", async () => {
  setup();
  const events = callbacks(),
    activate = vi.fn(),
    captureTurn = vi.fn(() => activate);
  const voice = new RealtimeVoice("openai", { ...events, captureTurn }, "tr");
  await voice.connect(secret("openai"));
  const speech = Int16Array.from({ length: 1024 }, (_, index) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * index) / 24000)),
  );
  for (let n = 0; n < 9; n++) pushFrame(speech);
  for (let n = 0; n < 10; n++) pushFrame(new Int16Array(1024));
  voice.configureConversation({ manualTurnEnd: true });
  for (let n = 0; n < 1000; n++) pushFrame(new Int16Array(1024));
  expect(sockets[0].sent().some((event) => event.type === "input_audio_buffer.commit")).toBe(false);
  expect(events.transcript).not.toHaveBeenCalled();
  expect(activate).not.toHaveBeenCalled();
  for (let n = 0; n < 9; n++) pushFrame(speech);
  voice.finishTurn();
  expect(
    sockets[0].sent().filter((event) => event.type === "input_audio_buffer.commit"),
  ).toHaveLength(1);
  sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "complete-request" });
  sockets[0].emit({ type: "conversation.item.created", item: { id: "complete-request" } });
  sockets[0].emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "complete-request",
    transcript: "The entire request after my thinking pause",
  });
  expect(captureTurn).toHaveBeenCalledOnce();
  expect(activate).toHaveBeenCalledOnce();
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith(
    "The entire request after my thinking pause",
  );
  voice.close();
});
it.each(["openai", "xai"] as const)(
  "keeps %s live previews display-only, including before manual Finish and after mute",
  async (provider) => {
    setup();
    const activate = vi.fn();
    const events = { ...callbacks(), partial: vi.fn(), captureTurn: () => activate };
    const voice = new RealtimeVoice(provider, events, "en", undefined, undefined, "", "auto", {
      localPreview: { natural: false },
    });
    await voice.connect(secret(provider));
    speechFrames(10, 0);
    localPreview.show!("open Calendar and");
    expect(events.partial).toHaveBeenCalledWith(
      expect.objectContaining({ text: "open Calendar and" }),
    );
    expect(activate).not.toHaveBeenCalled();
    voice.configureConversation({ manualTurnEnd: true });
    voice.mute(true);
    localPreview.show!("open Calendar and check");
    expect(events.partial).toHaveBeenLastCalledWith(undefined);
    expect(activate).not.toHaveBeenCalled();
    expect(events.tool).not.toHaveBeenCalled();
    voice.close();
  },
);

it("binds OpenAI deltas only to their committed item and never acts on partials", async () => {
  setup();
  const activate = vi.fn();
  const events = {
    ...callbacks(),
    partial: vi.fn(),
    captureTurn: () => activate,
    interceptTranscript: vi.fn(() => true),
    consumeOwnerTranscript: vi.fn(),
  };
  const voice = new RealtimeVoice("openai", events, "en");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  candidateInput(socket, "committed");
  const delta = (item_id: string, text: string) =>
    socket.emit({
      type: "conversation.item.input_audio_transcription.delta",
      item_id,
      delta: text,
    });
  delta("other", "open Calendar and");
  expect(events.partial).not.toHaveBeenCalled();
  delta("committed", "open Calendar and");
  delta("committed", " read");
  expect(events.partial).toHaveBeenLastCalledWith(
    expect.objectContaining({ id: "committed", text: "open Calendar and read" }),
  );
  expect(events.tool).not.toHaveBeenCalled();
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "committed",
    transcript: "tamam",
  });
  expect(activate).not.toHaveBeenCalled();
  expect(events.consumeOwnerTranscript).not.toHaveBeenCalled();
  voice.close();
});

it("consumes a proven owner correction after transcript activation without creating a model response", async () => {
  setup();
  const consumeOwnerTranscript = vi.fn(() => true),
    activate = vi.fn();
  const events = { ...callbacks(), consumeOwnerTranscript, captureTurn: () => activate };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  acceptInput(sockets[0], "Sözümü kesme");
  expect(activate).toHaveBeenCalledOnce();
  expect(events.transcript).toHaveBeenCalledWith("Sözümü kesme");
  expect(consumeOwnerTranscript).toHaveBeenCalledWith("Sözümü kesme");
  expect(sockets[0].sent().some((event) => event.type === "response.create")).toBe(false);
  voice.close();
});
afterEach(() => {
  stopMicrophone(stream as unknown as MediaStream);
  autoSessionUpdate = true;
  workletGate = undefined;
  sockets = [];
  contexts = [];
  captures = [];
  track.enabled = true;
  track.onended = null;
  track.stop.mockClear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each(["openai", "xai"] as const)(
  "withholds %s summary and recent seeds when privacy changes before the provider ACK",
  async (provider) => {
    const microphone = setup(),
      events = callbacks();
    autoSessionUpdate = false;
    let visible = true;
    const voice = new RealtimeVoice(provider, events, "tr");
    const connecting = voice.connect(secret(provider), [{ role: "user", text: "PRIVATE RECENT" }], {
      microphone: false,
      summary: "PRIVATE SUMMARY",
      disclosureCurrent: () => visible,
    });
    const rejected = expect(connecting).rejects.toThrow("Voice connection closed.");
    await Promise.resolve();
    await vi.waitFor(() =>
      expect(sockets[0]?.sent().map((event) => event.type)).toEqual(["session.update"]),
    );
    visible = false;
    sockets[0].emit({ type: "session.updated" });
    await rejected;
    expect(sockets[0].sent().some((event) => event.type === "conversation.item.create")).toBe(
      false,
    );
    expect(sockets[0].close).toHaveBeenCalledOnce();
    expect(microphone).not.toHaveBeenCalled();
    expect(events.error).not.toHaveBeenCalled();
    expect(events.tool).not.toHaveBeenCalled();
  },
);

it.each(["microphone", "worklet"] as const)(
  "closes capture when privacy changes during the awaited %s setup",
  async (stage) => {
    const microphone = setup();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    if (stage === "microphone")
      microphone.mockImplementationOnce(async () => {
        await held;
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      });
    else workletGate = held;
    let visible = true;
    const events = callbacks(),
      voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"), [{ role: "user", text: "PRIVATE" }], {
      disclosureCurrent: () => visible,
    });
    const rejected = expect(connecting).rejects.toThrow("Voice connection closed.");
    if (stage === "worklet")
      await vi.waitFor(() => expect(contexts[0]?.audioWorklet.addModule).toHaveBeenCalledOnce());
    visible = false;
    release();
    await rejected;
    expect(track.stop).toHaveBeenCalledOnce();
    expect(sockets).toHaveLength(0);
    expect(captures).toHaveLength(0);
    expect(events.error).not.toHaveBeenCalled();
    expect(microphone).toHaveBeenCalledOnce();
  },
);

it.each(["error", "close"] as const)(
  "does not request recovery for a revoked scope when the connecting socket reports %s",
  async (event) => {
    setup();
    autoSessionUpdate = false;
    let visible = true;
    const events = callbacks(),
      voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"), [], {
      microphone: false,
      disclosureCurrent: () => visible,
    });
    const rejected = expect(connecting).rejects.toThrow("Voice connection closed.");
    await vi.waitFor(() => expect(sockets[0]).toBeDefined());
    visible = false;
    if (event === "error") sockets[0].onerror?.();
    else sockets[0].onclose?.({ code: 1006 });
    await rejected;
    expect(events.error).not.toHaveBeenCalled();
    expect(sockets[0].close).toHaveBeenCalledOnce();
  },
);

it("rotates once at minute 55 only after playback, response and tools settle", async () => {
  vi.useFakeTimers();
  try {
    setup();
    const rotate = vi.fn();
    const events = { ...callbacks(), rotate };
    const voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"));
    await vi.advanceTimersByTimeAsync(0);
    await connecting;
    await vi.advanceTimersByTimeAsync(55 * 60_000 - 1_000);
    acceptInput(sockets[0], "merhaba");
    sockets[0].emit({ type: "response.created", response: { id: "reply" } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rotate).not.toHaveBeenCalled();
    sockets[0].emit({ type: "response.done", response: { id: "reply", output: [] } });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(rotate).toHaveBeenCalledExactlyOnceWith();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(rotate).toHaveBeenCalledTimes(1);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("clears the rotation timer on explicit disconnect", async () => {
  vi.useFakeTimers();
  try {
    setup();
    const rotate = vi.fn();
    const voice = new RealtimeVoice("openai", { ...callbacks(), rotate }, "tr");
    const connecting = voice.connect(secret("openai"));
    await vi.advanceTimersByTimeAsync(0);
    await connecting;
    voice.close();
    await vi.advanceTimersByTimeAsync(56 * 60_000);
    expect(rotate).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("restores transcript context without replaying tools or requesting a reply", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"), [
    { role: "user", text: "Keep the draft" },
    { role: "assistant", text: "I saved it" },
  ]);
  expect(
    sockets[0]
      .sent()
      .slice(1)
      .map((event) => event.type),
  ).toEqual(["conversation.item.create", "conversation.item.create"]);
  expect(sockets[0].sent()[1].item.content[0].text).toBe("Keep the draft");
  voice.close();
});
it.each(["openai", "xai"] as const)(
  "starts %s from the supplied transcript without automatically reading renderer context",
  async (provider) => {
    const microphone = setup(),
      events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(
      secret(provider),
      [{ role: "user", text: "Canonical saved planning discussion" }],
      { microphone: false },
    );
    expect(microphone).not.toHaveBeenCalled();
    expect(events.tool).not.toHaveBeenCalled();
    const update = sockets[0].sent().find((event) => event.type === "session.update");
    expect(update.session.instructions).toContain("Call ask_assistant");
    expect(
      sockets[0].sent().filter((event) => event.type === "conversation.item.create"),
    ).toHaveLength(1);
    voice.close();
  },
);

it("opens an output-only preview without requesting microphone permission", async () => {
  const getUserMedia = setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"), [], { microphone: false });
  expect(getUserMedia).not.toHaveBeenCalled();
  expect(captures).toHaveLength(0);
  expect(voice.speak("Read a sample.")).toBe(true);
  expect(sockets[0].sent().find((event) => event.type === "response.create")).toMatchObject({
    response: { tool_choice: "none" },
  });
  voice.close();
});
// Regression: the 60 s credential was minted before slow Host steps and the microphone
// prompt, so the socket could open with an expired credential and fail.
it("renews a credential that would expire before the socket finishes", async () => {
  setup();
  const renewSecret = vi.fn(async () => ({ ...secret("openai"), value: "renewed" }));
  const stale = new RealtimeVoice("openai", callbacks(), "tr");
  await stale.connect({ ...secret("openai"), expires_at: Math.floor(Date.now() / 1000) + 10 }, [], {
    renewSecret,
  });
  expect(renewSecret).toHaveBeenCalledOnce();
  expect(sockets.at(-1)!.protocols).toContain("openai-insecure-api-key.renewed");
  stale.close();
  const fresh = new RealtimeVoice("openai", callbacks(), "tr");
  await fresh.connect({ ...secret("openai"), expires_at: Math.floor(Date.now() / 1000) + 60 }, [], {
    renewSecret,
  });
  expect(renewSecret).toHaveBeenCalledOnce();
  expect(sockets.at(-1)!.protocols).toContain("openai-insecure-api-key.temporary");
  fresh.close();
});

it("fails with a named error when the microphone never answers instead of staying connecting", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const getUserMedia = setup();
  getUserMedia.mockImplementation(() => new Promise<never>(() => {}));
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  const connecting = voice.connect(secret("openai"));
  const outcome = expect(connecting).rejects.toThrow(
    "Voice could not start: microphone did not respond.",
  );
  await vi.advanceTimersByTimeAsync(61_000);
  await outcome;
  expect(sockets).toHaveLength(0);
  expect(warn).toHaveBeenCalledWith(
    "[voice.connection]",
    "openai",
    expect.objectContaining({ step: "microphone" }),
  );
  vi.useRealTimers();
  warn.mockRestore();
});

it("applies changed owner rules without reconnecting or authorizing a response", async () => {
  const getUserMedia = setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  voice.updateOwnerInstructions("Do not interrupt the owner.");
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  expect(sockets).toHaveLength(1);
  expect(sockets[0].sent().slice(-1)[0]).toMatchObject({
    type: "session.update",
    session: { instructions: expect.stringContaining("Do not interrupt the owner.") },
  });
  expect(sockets[0].sent().some((event) => event.type === "response.create")).toBe(false);
  voice.close();
});

it("consumes a spoken choice without activating a new tool-authorized user turn", async () => {
  setup();
  const events = callbacks();
  const interceptTranscript = vi.fn(() => true);
  const captureTurn = vi.fn(() => vi.fn());
  const voice = new RealtimeVoice("openai", { ...events, interceptTranscript, captureTurn }, "tr");
  await voice.connect(secret("openai"));
  acceptInput(sockets[0], "the second one");
  expect(interceptTranscript).toHaveBeenCalledWith("the second one");
  expect(events.transcript).not.toHaveBeenCalled();
  expect(captureTurn.mock.results[0].value).not.toHaveBeenCalled();
  expect(sockets[0].sent().some((event) => event.type === "response.create")).toBe(false);
  voice.close();
});

it("preserves an already muted microphone during reconnect and reports device loss", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  voice.mute(true);
  await voice.connect(secret("openai"));
  expect(track.enabled).toBe(false);
  track.onended?.();
  expect(events.error).toHaveBeenCalledWith("Microphone lost.", true, {
    recoverable: true,
    code: "microphone_lost",
  });
  expect(track.stop).toHaveBeenCalled();
});

it("classifies provider permission closure as requiring owner intervention", async () => {
  setup();
  const events = callbacks();
  const diagnostic = vi.fn();
  const voice = new RealtimeVoice("openai", { ...events, diagnostic }, "tr");
  await voice.connect(secret("openai"));
  sockets[0].onclose?.({ code: 1008 });
  expect(events.error).toHaveBeenCalledWith("Voice connection permission denied.", true, {
    recoverable: false,
    code: "1008",
  });
  expect(diagnostic).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "close", code: 1008, intentional: false }),
  );
});

it.each([
  ["en", "Erinnere mich um neun Uhr.", undefined, "Erinnere mich um neun Uhr."],
  ["en", "Crie um documento.", "pt-BR", "Crie um documento."],
  ["tr", "Um, open my notes.", "en", "Open my notes."],
  ["de", "Euh, ouvre mes notes.", "fr", "Ouvre mes notes."],
] as const)(
  "uses speech evidence for cleanup with a %s interface: %s",
  async (ui, text, language, expected) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice("openai", events, ui, undefined, undefined, "", "auto", {
      removeFillers: true,
    });
    try {
      await voice.connect(secret("openai"));
      candidateInput(sockets[0], "speech");
      sockets[0].emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: "speech",
        transcript: text,
        language,
      });
      expect(events.transcript.mock.calls[0]?.[0]).toBe(expected);
      expect(events.transcript.mock.calls[0]?.[1]).toBe(language?.split("-")[0]);
    } finally {
      voice.close();
    }
  },
);

it.each(["auto", "de-DE"])("keeps dictation language out of %s call previews", async (lock) => {
  setup();
  const config = { dictationLanguage: "tr" as const, natural: false };
  const voice = new RealtimeVoice("openai", callbacks(), "en", undefined, undefined, "", lock, {
    localPreview: config,
  });
  try {
    await voice.connect(secret("openai"));
    expect(localPreview.created.mock.lastCall?.[0]).toMatchObject({ dictationLanguage: "auto" });
    expect(localPreview.created.mock.lastCall?.[3]).toBe(lock === "auto" ? undefined : "de");
    expect(config.dictationLanguage).toBe("tr");
  } finally {
    voice.close();
  }
});

it("authenticates per provider and disables automatic provider responses/interruption", async () => {
  setup();
  const openai = new RealtimeVoice("openai", callbacks(), "tr");
  await openai.connect(secret("openai"));
  expect(sockets[0].protocols).toEqual(["realtime", "openai-insecure-api-key.temporary"]);
  const update = sockets[0].sent()[0];
  expect(update.session).toMatchObject({
    type: "realtime",
    model: "gpt-realtime-2.1",
    audio: { input: { turn_detection: null, transcription: { model: "gpt-4o-mini-transcribe" } } },
  });
  expect(update.session.instructions).toContain("interface language: tr");
  expect(update.session.audio.input.transcription.prompt).toContain("Bycoda");
  expect(update.session.audio.input.transcription.prompt).not.toContain("ekipler");
  expect(realtimeSession("openai", "m", "en", undefined, "", "tr-TR")).toMatchObject({
    audio: {
      input: { transcription: { language: "tr", prompt: expect.stringContaining("ekipler") } },
    },
  });
  expect(update.session.audio.input.transcription).not.toHaveProperty("language");
  expect(realtimeSession("openai", "m", "tr", undefined, "", "de-DE")).toMatchObject({
    audio: {
      input: { transcription: { language: "de", prompt: expect.stringContaining("Aufgaben") } },
    },
  });
  openai.close();
  const xai = new RealtimeVoice("xai", callbacks(), "en");
  await xai.connect(secret("xai"));
  expect(sockets[1].protocols).toEqual(["xai-client-secret.temporary"]);
  expect(sockets[1].sent()[0].session.turn_detection).toMatchObject({
    type: null,
  });
  expect(sockets[1].sent()[0].session.audio.input).not.toHaveProperty("transcription");
  expect(realtimeSession("xai", "m", "en").tools.map((tool) => tool.name)).toEqual([
    "ask_assistant",
    "stop_work",
    "stay_silent",
  ]);
  openai.close();
  xai.close();
});

it("runs a tool call once, returns its output and continues after the response ends", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Testleri çalıştır");
  expect(events.state).toHaveBeenLastCalledWith("replying");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  const call = {
    response_id: "r1",
    call_id: "c1",
    name: "submit_work",
    arguments: '{"text":"Testleri çalıştır"}',
  };
  socket.emit({ type: "response.function_call_arguments.done", ...call });
  // The same call repeated in response.done is not run twice.
  socket.emit({
    type: "response.done",
    response: { id: "r1", output: [{ type: "function_call", ...call }] },
  });
  await vi.waitFor(() =>
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2),
  );
  expect(events.tool).toHaveBeenCalledExactlyOnceWith("submit_work", {
    text: "Testleri çalıştır",
  });
  const output = socket.sent().find((event) => event.type === "conversation.item.create");
  expect(output.item).toEqual({
    type: "function_call_output",
    call_id: "c1",
    output: '{"accepted":true}',
  });
  expect(events.state).not.toHaveBeenCalledWith("listening");
  socket.emit({ type: "response.created", response: { id: "r2" } });
  socket.emit({ type: "response.done", response: { id: "r2", output: [] } });
  expect(events.state).toHaveBeenLastCalledWith("listening");
  voice.close();
});

it.each(["xai", "openai"] as const)(
  "%s talks with the same short instructions as the phone",
  (provider) => {
    const session = realtimeSession(provider, "model", "tr");
    expect(session.instructions).toBe(voiceRelayInstructions("tr"));
    expect(session.instructions.length).toBeLessThan(2_600);
  },
);

describe("delegated work", () => {
  type Notice = { kind: "result"; text: string; telling: { heard(): void; unheard(): void } };
  const workVoice = async (notices: Notice[] = []) => {
    setup();
    const events = {
      ...callbacks(),
      speechStarted: vi.fn(),
      replyDiscarded: vi.fn(),
      notices: { pending: () => notices.length > 0, next: async () => notices.shift() },
    };
    const voice = new RealtimeVoice("openai", events, "tr");
    await voice.connect(secret("openai"));
    return { voice, events, socket: sockets.at(-1)! };
  };
  const notice = (text: string) => ({
    kind: "result" as const,
    text,
    telling: { heard: vi.fn(), unheard: vi.fn() },
  });
  const creates = (socket: Socket) =>
    socket.sent().filter((event) => event.type === "response.create");
  const texts = (socket: Socket) =>
    socket
      .sent()
      .filter((event) => event.item?.content?.[0]?.type === "input_text")
      .map((event) => event.item.content[0].text);
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  const call = (socket: Socket, name: string, id = "r1") => {
    socket.emit({ type: "response.created", response: { id } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: id,
      name,
      call_id: `call-${id}`,
      arguments: "{}",
    });
  };

  it("tells a finished result once it is quiet, without tools, and only once", async () => {
    const result = notice("The report is ready");
    const { voice, socket } = await workVoice([result]);
    voice.workReady();
    await vi.waitFor(() => expect(creates(socket)).toHaveLength(1));
    expect(texts(socket)).toEqual(["The report is ready"]);
    expect(creates(socket)[0].response.tool_choice).toBe("none");
    socket.emit({ type: "response.created", response: { id: "told" } });
    socket.emit({ type: "response.output_audio.delta", response_id: "told", delta: "AAAAAA==" });
    socket.emit({ type: "response.done", response: { id: "told", status: "completed" } });
    expect(result.telling.heard).not.toHaveBeenCalled();
    contexts[1].createBufferSource.mock.results[0]!.value.onended();
    expect(result.telling.heard).toHaveBeenCalledOnce();
    expect(result.telling.unheard).not.toHaveBeenCalled();
    voice.close();
  });

  it("keeps a result that arrives while the owner speaks until the turn is over", async () => {
    const waiting: Notice[] = [];
    const { voice, socket, events } = await workVoice(waiting);
    for (let i = 0; i < 9; i++) pushFrame(speech);
    expect(events.speechStarted).toHaveBeenCalled();
    waiting.push(notice("Done"));
    voice.workReady();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(texts(socket)).toEqual([]);
    acceptInput(socket, "Bir de şunu sorayım");
    socket.emit({ type: "response.created", response: { id: "answer" } });
    expect(texts(socket)).toEqual([]);
    socket.emit({ type: "response.done", response: { id: "answer", status: "completed" } });
    await vi.waitFor(() => expect(texts(socket)).toEqual(["Done"]));
    voice.close();
  });

  it("returns a result that was cut off before the owner heard it", async () => {
    const result = notice("Done");
    const { voice, socket } = await workVoice([result]);
    voice.workReady();
    await vi.waitFor(() => expect(creates(socket)).toHaveLength(1));
    socket.emit({ type: "response.created", response: { id: "told" } });
    socket.emit({ type: "response.output_audio.delta", response_id: "told", delta: "AAAAAA==" });
    voice.close();
    expect(result.telling.unheard).toHaveBeenCalledOnce();
    expect(result.telling.heard).not.toHaveBeenCalled();
  });

  it("counts an answered call as heard only with the reply that tells it", async () => {
    const { voice, socket, events } = await workVoice();
    const telling = { heard: vi.fn(), unheard: vi.fn() };
    events.tool.mockResolvedValue(new TalkerReply({ status: "completed" }, { telling }));
    acceptInput(socket, "Takvimde ne var?");
    call(socket, "ask_assistant");
    socket.emit({ type: "response.done", response: { id: "r1", status: "completed" } });
    await vi.waitFor(() => expect(creates(socket)).toHaveLength(2));
    expect(
      socket.sent().find((event) => event.item?.type === "function_call_output").item.output,
    ).toBe('{"status":"completed"}');
    socket.emit({ type: "response.created", response: { id: "r2" } });
    socket.emit({ type: "response.done", response: { id: "r2", status: "failed" } });
    expect(telling.unheard).toHaveBeenCalledOnce();
    voice.close();
  });

  it("leaves a turn without any reply and keeps listening after stay_silent", async () => {
    const { voice, socket, events } = await workVoice();
    events.tool.mockResolvedValue(new TalkerReply({ status: "silent" }, { quiet: true }));
    acceptInput(socket, "Anne, yemek hazır mı?");
    call(socket, "stay_silent");
    await vi.waitFor(() =>
      expect(socket.sent().some((event) => event.item?.type === "function_call_output")).toBe(true),
    );
    socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAAAAA==" });
    socket.emit({ type: "response.done", response: { id: "r1", status: "completed" } });
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(creates(socket)).toHaveLength(1);
    expect(events.playback).not.toHaveBeenCalledWith(true);
    expect(events.state).toHaveBeenLastCalledWith("listening");
    acceptInput(socket, "Takvimi aç", "next");
    expect(creates(socket)).toHaveLength(2);
    voice.close();
  });

  it("does not report delegated work as a dropped tool when the connection ends", async () => {
    const { voice, socket, events } = await workVoice();
    const dropped = vi.fn();
    Object.assign(events, { toolDropped: dropped });
    const telling = { heard: vi.fn(), unheard: vi.fn() };
    let finish!: (reply: TalkerReply) => void;
    events.tool.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    acceptInput(socket, "Raporu hazırla");
    call(socket, "ask_assistant");
    voice.close();
    finish(new TalkerReply({ status: "completed" }, { telling }));
    await vi.waitFor(() => expect(telling.unheard).toHaveBeenCalledWith(false));
    expect(dropped).not.toHaveBeenCalled();
  });
});

it.each([
  {
    provider: "openai" as const,
    problem: "Girişte yükleniyor dönüp duruyor. Bir de hata hiç görünmüyor.",
    followup: "Tamam bunu düzelt, hata mesajını da göster.",
    brief:
      "Giriş akışındaki bitmeyen yükleme durumunu düzelt ve başarısız girişte hata mesajını göster. Başarılı ve başarısız giriş akışlarını odaklı kontrollerle doğrula.",
  },
  {
    provider: "xai" as const,
    problem: "The search stays busy after a failed request and loses my query.",
    followup: "Fix that issue and keep the query when I retry.",
    brief:
      "Fix search remaining busy after a failed request. Retain the user's query through failure and retry. Verify failed-request recovery and a successful retry with focused checks.",
  },
])(
  "$provider preserves original follow-up speech separately from the prepared multi-part handoff",
  async ({ provider, problem, followup, brief }) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    acceptInput(socket, problem, "context");
    socket.emit({ type: "response.created", response: { id: "discussion" } });
    socket.emit({ type: "response.done", response: { id: "discussion", output: [] } });
    acceptInput(socket, followup, "followup");
    socket.emit({ type: "response.created", response: { id: "work" } });
    const call = {
      response_id: "work",
      call_id: "prepared-work",
      name: "submit_work",
      arguments: JSON.stringify({ text: brief }),
    };
    socket.emit({ type: "response.function_call_arguments.done", ...call });
    socket.emit({
      type: "response.done",
      response: { id: "work", output: [{ type: "function_call", ...call }] },
    });
    await vi.waitFor(() =>
      expect(events.tool).toHaveBeenCalledExactlyOnceWith("submit_work", { text: brief }),
    );
    expect(events.transcript.mock.calls).toEqual([[problem], [followup]]);
    expect(events.turnStart).toHaveBeenLastCalledWith(followup);
    voice.close();
  },
);

it.each([
  ["plays it once the clock runs again", true],
  ["reports it when the clock stays stopped", false],
])("keeps a reply that arrives while the audio clock is stopped and %s", async (_name, back) => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets[0];
  const output = contexts[1];
  vi.useFakeTimers();
  try {
    output.state = "suspended";
    voice.speak("Agent finished.");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
    const player = output.createBufferSource.mock.results[0].value;
    expect(player.start).toHaveBeenCalledOnce();
    expect(events.playback).not.toHaveBeenCalledWith(true);
    if (back) output.state = "running";
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_RESUME_MS + 200);
    if (back) {
      expect(events.playback).toHaveBeenLastCalledWith(true);
      expect(events.error).not.toHaveBeenCalled();
    } else {
      expect(player.stop).toHaveBeenCalled();
      expect(events.error).toHaveBeenCalledWith(
        "Voice playback is suspended. Start voice again.",
        false,
      );
    }
  } finally {
    voice.close();
    vi.useRealTimers();
  }
});

it.each(["openai", "xai"] as const)(
  "pauses %s output at local onset, keeps capture live and resumes on rejected sound",
  async (provider) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    const [input, output] = contexts;
    output.resume.mockClear();
    voice.speak("Agent finished.");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    const audio = { type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" };
    socket.emit(audio);
    const speech = Int16Array.from({ length: 1024 }, (_, i) =>
      Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
    );
    for (let i = 0; i < 9; i++) pushFrame(speech);
    expect(commitsOf(socket)).toHaveLength(0);
    expect(input.suspend).not.toHaveBeenCalled();
    expect(output.suspend).toHaveBeenCalledOnce();
    socket.emit(audio);
    for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
    expect(output.resume).not.toHaveBeenCalled();
    expect(commitsOf(socket)).toHaveLength(1);
    socket.emit({ type: "input_audio_buffer.committed", item_id: "noise" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "noise",
      transcript: "[coughing]",
    });
    expect(output.resume).toHaveBeenCalledOnce();
    expect(output.createBufferSource.mock.results[0].value.stop).not.toHaveBeenCalled();
    expect(events.turnStart).not.toHaveBeenCalled();
    expect(socket.sent().some((event) => event.type === "response.cancel")).toBe(false);
    voice.close();
  },
);

it("only confirmed lexical input interrupts playback and discards later audio of that response", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets[0];
  const output = contexts[1];
  voice.speak("Agent finished.");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
  expect(output.createBuffer).toHaveBeenCalledTimes(1);
  expect(events.playback).toHaveBeenLastCalledWith(true);
  const player = output.createBufferSource.mock.results[0].value;
  socket.emit({ type: "input_audio_buffer.speech_started" });
  expect(output.suspend).not.toHaveBeenCalled();
  expect(player.stop).not.toHaveBeenCalled();
  candidateInput(socket, "noise");
  expect(socket.sent().filter((event) => event.type === "input_audio_buffer.commit")).toHaveLength(
    1,
  );
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "noise",
    transcript: "[coughing]",
  });
  expect(player.stop).not.toHaveBeenCalled();
  expect(socket.sent().filter((event) => event.type === "response.cancel")).toHaveLength(0);
  acceptInput(socket, "dur", "speech");
  expect(player.stop).toHaveBeenCalled();
  expect(events.playback).toHaveBeenLastCalledWith(false);
  expect(socket.sent()).toContainEqual(
    expect.objectContaining({ type: "response.cancel", event_id: expect.any(String) }),
  );
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
  socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
  expect(output.createBuffer).toHaveBeenCalledTimes(1);
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  socket.emit({ type: "response.created", response: { id: "r2" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "r2", delta: "AAA=" });
  expect(output.createBuffer).toHaveBeenCalledTimes(2);
  voice.close();
});

it("releases microphone, audio and socket when closed; mute disables the input track", async () => {
  setup();
  const voice = new RealtimeVoice("xai", callbacks(), "tr");
  await voice.connect(secret("xai"));
  voice.mute(true);
  expect(track.enabled).toBe(false);
  voice.mute(false);
  expect(track.enabled).toBe(true);
  voice.close();
  expect(track.stop).toHaveBeenCalled();
  expect(contexts.every((context) => context.close.mock.calls.length === 1)).toBe(true);
  expect(sockets[0].close).toHaveBeenCalled();
});

it("reports a dropped connection as fatal and releases a late permission grant", async () => {
  const getUserMedia = setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  sockets[0].onclose?.();
  expect(events.error).toHaveBeenCalledWith("Voice connection closed.", true, {
    recoverable: true,
    code: "1006",
  });

  let grant!: (value: unknown) => void;
  getUserMedia.mockImplementation(
    () =>
      new Promise((resolve) => {
        grant = resolve;
      }) as never,
  );
  const late = new RealtimeVoice("xai", callbacks(), "tr");
  const connection = late.connect(secret("xai"));
  late.close();
  grant({ getTracks: () => [track], getAudioTracks: () => [track] });
  await connection;
  expect(sockets).toHaveLength(1);
});

it("uses the chosen speaker voice for each provider and the provider default otherwise", () => {
  expect(realtimeSession("xai", "m", "tr", "rex").voice).toBe("rex");
  expect(realtimeSession("xai", "m", "tr").voice).toBe("eve");
  const openai = realtimeSession("openai", "m", "tr", "cedar") as {
    audio: { output: { voice: string } };
  };
  expect(openai.audio.output.voice).toBe("cedar");
});

it.each(["xai", "openai"] as const)(
  "%s ignores unsolicited transcripts, responses and action calls",
  async (provider) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    socket.emit({ type: "input_audio_buffer.speech_started" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "unknown",
      transcript: "stop",
    });
    socket.emit({ type: "response.created", response: { id: "unsolicited" } });
    for (const name of ["submit_work", "stop_work"])
      socket.emit({
        type: "response.function_call_arguments.done",
        response_id: "unsolicited",
        call_id: name,
        name,
      });
    socket.emit({
      type: "response.done",
      response: {
        id: "unsolicited",
        output: [{ type: "function_call", call_id: "late", name: "stop_work" }],
      },
    });
    socket.emit({ type: "response.output_audio.delta", response_id: "unsolicited", delta: "AAA=" });
    expect(events.tool).not.toHaveBeenCalled();
    expect(events.transcript).not.toHaveBeenCalled();
    expect(events.playback).not.toHaveBeenCalled();
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
    voice.close();
  },
);

it.each(["", " ", "[cough]", "(öksürük)", "[throat clearing]", "[breathing]", "..."])(
  "rejects non-speech transcription %j before response/tool authorization",
  async (text) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice("openai", events, "tr");
    await voice.connect(secret("openai"));
    const socket = sockets[0];
    acceptInput(socket, text);
    expect(events.transcript).not.toHaveBeenCalled();
    expect(socket.sent()).toContainEqual({ type: "conversation.item.delete", item_id: "input1" });
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
    expect(events.tool).not.toHaveBeenCalled();
    voice.close();
  },
);

it.each(["evet", "hayır", "dur", "yes", "no", "stop", "Testleri çalıştır", "Please explain this"])(
  "keeps short and normal lexical speech %j",
  async (text) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice("openai", events, "tr");
    await voice.connect(secret("openai"));
    const socket = sockets[0];
    acceptInput(socket, text);
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith(text);
    expect(events.turnStart).toHaveBeenCalledExactlyOnceWith(text);
    expect(events.turnStart.mock.invocationCallOrder[0]).toBeLessThan(
      events.transcript.mock.invocationCallOrder[0],
    );
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    voice.close();
  },
);

it("forwards a discovered application action only from an accepted spoken turn", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Bu projeye bir not oluştur");
  socket.emit({ type: "response.created", response: { id: "app" } });
  const args = {
    family: "conversation",
    action: "notes.create",
    projectPath: "G:/project",
    input: { id: "note1", title: "Not", body: "Örnek" },
  };
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "app",
    call_id: "app1",
    name: "app_tool_call",
    arguments: JSON.stringify(args),
  });
  await vi.waitFor(() =>
    expect(events.tool).toHaveBeenCalledExactlyOnceWith("app_tool_call", args),
  );
  voice.close();
});

it("does not upload silence, isolated clicks or unvoiced breathing", async () => {
  setup();
  const voice = new RealtimeVoice("xai", callbacks(), "tr");
  await voice.connect(secret("xai"));
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
  const click = new Int16Array(1024);
  click[3] = 30000;
  for (let i = 0; i < 30; i++) pushFrame(click);
  let seed = 23;
  for (let i = 0; i < 30; i++)
    pushFrame(
      Int16Array.from({ length: 1024 }, () => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return (seed / 0x100000000 - 0.5) * 8000;
      }),
    );
  expect(
    sockets[0].sent().filter((event) => event.type === "input_audio_buffer.append"),
  ).toHaveLength(0);
  voice.close();
});

it.each(["xai", "openai"] as const)(
  "%s retains real ASR across a later cough onset",
  async (provider) => {
    setup();
    const events = callbacks();
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    candidateInput(socket, "real");
    candidateInput(socket, "cough");
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "real",
      transcript: "evet",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("evet");
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
    socket.emit({ type: "input_audio_buffer.committed", item_id: "cough" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "cough",
      transcript: "",
    });
    expect(socket.sent()).toContainEqual({ type: "conversation.item.delete", item_id: "cough" });
    expect(socket.sent()).not.toContainEqual({ type: "conversation.item.delete", item_id: "real" });
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    expect(events.turnStart).toHaveBeenCalledExactlyOnceWith("evet");
    expect(events.tool).not.toHaveBeenCalled();
    voice.close();
  },
);

it.each(["xai", "openai"] as const)(
  "%s activates the matching onset snapshot only after ASR accepts it",
  async (provider) => {
    setup();
    let selected = "a";
    const activated = vi.fn();
    const events = {
      ...callbacks(),
      captureTurn: vi.fn(() => {
        const snapshot = selected;
        return () => activated(snapshot);
      }),
    };
    const voice = new RealtimeVoice(provider, events, "tr");
    await voice.connect(secret(provider));
    const socket = sockets[0];
    candidateInput(socket, "real-a");
    selected = "b";
    candidateInput(socket, "cough-b");
    expect(activated).not.toHaveBeenCalled();
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "real-a",
      transcript: "evet",
    });
    expect(activated).toHaveBeenCalledExactlyOnceWith("a");
    expect(activated.mock.invocationCallOrder[0]).toBeLessThan(
      events.transcript.mock.invocationCallOrder[0],
    );
    socket.emit({ type: "input_audio_buffer.committed", item_id: "cough-b" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "cough-b",
      transcript: "[coughing]",
    });
    expect(activated).toHaveBeenCalledTimes(1);
    expect(events.captureTurn).toHaveBeenCalledTimes(2);
    voice.close();
  },
);

it("rejects muted transcription and never grants tools to application status replies", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  candidateInput(socket, "old");
  candidateInput(socket, "new");
  voice.mute(true);
  voice.mute(false);
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "old",
    transcript: "stop",
  });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "new",
    transcript: "submit",
  });
  expect(events.transcript).not.toHaveBeenCalled();
  voice.speak("Agent completed.");
  socket.emit({ type: "response.created", response: { id: "status" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "status",
    call_id: "c",
    name: "stop_work",
  });
  expect(events.tool).not.toHaveBeenCalled();
  expect(socket.sent()).toContainEqual({
    type: "response.create",
    response: { tool_choice: "none" },
  });
  voice.close();
});

it("keeps unconfirmed audio out of status/tool-continuation responses and deletes failed input", async () => {
  setup();
  const voice = new RealtimeVoice("xai", callbacks(), "tr");
  await voice.connect(secret("xai"));
  const socket = sockets[0];
  candidateInput(socket, "pending");
  voice.speak("Agent completed.");
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);
  socket.emit({ type: "conversation.item.input_audio_transcription.failed", item_id: "pending" });
  const events = socket.sent();
  const deleted = events.findIndex((event) => event.type === "conversation.item.delete");
  const response = events.findIndex((event) => event.type === "response.create");
  expect(deleted).toBeGreaterThan(-1);
  expect(response).toBeGreaterThan(deleted);
  voice.close();
});

it("rejects late tools when a newer spoken turn cancels a response before response.created", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "yes", "first");
  acceptInput(socket, "no", "second");
  socket.emit({ type: "response.created", response: { id: "cancelled" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "cancelled",
    call_id: "c",
    name: "stop_work",
  });
  socket.emit({ type: "response.output_audio.delta", response_id: "cancelled", delta: "AAA=" });
  expect(events.tool).not.toHaveBeenCalled();
  expect(events.playback).not.toHaveBeenCalledWith(true);
  socket.emit({ type: "response.done", response: { id: "cancelled", output: [] } });
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
  voice.close();
});

function candidateAudio() {
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
}

async function connectedWithFakeTimers(
  events: ReturnType<typeof callbacks>,
  provider: "xai" | "openai" = "openai",
) {
  setup();
  const voice = new RealtimeVoice(provider, events, "tr");
  const connection = voice.connect(secret(provider));
  await vi.advanceTimersByTimeAsync(0);
  await connection;
  return voice;
}

it("drops a committed candidate the provider never transcribes and keeps voice running", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    candidateInput(sockets[0], "noise");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events.error).not.toHaveBeenCalled();
    expect(sockets[0].close).not.toHaveBeenCalled();
    expect(sockets[0].sent()).toContainEqual({
      type: "conversation.item.delete",
      item_id: "noise",
    });
    // A late transcript of the dropped item is ignored; the next turn still works.
    sockets[0].emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "noise",
      transcript: "late",
    });
    acceptInput(sockets[0], "merhaba", "next");
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    expect(sockets[0].sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("ends voice when the provider never acknowledges a commit", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    expect(voice.closingLosesSpeech).toBe(false);
    candidateAudio();
    expect(voice.closingLosesSpeech).toBe(true);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events.error).toHaveBeenCalledWith(
      "Voice connection is too slow. Start voice again.",
      true,
      { recoverable: true, code: "audio-commit-unacknowledged", speechLost: true },
    );
    expect(track.stop).toHaveBeenCalled();
    expect(sockets[0].close).toHaveBeenCalled();
    expect(sockets[0].sent().filter((event) => event.type === "response.create")).toHaveLength(0);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps waiting for a commit while a long utterance is still uploading", async () => {
  vi.useFakeTimers();
  try {
    const events = { ...callbacks(), diagnostic: vi.fn() };
    const voice = await connectedWithFakeTimers(events, "xai");
    sockets[0].bufferedAmount = 900_000;
    candidateAudio();
    sockets[0].emit({
      type: "rate_limits.updated",
      private: "never included in audio diagnostics",
    });
    for (const left of [600_000, 300_000]) {
      sockets[0].bufferedAmount = left;
      await vi.advanceTimersByTimeAsync(15_000);
      expect(events.error).not.toHaveBeenCalled();
    }
    // The upload stopped moving: now the connection counts as unresponsive.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events.diagnostic).toHaveBeenCalledWith({
      kind: "input-deadline",
      stage: "commit",
      elapsedMs: expect.any(Number),
      bufferedBytes: 300_000,
      previousBufferedBytes: 300_000,
      uploadExtensions: 2,
      timerLagMs: expect.any(Number),
      staleCommitAck: undefined,
      staleAudioItem: undefined,
      audioSamples: expect.any(Number),
      captureHz: expect.any(Number),
      appendsQueued: expect.any(Number),
      commitQueued: true,
      queueBytesOnCommit: 900_000,
      providerFrames: 1,
      providerCommitAcks: 0,
      providerAudioItems: 0,
      providerErrors: 0,
      socketState: expect.any(Number),
      lastProviderFrameAgoMs: expect.any(Number),
    });
    expect(events.error).toHaveBeenCalledWith(
      "Voice connection is too slow. Start voice again.",
      true,
      { recoverable: true, code: "audio-commit-unacknowledged", speechLost: true },
    );
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("gives the xAI commit acknowledgement time after the audio upload finishes", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    candidateAudio();
    sockets[0].bufferedAmount = 600_000;
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(14_999);
    sockets[0].bufferedAmount = 0;
    await vi.advanceTimersByTimeAsync(1);
    expect(events.error).not.toHaveBeenCalled();
    acceptInput(sockets[0], "merhaba", "drained");
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("gives xAI a separate transcript window after a late commit acknowledgement", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    candidateAudio();
    await vi.advanceTimersByTimeAsync(14_000);
    sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "late-commit" });
    sockets[0].emit({
      type: "conversation.item.added",
      item: { id: "late-commit", type: "message", role: "user" },
    });
    await vi.advanceTimersByTimeAsync(2_000);
    sockets[0].emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "late-commit",
      transcript: "merhaba",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    expect(events.error).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("does not end voice while a slow upload keeps draining", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    for (let left = 1_000_000; left > 200_000; left -= 50_000) {
      sockets[0].bufferedAmount = left;
      pushFrame(new Int16Array(1024));
      await vi.advanceTimersByTimeAsync(2_000);
    }
    pushFrame(new Int16Array(1024));
    expect(events.error).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("treats a rejected commit as an unconfirmed candidate, not a user-visible failure", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  candidateAudio();
  sockets[0].emit({
    type: "error",
    error: { code: "input_audio_buffer_commit_empty", message: "buffer too small" },
  });
  expect(events.error).not.toHaveBeenCalled();
  acceptInput(sockets[0], "evet", "after");
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith("evet");
  voice.close();
});

it("tolerates a briefly full send buffer and fails only on a sustained stall", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    sockets[0].bufferedAmount = 1_000_000;
    pushFrame(new Int16Array(1024));
    await vi.advanceTimersByTimeAsync(5_000);
    pushFrame(new Int16Array(1024));
    expect(events.error).not.toHaveBeenCalled();
    sockets[0].bufferedAmount = 0;
    pushFrame(new Int16Array(1024));
    sockets[0].bufferedAmount = 1_000_000;
    pushFrame(new Int16Array(1024));
    await vi.advanceTimersByTimeAsync(16_000);
    pushFrame(new Int16Array(1024));
    expect(events.error).toHaveBeenCalledWith(
      "Voice connection is too slow. Start voice again.",
      true,
      { recoverable: true, code: "audio-send-backlog" },
    );
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("waits for a natural mid-sentence pause before ending the turn", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  // About 0.85 s of thinking pause, then the sentence continues.
  for (let i = 0; i < 20; i++) pushFrame(new Int16Array(1024));
  const appends = () =>
    sockets[0].sent().filter((event) => event.type === "input_audio_buffer.append");
  expect(appends()).toHaveLength(0);
  for (let i = 0; i < 9; i++) pushFrame(speech);
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
  expect(commitsOf(sockets[0])).toHaveLength(1);
  voice.close();
});

it("correlates benign cancel races and reports unrelated cancel errors", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  acceptInput(socket, "stop", "second");
  const cancel = socket.sent().find((event) => event.type === "response.cancel");
  expect(cancel).toMatchObject({ response_id: "r1", event_id: expect.any(String) });
  socket.emit({
    type: "error",
    error: {
      event_id: cancel.event_id,
      code: "response_cancel_not_active",
      message: "already done",
    },
  });
  expect(events.error).not.toHaveBeenCalled();
  socket.emit({
    type: "error",
    error: { event_id: "other", code: "response_cancel_not_active", message: "other cancel" },
  });
  expect(events.error).toHaveBeenCalled();
  voice.close();
});

it("truncates unheard audio and discards its unaligned transcript on interruption", async () => {
  setup();
  const events = {
    ...callbacks(),
    interrupted: vi.fn(),
    replyDiscarded: vi.fn(),
    replyPlayed: vi.fn(),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "hello",
  });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "r1",
    item_id: "item1",
    content_index: 0,
    delta: "AAA=",
  });
  acceptInput(socket, "stop", "second");
  expect(events.replyDiscarded).toHaveBeenCalledWith("r1");
  expect(events.replyPlayed).not.toHaveBeenCalled();
  expect(events.interrupted).toHaveBeenCalledWith({
    responseId: "r1",
    itemId: "item1",
    contentIndex: 0,
    audioEndMs: 0,
  });
  expect(socket.sent()).toContainEqual({
    type: "conversation.item.truncate",
    item_id: "item1",
    content_index: 0,
    audio_end_ms: 0,
  });
  voice.close();
});

it("receipts out-of-band narration only after its own audio ends", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn(), reply: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  let settled = false;
  const receipt = voice.speakWithReceipt("Status", "request-1").then((value) => {
    settled = true;
    return value;
  });
  const sent = socket.sent().at(-1);
  expect(sent.response).toMatchObject({
    conversation: "none",
    tool_choice: "none",
    metadata: { request_id: expect.any(String) },
  });
  socket.emit({
    type: "response.created",
    response: { id: "n1", metadata: sent.response.metadata },
  });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "n1",
    delta: "Status",
  });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "n1",
    item_id: "i1",
    content_index: 0,
    delta: "AAA=",
  });
  const player = contexts.at(-1)!.createBufferSource.mock.results[0].value;
  socket.emit({ type: "response.done", response: { id: "n1", status: "completed", output: [] } });
  await Promise.resolve();
  expect(settled).toBe(false);
  player.onended();
  player.onended();
  expect(await receipt).toEqual({ status: "played", requestId: "request-1", responseId: "n1" });
  expect(events.reply).not.toHaveBeenCalled();
  expect(events.replyPlayed).not.toHaveBeenCalled();
  voice.close();
});

it("resolves interrupted narration unknown and ignores late playback", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  const receipt = voice.speakWithReceipt("Status", "request-2");
  socket.emit({
    type: "response.created",
    response: { id: "n2", metadata: socket.sent().at(-1).response.metadata },
  });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "n2",
    item_id: "i2",
    content_index: 0,
    delta: "AAA=",
  });
  const player = contexts.at(-1)!.createBufferSource.mock.results[0].value;
  voice.close();
  expect(await receipt).toEqual({ status: "unknown", requestId: "request-2", responseId: "n2" });
  player.onended();
  socket.emit({ type: "response.done", response: { id: "n2", status: "completed" } });
});

it("refuses busy narration and settles an aborted request before response creation", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  const controller = new AbortController();
  const receipt = voice.speakWithReceipt("Status", "first", controller.signal);
  expect(await voice.speakWithReceipt("Other", "second")).toEqual({
    status: "unavailable",
    requestId: "second",
  });
  const metadata = socket.sent().at(-1).response.metadata;
  controller.abort();
  expect(await receipt).toEqual({ status: "unknown", requestId: "first" });
  socket.emit({ type: "response.created", response: { id: "late", metadata } });
  expect(socket.sent().some((event) => event.type === "response.cancel")).toBe(true);
  voice.close();
});

it("marks a reply played only after generation and audio both finish", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn(), replyDiscarded: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "hello",
  });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "r1",
    item_id: "item1",
    content_index: 0,
    delta: "AAA=",
  });
  const output = contexts.at(-1)!;
  const player = output.createBufferSource.mock.results[0].value;
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(events.replyPlayed).not.toHaveBeenCalled();
  player.onended();
  expect(events.replyPlayed).toHaveBeenCalledExactlyOnceWith("r1");
  voice.close();
});

function committedWithoutItem(socket: Socket) {
  candidateAudio();
  socket.emit({ type: "input_audio_buffer.committed" });
}

it("binds an xAI commit ACK without an item id to its created audio item", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets.at(-1)!;
  committedWithoutItem(socket);
  socket.emit({
    type: "conversation.item.added",
    item: { id: "audio-1", type: "message", role: "user", content: [{ type: "input_audio" }] },
  });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "audio-1",
    transcript: "Chrome aç",
  });
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Chrome aç");
  expect(events.error).not.toHaveBeenCalled();
  voice.close();
});

it("accepts the transcript of an acknowledged commit that named no item", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets.at(-1)!;
  committedWithoutItem(socket);
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "audio-2",
    transcript: "Müzik aç",
  });
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith("Müzik aç");
  voice.close();
});

it("never binds a client text item to the pending audio commit", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets.at(-1)!;
  candidateAudio();
  socket.emit({
    type: "conversation.item.added",
    item: { id: "seed", type: "message", role: "user", content: [{ type: "input_text" }] },
  });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "seed",
    transcript: "not owner speech",
  });
  expect(events.transcript).not.toHaveBeenCalled();
  socket.emit({ type: "input_audio_buffer.committed", item_id: "real" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "real",
    transcript: "gerçek",
  });
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith("gerçek");
  voice.close();
});

it("reports an acknowledged commit without a transcript separately from a missing ACK", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    committedWithoutItem(sockets[0]);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events.error).toHaveBeenCalledWith(
      "Voice connection is too slow. Start voice again.",
      true,
      { recoverable: true, code: "audio-transcript-missing", speechLost: true },
    );
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("accepts a slow commit ACK that arrives inside the wait", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    candidateAudio();
    await vi.advanceTimersByTimeAsync(14_900);
    sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "slow" });
    sockets[0].emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "slow",
      transcript: "geç geldi",
    });
    sockets[0].emit({ type: "response.created", response: { id: "r1" } });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("geç geldi");
    expect(events.error).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("does not report lost speech when a connection drops with no pending input", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  sockets.at(-1)!.onclose?.({ code: 1006 });
  expect(events.error).toHaveBeenCalledWith("Voice connection closed.", true, {
    recoverable: true,
    code: "1006",
  });
  voice.close();
});

function playedReply(socket: Socket, id: string) {
  socket.emit({ type: "response.created", response: { id } });
  socket.emit({ type: "response.output_audio_transcript.delta", response_id: id, delta: "yanıt" });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: id,
    item_id: `${id}-item`,
    content_index: 0,
    delta: "AAA=",
  });
  socket.emit({ type: "response.done", response: { id, output: [] } });
}

it("confirms elapsed playback before a newer turn when the ended event is late", async () => {
  setup();
  const order: string[] = [];
  const events = {
    ...callbacks(),
    replyPlayed: vi.fn(() => order.push("played")),
    replyDiscarded: vi.fn(() => order.push("discarded")),
    transcript: vi.fn(() => order.push("transcript")),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "ilk", "first");
  order.length = 0;
  playedReply(socket, "r1");
  contexts.at(-1)!.currentTime = 1;
  acceptInput(socket, "ikinci", "second");
  expect(order).toEqual(["played", "transcript"]);
  voice.close();
});

it("keeps unfinished playback unconfirmed when a newer turn interrupts it", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn(), replyDiscarded: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "ilk", "first");
  playedReply(socket, "r1");
  acceptInput(socket, "ikinci", "second");
  expect(events.replyPlayed).not.toHaveBeenCalled();
  expect(events.replyDiscarded).toHaveBeenCalledWith("r1");
  voice.close();
});

it("confirms elapsed playback once when the connection drops before the ended event", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn(), replyDiscarded: vi.fn() };
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "ilk", "first");
  playedReply(socket, "r1");
  const output = contexts.at(-1)!;
  const player = output.createBufferSource.mock.results[0].value;
  output.currentTime = 1;
  socket.onclose?.({ code: 1006 });
  player.onended?.();
  expect(events.replyPlayed).toHaveBeenCalledExactlyOnceWith("r1");
  expect(events.replyDiscarded).not.toHaveBeenCalled();
  voice.close();
});

it("truncates xAI audio using the compatible event and reports content-free timing", async () => {
  setup();
  const events = { ...callbacks(), timing: vi.fn(), interrupted: vi.fn() };
  const voice = new RealtimeVoice("xai", events, "tr");
  await voice.connect(secret("xai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "private",
  });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "r1",
    item_id: "item1",
    content_index: 0,
    delta: "AAA=",
  });
  acceptInput(socket, "stop", "second");
  expect(socket.sent()).toContainEqual({
    type: "conversation.item.truncate",
    item_id: "item1",
    content_index: 0,
    audio_end_ms: 0,
  });
  expect(events.interrupted).toHaveBeenCalled();
  expect(events.timing.mock.calls.map(([event]) => event.stage)).toEqual([
    "accepted_transcription",
    "first_scheduled_output",
    "accepted_transcription",
    "playback_interrupted",
  ]);
  expect(
    events.timing.mock.calls.every(
      ([event]) =>
        Number.isFinite(event.durationMs) &&
        event.durationMs >= 0 &&
        Object.keys(event).length === 2,
    ),
  ).toBe(true);
  voice.close();
});

it("discards a transcript when no audio was scheduled", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn(), replyDiscarded: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "unheard",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(events.replyDiscarded).toHaveBeenCalledWith("r1");
  expect(events.replyPlayed).not.toHaveBeenCalled();
  voice.close();
});

it("waits for response completion when audio drains before its transcript", async () => {
  setup();
  const events = { ...callbacks(), replyPlayed: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "hello", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio.delta",
    response_id: "r1",
    item_id: "item1",
    content_index: 0,
    delta: "AAA=",
  });
  const player = contexts.at(-1)!.createBufferSource.mock.results[0].value;
  player.onended();
  expect(events.replyPlayed).not.toHaveBeenCalled();
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "hello",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(events.replyPlayed).toHaveBeenCalledExactlyOnceWith("r1");
  voice.close();
});

it("pause suppresses a response created after the wait without authorizing its tools", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  vi.useFakeTimers();
  const socket = sockets.at(-1)!;
  acceptInput(socket, "first question", "first");
  voice.pause();
  socket.emit({ type: "response.created", response: { id: "late" } });
  expect(socket.sent()).toContainEqual(
    expect.objectContaining({ type: "response.cancel", response_id: "late" }),
  );
  socket.emit({ type: "response.output_audio.delta", response_id: "late", delta: "AAA=" });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "late",
    call_id: "c",
    name: "stop_work",
  });
  expect(events.playback).not.toHaveBeenCalledWith(true);
  expect(events.tool).not.toHaveBeenCalled();
  socket.emit({ type: "response.done", response: { id: "late", output: [] } });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(events.error).not.toHaveBeenCalled();
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
  acceptInput(socket, "next question", "next");
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
  voice.close();
});

it("pause cancels a deferred tool continuation without repeating its completed tool", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "first", "first");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c",
    name: "test_tool",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  await vi.waitFor(() =>
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2),
  );
  voice.pause();
  socket.emit({ type: "response.created", response: { id: "continuation" } });
  expect(socket.sent()).toContainEqual(
    expect.objectContaining({ type: "response.cancel", response_id: "continuation" }),
  );
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "continuation",
    call_id: "c2",
    name: "test_tool",
  });
  expect(events.tool).toHaveBeenCalledTimes(1);
  voice.close();
});

it.each([false, true])(
  "resumes a paused question only with a confirmed owner answer: %s",
  async (answered) => {
    setup();
    let finish!: (result: unknown) => void;
    const events = callbacks();
    events.tool = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const voice = new RealtimeVoice("openai", events, "tr");
    await voice.connect(secret("openai"));
    const socket = sockets.at(-1)!;
    acceptInput(socket, "help me choose", "first");
    socket.emit({ type: "response.created", response: { id: "question" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "question",
      call_id: "choice",
      name: "present_choices",
    });
    socket.emit({ type: "response.done", response: { id: "question", output: [] } });
    voice.pause();
    if (answered) voice.resumeAfterOwnerAnswer();
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    finish({ kind: answered ? "answered" : "skipped" });
    await vi.waitFor(() =>
      expect(socket.sent()).toContainEqual(
        expect.objectContaining({
          type: "conversation.item.create",
          item: expect.objectContaining({ type: "function_call_output", call_id: "choice" }),
        }),
      ),
    );
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(
      answered ? 2 : 1,
    );
    expect(events.tool).toHaveBeenCalledOnce();
    voice.close();
  },
);

it("preserves a newer accepted turn while a paused response is awaiting its ID", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets.at(-1)!;
  acceptInput(socket, "first", "first");
  voice.pause();
  acceptInput(socket, "new command", "second");
  socket.emit({ type: "response.created", response: { id: "old" } });
  expect(socket.sent()).toContainEqual(
    expect.objectContaining({ type: "response.cancel", response_id: "old" }),
  );
  socket.emit({ type: "response.done", response: { id: "old", output: [] } });
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
  socket.emit({ type: "response.created", response: { id: "new" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "new",
    delta: "answer",
  });
  expect(events.reply).toHaveBeenCalledWith("answer", false, "new");
  voice.close();
});

function diagnosed(events: { diagnostic: ReturnType<typeof vi.fn> }, kind: string) {
  return events.diagnostic.mock.calls
    .map(([event]) => event)
    .filter((event) => event.kind === kind);
}

it("reports how long the session took to become ready and how many items were seeded", async () => {
  setup();
  const events = { ...callbacks(), diagnostic: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"), [], { summary: "Earlier work" });
  expect(diagnosed(events, "ready")).toEqual([
    { kind: "ready", connectMs: expect.any(Number), seededItems: sockets[0].sent().length - 1 },
  ]);
  expect(diagnosed(events, "ready")[0].seededItems).toBeGreaterThan(0);
  voice.close();
});

it("adds the socket and session state to the close diagnostic", async () => {
  setup();
  const events = {
    ...callbacks(),
    tool: vi.fn(() => new Promise<unknown>(() => {})),
    diagnostic: vi.fn(),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Bir şey yap");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: "{}",
  });
  socket.onclose?.({ code: 1006, wasClean: false });
  expect(diagnosed(events, "close")).toEqual([
    {
      kind: "close",
      code: 1006,
      ageMs: expect.any(Number),
      intentional: false,
      wasClean: false,
      pendingCalls: 1,
      responding: true,
    },
  ]);
  expect(diagnosed(events, "fail")).toEqual([
    {
      kind: "fail",
      code: "1006",
      ageMs: expect.any(Number),
      pendingCalls: 1,
      socketState: 1,
      lastProviderFrameAgoMs: expect.any(Number),
    },
  ]);
});

it("reports provider error codes cut to 80 graphemes and never the message", async () => {
  setup();
  const events = { ...callbacks(), diagnostic: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const message = "PRIVATE-PROVIDER-MESSAGE";
  sockets[0].emit({
    type: "error",
    error: { code: "rate_limit_exceeded", type: "t".repeat(200), message },
  });
  const [reported] = diagnosed(events, "provider-error");
  expect(reported).toEqual({
    kind: "provider-error",
    code: "rate_limit_exceeded",
    type: "t".repeat(80),
    recoverable: expect.any(Boolean),
  });
  expect(JSON.stringify(events.diagnostic.mock.calls)).not.toContain(message);
  voice.close();
});

it("reports a tool result that settles after the session closed, by name only", async () => {
  setup();
  let settle!: (value: unknown) => void;
  const events = {
    ...callbacks(),
    tool: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          settle = resolve;
        }),
    ),
    diagnostic: vi.fn(),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Ara");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: JSON.stringify({ query: "PRIVATE-TOOL-ARGUMENT" }),
  });
  voice.close();
  expect(diagnosed(events, "tool-result-dropped")).toEqual([]);
  settle({ answer: "PRIVATE-TOOL-RESULT" });
  await vi.waitFor(() => expect(diagnosed(events, "tool-result-dropped")).toHaveLength(1));
  expect(diagnosed(events, "tool-result-dropped")[0]).toEqual({
    kind: "tool-result-dropped",
    name: "app_tool_call",
    elapsedMs: expect.any(Number),
  });
  expect(JSON.stringify(events.diagnostic.mock.calls)).not.toMatch(/PRIVATE/);
});

it("emits the fail state and one session summary when the commit is never acknowledged", async () => {
  vi.useFakeTimers();
  try {
    const events = { ...callbacks(), diagnostic: vi.fn() };
    const voice = await connectedWithFakeTimers(events);
    candidateAudio();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(diagnosed(events, "fail")).toEqual([
      {
        kind: "fail",
        code: "audio-commit-unacknowledged",
        ageMs: expect.any(Number),
        pendingCalls: 0,
        socketState: 1,
        lastProviderFrameAgoMs: expect.any(Number),
      },
    ]);
    voice.close();
    expect(diagnosed(events, "session-summary")).toEqual([
      {
        kind: "session-summary",
        ageMs: expect.any(Number),
        commits: 1,
        ackMedianMs: 0,
        ackMaxMs: 0,
        responses: 0,
        toolCalls: 0,
        toolResultsDropped: 0,
        accepted: 0,
        intercepted: 0,
        unanswered: 0,
        firstAudioMedianMs: undefined,
      },
    ]);
  } finally {
    vi.useRealTimers();
  }
});

it("summarizes acknowledged commit latency, responses and tool calls once per session", async () => {
  vi.useFakeTimers();
  try {
    const events = { ...callbacks(), diagnostic: vi.fn() };
    const voice = await connectedWithFakeTimers(events);
    const socket = sockets[0];
    for (const [index, delay] of [100, 300, 200].entries()) {
      const id = `noise-${index}`;
      candidateAudio();
      await vi.advanceTimersByTimeAsync(delay);
      socket.emit({ type: "input_audio_buffer.committed", item_id: id });
      socket.emit({
        type: "conversation.item.created",
        item: { id, type: "message", role: "user" },
      });
      // An empty transcript rejects the candidate, so no response is created.
      socket.emit({
        type: "conversation.item.input_audio_transcription.completed",
        item_id: id,
        transcript: "",
      });
    }
    acceptInput(socket, "Merhaba", "spoken");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "r1",
      call_id: "c1",
      name: "app_tool_call",
      arguments: "{}",
    });
    await vi.advanceTimersByTimeAsync(0);
    voice.close();
    voice.close();
    const summaries = diagnosed(events, "session-summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      commits: 4,
      ackMedianMs: 150,
      ackMaxMs: 300,
      responses: 1,
      toolCalls: 1,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("never puts transcripts, provider messages or tool arguments into a diagnostic", async () => {
  setup();
  const events = { ...callbacks(), diagnostic: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"), [{ role: "user", text: "PRIVATE-SEED" }]);
  const socket = sockets[0];
  acceptInput(socket, "PRIVATE-TRANSCRIPT");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: JSON.stringify({ query: "PRIVATE-ARGUMENT" }),
  });
  socket.emit({ type: "error", error: { code: "oops", message: "PRIVATE-MESSAGE" } });
  socket.onclose?.({ code: 1006, wasClean: false });
  expect(events.diagnostic.mock.calls.length).toBeGreaterThan(3);
  expect(JSON.stringify(events.diagnostic.mock.calls)).not.toMatch(/PRIVATE/);
});

const SPEECH_LOST = "Some of your speech was lost. Please say it again.";

function speechFrames(count: number, silence = 30) {
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < count; i++) pushFrame(speech);
  for (let i = 0; i < silence; i++) pushFrame(new Int16Array(1024));
}
const commitsOf = (socket: Socket) =>
  socket.sent().filter((event) => event.type === "input_audio_buffer.commit");

it("keeps Grok connected on a confirmed clear when the last provider frame was six seconds ago", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    const socket = sockets[0];
    candidateAudio();
    await vi.advanceTimersByTimeAsync(8_500);
    socket.emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(6_500);
    expect(socket.sent()).toContainEqual({ type: "input_audio_buffer.clear" });
    expect(socket.close).not.toHaveBeenCalled();

    candidateAudio();
    socket.emit({ type: "rate_limits.updated" });
    expect(commitsOf(socket)).toHaveLength(1);
    expect(events.error).not.toHaveBeenCalled();
    socket.emit({ type: "input_audio_buffer.cleared" });
    expect(commitsOf(socket)).toHaveLength(2);
    expect(events.error).toHaveBeenCalledExactlyOnceWith(SPEECH_LOST, false, {
      recoverable: true,
      code: "audio-commit-unacknowledged",
      speechLost: true,
    });
    socket.emit({ type: "input_audio_buffer.committed", item_id: "fresh" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "fresh",
      transcript: "merhaba",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("accepts Grok's delayed transcript before the clear is confirmed", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    const socket = sockets[0];
    candidateAudio();
    await vi.advanceTimersByTimeAsync(15_000);
    socket.emit({ type: "input_audio_buffer.committed", item_id: "delayed" });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "delayed",
      transcript: "merhaba",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(0);

    socket.emit({ type: "input_audio_buffer.cleared" });
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    expect(events.error).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("closes Grok when only earlier clears are acknowledged during commit recovery", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    const socket = sockets[0];
    voice.mute(true);
    voice.mute(false);
    candidateAudio();
    await vi.advanceTimersByTimeAsync(15_000);
    candidateAudio();
    socket.emit({ type: "input_audio_buffer.cleared" });
    socket.emit({ type: "input_audio_buffer.cleared" });
    expect(commitsOf(socket)).toHaveLength(1);
    expect(socket.close).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1500);
    expect(commitsOf(socket)).toHaveLength(1);
    expect(socket.close).toHaveBeenCalledOnce();
    expect(events.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), true, {
      recoverable: true,
      code: "audio-commit-unacknowledged",
      speechLost: true,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("adds a late recovery result as silent text context", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("xai", events, "tr");
  const status = 'Recovered tool status: {"requestId":"req-9","status":"done"}';
  expect(voice.addRecoveryContext(() => status)).toBe(false);
  await voice.connect(secret("xai"));
  expect(voice.addRecoveryContext(() => status)).toBe(true);
  expect(sockets[0].sent()).toContainEqual({
    type: "conversation.item.create",
    item: { type: "message", role: "assistant", content: [{ type: "output_text", text: status }] },
  });
  expect(sockets[0].sent().filter((event) => event.type === "response.create")).toHaveLength(0);
  expect(events.tool).not.toHaveBeenCalled();
  voice.close();
  expect(voice.addRecoveryContext(() => status)).toBe(false);
});

it("waits until Grok finishes responding and rechecks disclosure before sending late results", async () => {
  setup();
  const voice = new RealtimeVoice("xai", callbacks(), "tr");
  await voice.connect(secret("xai"));
  const socket = sockets[0];
  acceptInput(socket, "merhaba");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  let visible = true;
  const readStatus = vi.fn(() => (visible ? "Withheld outcome" : ""));
  expect(voice.addRecoveryContext(readStatus)).toBe(true);
  expect(voice.addRecoveryContext(() => "Visible outcome")).toBe(true);
  expect(readStatus).not.toHaveBeenCalled();
  expect(JSON.stringify(socket.sent())).not.toContain("Visible outcome");

  visible = false;
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(readStatus).toHaveBeenCalledOnce();
  expect(JSON.stringify(socket.sent())).toContain("Visible outcome");
  expect(JSON.stringify(socket.sent())).not.toContain("Withheld outcome");
  expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
  voice.close();
});

it("holds a candidate while a tool call is pending and commits it after the result is sent", async () => {
  setup();
  let settle!: (value: unknown) => void;
  const events = {
    ...callbacks(),
    tool: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          settle = resolve;
        }),
    ),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Ara");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: "{}",
  });
  expect(commitsOf(socket)).toHaveLength(1);
  speechFrames(9);
  expect(commitsOf(socket)).toHaveLength(1);
  settle({ ok: true });
  await vi.waitFor(() => expect(commitsOf(socket)).toHaveLength(2));
  const sent = socket.sent();
  const outputAt = sent.findIndex((event) => event.item?.type === "function_call_output");
  const secondCommit = sent.map((event) => event.type).lastIndexOf("input_audio_buffer.commit");
  expect(outputAt).toBeGreaterThan(-1);
  expect(secondCommit).toBeGreaterThan(outputAt);
  voice.close();
});

it("commits a spoken answer while present_choices waits for the owner, and resolves it", async () => {
  setup();
  let settle: ((value: unknown) => void) | undefined;
  const events = {
    ...callbacks(),
    tool: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          settle = resolve;
        }),
    ),
    interceptTranscript: vi.fn((text: string) => {
      settle?.({ kind: "answered", answer: text });
      return !!settle;
    }),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Hangisi?");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "choice",
    name: "present_choices",
    arguments: "{}",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(commitsOf(socket)).toHaveLength(1);
  acceptInput(socket, "ilki", "answer");
  expect(commitsOf(socket)).toHaveLength(2);
  expect(events.interceptTranscript).toHaveBeenCalledWith("ilki");
  await vi.waitFor(() =>
    expect(socket.sent()).toContainEqual(
      expect.objectContaining({
        type: "conversation.item.create",
        item: expect.objectContaining({ type: "function_call_output", call_id: "choice" }),
      }),
    ),
  );
  voice.close();
});

it("sends a long candidate as bounded appends before one commit", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  speechFrames(1000);
  const appends = sockets[0].sent().filter((event) => event.type === "input_audio_buffer.append");
  expect(appends.length).toBeGreaterThan(1);
  for (const append of appends) expect(String(append.audio).length).toBeLessThanOrEqual(100_000);
  expect(commitsOf(sockets[0])).toHaveLength(1);
  voice.close();
});

it("rejects a pending commit with speechLost when the provider reports an unrelated error", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    candidateAudio();
    sockets[0].emit({ type: "error", error: { code: "rate_limit_exceeded", message: "slow" } });
    expect(sockets[0].sent()).toContainEqual({ type: "input_audio_buffer.clear" });
    expect(events.error).toHaveBeenCalledExactlyOnceWith("slow", false, {
      recoverable: true,
      code: "rate_limit_exceeded",
      speechLost: true,
    });
    sockets[0].emit({ type: "input_audio_buffer.cleared" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(events.error).toHaveBeenCalledTimes(1);
    expect(sockets[0].close).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("clears a slow OpenAI commit and keeps the session when the provider is still alive (D4)", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "openai");
    candidateAudio();
    await vi.advanceTimersByTimeAsync(12_000);
    sockets[0].emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets[0].sent()).toContainEqual({ type: "input_audio_buffer.clear" });
    expect(events.error).toHaveBeenCalledExactlyOnceWith(SPEECH_LOST, false, {
      recoverable: true,
      code: "audio-commit-unacknowledged",
      speechLost: true,
    });
    expect(sockets[0].close).not.toHaveBeenCalled();
    // The next candidate waits for the clear acknowledgement, then goes out normally.
    candidateAudio();
    expect(commitsOf(sockets[0])).toHaveLength(1);
    sockets[0].emit({ type: "input_audio_buffer.cleared" });
    expect(commitsOf(sockets[0])).toHaveLength(2);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a 62 s monologue as one committed candidate", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  speechFrames(3000);
  expect(commitsOf(sockets[0])).toHaveLength(1);
  const sent = sockets[0].sent().filter((event) => event.type === "input_audio_buffer.append");
  // 3000 frames of 1024 samples, as base64 of 16-bit samples: one candidate holds all of it.
  expect(sent.reduce((sum, event) => sum + String(event.audio).length, 0)).toBeGreaterThan(
    8_000_000,
  );
  voice.close();
});

it("sends the last minute only once at the three-minute turn cap", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  try {
    const frames = 4250;
    speechFrames(frames, 0);
    expect(commitsOf(sockets[0])).toHaveLength(1);
    const sent = sockets[0].sent().filter((event) => event.type === "input_audio_buffer.append");
    const bytes = sent.reduce((total, event) => total + atob(String(event.audio)).length, 0);
    expect(bytes).toBeGreaterThanOrEqual(180 * 24_000 * 2);
    expect(bytes).toBeLessThanOrEqual(frames * 1024 * 2);
  } finally {
    voice.close();
  }
});

it("tells the owner when a queued candidate is dropped instead of dropping it silently", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  for (let i = 0; i < 3; i++) speechFrames(9);
  expect(events.error).not.toHaveBeenCalled();
  speechFrames(9);
  expect(events.error).toHaveBeenCalledExactlyOnceWith(SPEECH_LOST, false, {
    recoverable: true,
    code: "speech-dropped",
    speechLost: true,
  });
  voice.close();
});

const asked = (getUserMedia: unknown) =>
  (getUserMedia as ReturnType<typeof vi.fn>).mock.calls.map(
    ([constraints]) => constraints.audio.deviceId?.exact,
  );

it.each([
  ["opens", ["desk", "usb"], ""],
  ["cannot open", ["desk", "usb", "desk"], MICROPHONE_KEPT_NOTICE],
])(
  "applies a microphone chosen while another one opens, when it %s",
  async (_name, opened, says) => {
    const getUserMedia = setup();
    const granted = Promise.withResolvers<typeof stream>();
    getUserMedia.mockImplementationOnce(() => granted.promise);
    if (says) {
      getUserMedia.mockImplementationOnce(async () => {
        throw new DOMException("gone", "NotFoundError");
      });
    }
    const events = { ...callbacks(), microphoneNotice: vi.fn() };
    const voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"), [], { deviceId: "desk" });
    await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
    // Only the latest choice counts.
    void voice.switchMicrophone("headset");
    void voice.switchMicrophone("usb");
    granted.resolve(stream);
    await connecting;
    expect(asked(getUserMedia)).toEqual(opened);
    expect(events.microphoneNotice).toHaveBeenLastCalledWith(says, "usb");
    expect(events.error).not.toHaveBeenCalled();
    voice.close();
  },
);

it("connects with the newer microphone when the older one cannot open", async () => {
  const getUserMedia = setup();
  const refused = Promise.withResolvers<typeof stream>();
  getUserMedia.mockImplementationOnce(() => refused.promise);
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  const connecting = voice.connect(secret("openai"), [], { deviceId: "desk" });
  await vi.waitFor(() => expect(getUserMedia).toHaveBeenCalledOnce());
  void voice.switchMicrophone("usb");
  refused.reject(new DOMException("gone", "NotFoundError"));
  await connecting;
  expect(asked(getUserMedia)).toEqual(["desk", "usb"]);
  voice.close();
});

it("opens the newer microphone when the older one hangs, and stops the older one when it is late", async () => {
  const getUserMedia = setup();
  const late = Promise.withResolvers<typeof stream>();
  const lateTrack = { ...track, stop: vi.fn() };
  getUserMedia.mockImplementationOnce(() => late.promise);
  vi.useFakeTimers();
  // Uses the real microphone lock, which the hung attempt must give back.
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  try {
    const connecting = voice.connect(secret("openai"), [], { deviceId: "desk" });
    await vi.advanceTimersByTimeAsync(0);
    void voice.switchMicrophone("usb");
    await vi.advanceTimersByTimeAsync(VOICE_MICROPHONE_STEP_MS);
    await connecting;
    expect(asked(getUserMedia)).toEqual(["desk", "usb"]);
    late.resolve({ getTracks: () => [lateTrack], getAudioTracks: () => [lateTrack] });
    await vi.advanceTimersByTimeAsync(0);
    expect(lateTrack.stop).toHaveBeenCalled();
  } finally {
    voice.close();
    vi.useRealTimers();
  }
});

it("tries each microphone choice once, and again when it is chosen again", async () => {
  const getUserMedia = setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"), [], { deviceId: "desk" });
  getUserMedia.mockClear();
  getUserMedia.mockImplementationOnce(async () => {
    throw new DOMException("gone", "NotFoundError");
  });
  await Promise.all(["usb", "headset", "camera"].map((id) => voice.switchMicrophone(id)));
  expect(asked(getUserMedia)).toEqual(["camera", "desk"]);
  await voice.switchMicrophone("camera");
  expect(asked(getUserMedia)).toEqual(["camera", "desk", "camera"]);
  voice.close();
});

it("does not say that a reply was cut off when its audio had ended", async () => {
  setup();
  vi.useFakeTimers();
  let hang = false;
  vi.stubGlobal(
    "AudioContext",
    class extends Context {
      setSinkId = () => (hang ? new Promise<void>(() => {}) : Promise.resolve());
    },
  );
  try {
    const events = { ...callbacks(), replyCutOff: vi.fn() };
    const voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"));
    await vi.advanceTimersByTimeAsync(0);
    await connecting;
    voice.speak("Agent finished.");
    sockets[0].emit({ type: "response.created", response: { id: "r1" } });
    sockets[0].emit({
      type: "response.output_audio.delta",
      response_id: "r1",
      item_id: "r1",
      content_index: 0,
      delta: "AAA=",
    });
    sockets[0].emit({ type: "response.done", response: { id: "r1", output: [] } });
    // The output never says that the sound ended, but its clock does.
    contexts[1].currentTime = 10;
    hang = true;
    const { saveVoiceSettings, loadVoiceSettings } = await import("./voiceSettings");
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
    expect(contexts).toHaveLength(3);
    expect(events.replyCutOff).not.toHaveBeenCalled();
    expect(events.playback).toHaveBeenLastCalledWith(false);
    expect(voice.quiet).toBe(true);
    voice.close();
  } finally {
    localStorage.removeItem("bycoda.voice");
    vi.useRealTimers();
  }
});

it("says each time that a reply was cut off and plays the next one on the replacement", async () => {
  setup();
  vi.useFakeTimers();
  let hang = false;
  vi.stubGlobal(
    "AudioContext",
    class extends Context {
      setSinkId = () => (hang ? new Promise<void>(() => {}) : Promise.resolve());
    },
  );
  try {
    const events = { ...callbacks(), speakerNotice: vi.fn(), replyCutOff: vi.fn() };
    const voice = new RealtimeVoice("openai", events, "tr");
    const connecting = voice.connect(secret("openai"));
    await vi.advanceTimersByTimeAsync(0);
    await connecting;
    const reply = (id: string) => {
      voice.speak("Agent finished.");
      sockets[0].emit({ type: "response.created", response: { id } });
      sockets[0].emit({
        type: "response.output_audio.delta",
        response_id: id,
        item_id: id,
        content_index: 0,
        delta: "AAA=",
      });
    };
    reply("r1");
    const player = contexts[1].createBufferSource.mock.results[0].value;
    hang = true;
    const { saveVoiceSettings, loadVoiceSettings } = await import("./voiceSettings");
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
    expect(player.stop).toHaveBeenCalled();
    expect(contexts[1].close).toHaveBeenCalled();
    // The model hears how much was played, on the clock of the output that played it.
    expect(sockets[0].sent()).toContainEqual({
      type: "conversation.item.truncate",
      item_id: "r1",
      content_index: 0,
      audio_end_ms: 0,
    });
    expect(events.speakerNotice).toHaveBeenCalledWith(
      VOICE_OUTPUT_NOTICES.selected,
      "desk-speaker",
    );
    expect(events.playback).toHaveBeenLastCalledWith(false);
    sockets[0].emit({ type: "response.done", response: { id: "r1", output: [] } });
    reply("r2");
    expect(contexts[2].createBufferSource).toHaveBeenCalledOnce();
    expect(events.error).not.toHaveBeenCalled();
    // The same speaker gets stuck again during a reply.
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "" });
    await vi.advanceTimersByTimeAsync(0);
    saveVoiceSettings({ ...loadVoiceSettings(), speakerOutputId: "desk-speaker" });
    await vi.advanceTimersByTimeAsync(VOICE_OUTPUT_SWITCH_MS);
    expect(events.replyCutOff).toHaveBeenCalledTimes(2);
    expect(contexts).toHaveLength(4);
    voice.close();
  } finally {
    localStorage.removeItem("bycoda.voice");
    vi.useRealTimers();
  }
});

it("ends a held long turn when the microphone is switched instead of joining it to the next turn", async () => {
  setup();
  const voice = new RealtimeVoice("openai", callbacks(), "tr");
  await voice.connect(secret("openai"));
  speechFrames(3000, 0);
  expect(commitsOf(sockets[0])).toHaveLength(0);
  await voice.switchMicrophone("usb-mic");
  expect(commitsOf(sockets[0])).toHaveLength(1);
  speechFrames(9);
  sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "a" });
  expect(commitsOf(sockets[0])).toHaveLength(1);
  voice.close();
});

it("resumes OpenAI commits after an unrelated event when no clear acknowledgement arrives", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "openai");
    candidateAudio();
    await vi.advanceTimersByTimeAsync(12_000);
    sockets[0].emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sockets[0].sent()).toContainEqual({ type: "input_audio_buffer.clear" });
    candidateAudio();
    expect(commitsOf(sockets[0])).toHaveLength(1);
    // The next unrelated provider frame releases the fence.
    sockets[0].emit({ type: "rate_limits.updated" });
    expect(commitsOf(sockets[0])).toHaveLength(2);
    sockets[0].emit({ type: "input_audio_buffer.committed", item_id: "n" });
    expect(events.error).toHaveBeenCalledTimes(1);
    expect(sockets[0].close).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("releases the OpenAI clear fence by timer when the provider stays silent", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "openai");
    candidateAudio();
    await vi.advanceTimersByTimeAsync(12_000);
    sockets[0].emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(3_000);
    candidateAudio();
    expect(commitsOf(sockets[0])).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(commitsOf(sockets[0])).toHaveLength(2);
    expect(sockets[0].close).not.toHaveBeenCalled();
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("deletes the stale item OpenAI inserts for a cleared commit", async () => {
  vi.useFakeTimers();
  try {
    const voice = await connectedWithFakeTimers(callbacks(), "openai");
    candidateAudio();
    await vi.advanceTimersByTimeAsync(12_000);
    sockets[0].emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(3_000);
    sockets[0].emit({
      type: "conversation.item.added",
      item: { id: "stale", type: "message", role: "user" },
    });
    expect(sockets[0].sent()).toContainEqual({
      type: "conversation.item.delete",
      item_id: "stale",
    });
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a pending commit when the provider error belongs to a response", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events);
    candidateAudio();
    sockets[0].emit({
      type: "error",
      response_id: "r9",
      error: { code: "rate_limit_exceeded", message: "slow" },
    });
    expect(sockets[0].sent()).not.toContainEqual({ type: "input_audio_buffer.clear" });
    expect(events.error).toHaveBeenCalledExactlyOnceWith("slow", false, {
      recoverable: true,
      code: "rate_limit_exceeded",
    });
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a new response active when an old response reports a late error", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  try {
    acceptInput(socket, "First turn", "first-input");
    socket.emit({ type: "response.created", response: { id: "old" } });
    socket.emit({ type: "response.done", response: { id: "old", output: [] } });
    acceptInput(socket, "Second turn", "second-input");
    socket.emit({ type: "response.created", response: { id: "current" } });
    socket.emit({
      type: "error",
      response_id: "old",
      error: { code: "rate_limit_exceeded", message: "slow" },
    });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "current",
      call_id: "current-call",
      name: "app_context",
      arguments: "{}",
    });
    await vi.waitFor(() => expect(events.tool).toHaveBeenCalledWith("app_context", {}));
    expect(events.error).not.toHaveBeenCalled();
  } finally {
    voice.close();
  }
});

it("never binds OpenAI's stale events for a dropped commit to the next commit", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "openai");
    const socket = sockets[0];
    candidateAudio();
    await vi.advanceTimersByTimeAsync(12_000);
    socket.emit({ type: "rate_limits.updated" });
    await vi.advanceTimersByTimeAsync(3_000);
    candidateAudio();
    // An unrelated frame releases the fence, so the next candidate is committed.
    socket.emit({ type: "rate_limits.updated" });
    expect(commitsOf(socket)).toHaveLength(2);
    // The dropped commit's late events arrive first and are consumed as stale.
    socket.emit({ type: "input_audio_buffer.committed", item_id: "stale" });
    socket.emit({
      type: "conversation.item.added",
      item: { id: "stale", type: "message", role: "user" },
    });
    expect(socket.sent()).toContainEqual({ type: "conversation.item.delete", item_id: "stale" });
    // The new candidate's own events bind and its transcript is accepted.
    socket.emit({ type: "input_audio_buffer.committed", item_id: "fresh" });
    socket.emit({
      type: "conversation.item.added",
      item: { id: "fresh", type: "message", role: "user" },
    });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "fresh",
      transcript: "merhaba",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("merhaba");
    expect(socket.sent()).not.toContainEqual({
      type: "conversation.item.delete",
      item_id: "fresh",
    });
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

async function dropTwoCommitsWithoutCleared(events: ReturnType<typeof callbacks>) {
  const voice = await connectedWithFakeTimers(events, "openai");
  const socket = sockets[0];
  candidateAudio();
  await vi.advanceTimersByTimeAsync(12_000);
  socket.emit({ type: "rate_limits.updated" });
  await vi.advanceTimersByTimeAsync(3_000);
  candidateAudio();
  socket.emit({ type: "rate_limits.updated" });
  expect(commitsOf(socket)).toHaveLength(2);
  // The provider never processed the first commit: the second one's events are eaten as stale.
  socket.emit({ type: "input_audio_buffer.committed", item_id: "b" });
  socket.emit({
    type: "conversation.item.added",
    item: { id: "b", type: "message", role: "user" },
  });
  await vi.advanceTimersByTimeAsync(12_000);
  socket.emit({ type: "rate_limits.updated" });
  await vi.advanceTimersByTimeAsync(3_000);
  return { voice, socket };
}

it("does not mark a dropped commit stale again when its own events were already consumed", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const { voice, socket } = await dropTwoCommitsWithoutCleared(events);
    const lost = { recoverable: true, code: "audio-commit-unacknowledged", speechLost: true };
    expect(events.error).toHaveBeenCalledTimes(2);
    expect(events.error).toHaveBeenLastCalledWith(SPEECH_LOST, false, lost);
    const marker = (voice as unknown as { staleCommits?: { committed: number; items: number } })
      .staleCommits;
    expect((marker?.committed ?? 0) + (marker?.items ?? 0)).toBeLessThanOrEqual(1);
    // The third commit is acknowledged and its transcript accepted.
    candidateAudio();
    socket.emit({ type: "rate_limits.updated" });
    expect(commitsOf(socket)).toHaveLength(3);
    socket.emit({ type: "input_audio_buffer.committed", item_id: "c" });
    socket.emit({
      type: "conversation.item.added",
      item: { id: "c", type: "message", role: "user" },
    });
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "c",
      transcript: "selam",
    });
    expect(events.transcript).toHaveBeenCalledExactlyOnceWith("selam");
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("asks again once when an accepted transcript gets no response within 4 s", async () => {
  vi.useFakeTimers();
  try {
    const events = { ...callbacks(), diagnostic: vi.fn() };
    const voice = await connectedWithFakeTimers(events);
    const socket = sockets[0];
    const creates = () => socket.sent().filter((event) => event.type === "response.create");
    acceptInput(socket, "Duydun mu beni?");
    expect(creates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(creates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(creates()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(creates()).toHaveLength(2);
    voice.close();
    expect(diagnosed(events, "session-summary")[0]).toMatchObject({
      accepted: 1,
      intercepted: 0,
      unanswered: 1,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("ends a re-asked turn that still gets no response in a recoverable lost-speech failure", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    await connectedWithFakeTimers(events);
    const socket = sockets[0];
    acceptInput(socket, "Duydun mu beni?");
    await vi.advanceTimersByTimeAsync(4_000);
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(2);
    expect(events.error).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(events.error).toHaveBeenCalledExactlyOnceWith(expect.any(String), true, {
      recoverable: true,
      code: "response-not-started",
      speechLost: true,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("does not retry an accepted transcript whose response started", async () => {
  vi.useFakeTimers();
  try {
    const events = { ...callbacks(), diagnostic: vi.fn() };
    const voice = await connectedWithFakeTimers(events);
    const socket = sockets[0];
    acceptInput(socket, "Merhaba");
    socket.emit({ type: "response.created", response: { id: "r1" } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(socket.sent().filter((event) => event.type === "response.create")).toHaveLength(1);
    voice.close();
    expect(diagnosed(events, "session-summary")[0]).toMatchObject({
      accepted: 1,
      unanswered: 0,
    });
  } finally {
    vi.useRealTimers();
  }
});

it("waits at most 2 s for an xAI cancel without a response id, then answers", async () => {
  vi.useFakeTimers();
  try {
    const voice = await connectedWithFakeTimers(callbacks(), "xai");
    const socket = sockets[0];
    const creates = () => socket.sent().filter((event) => event.type === "response.create");
    acceptInput(socket, "Birinci", "input1");
    expect(creates()).toHaveLength(1);
    acceptInput(socket, "İkinci", "input2");
    expect(creates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(creates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(creates()).toHaveLength(2);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("reports the outcome of a tool whose result arrived after the session closed", async () => {
  setup();
  let settle!: (value: unknown) => void;
  const events = {
    ...callbacks(),
    tool: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          settle = resolve;
        }),
    ),
    toolDropped: vi.fn(),
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Ara");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: JSON.stringify({ requestId: "req-7", query: "PRIVATE" }),
  });
  voice.close();
  // Closing aborts the call, so its outcome is uncertain, whatever the tool later returns.
  settle({ status: "accepted", secret: "PRIVATE-RESULT" });
  await vi.waitFor(() => expect(events.toolDropped).toHaveBeenCalledOnce());
  expect(events.toolDropped).toHaveBeenCalledWith({
    tool: "app_tool_call",
    requestId: "req-7",
    status: "uncertain",
  });
});

it("resumes a cut request as owner input with the normal talker tools", async () => {
  setup();
  const events = callbacks();
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  const before = socket.sent().length;
  voice.resumeTurn("Check my calendar");
  voice.resumeTurn("Check my calendar");
  expect(socket.sent().slice(before)).toEqual([
    {
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Check my calendar" }],
      },
    },
    { type: "response.create" },
  ]);
  socket.emit({ type: "response.created", response: { id: "resumed" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "resumed",
    call_id: "delegate",
    name: "ask_assistant",
    arguments: '{"request":"Check my calendar"}',
  });
  await vi.waitFor(() =>
    expect(events.tool).toHaveBeenCalledExactlyOnceWith("ask_assistant", {
      request: "Check my calendar",
    }),
  );
  expect(events.transcript).not.toHaveBeenCalled();
  voice.close();
});

it("denies tools in lost-speech notices and permits them on fresh owner speech", async () => {
  vi.useFakeTimers();
  const events = callbacks();
  const voice = await connectedWithFakeTimers(events);
  const socket = sockets[0];
  try {
    voice.speak("The connection dropped.", false, { notice: true });
    expect(socket.sent().at(-1)).toMatchObject({ response: { tool_choice: "none" } });
    socket.emit({ type: "response.created", response: { id: "notice" } });
    candidateInput(socket, "owner-input");
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "notice",
      call_id: "stale",
      name: "ask_assistant",
      arguments: '{"request":"Do not run"}',
    });
    await vi.advanceTimersByTimeAsync(0);
    socket.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "owner-input",
      transcript: "Run my task",
    });
    socket.emit({ type: "response.done", response: { id: "notice", output: [] } });
    expect(events.transcript).toHaveBeenLastCalledWith("Run my task");
    await vi.advanceTimersByTimeAsync(0);
    expect(events.error).not.toHaveBeenCalled();
    expect(events.tool).not.toHaveBeenCalled();
    socket.emit({ type: "response.created", response: { id: "owner" } });
    socket.emit({
      type: "response.function_call_arguments.done",
      response_id: "owner",
      call_id: "owner-call",
      name: "ask_assistant",
      arguments: '{"request":"Run my task"}',
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(events.tool).toHaveBeenLastCalledWith("ask_assistant", { request: "Run my task" });
  } finally {
    voice.close();
  }
});

it("cancels the late created event of an abandoned request and never runs its tools", async () => {
  vi.useFakeTimers();
  try {
    const events = callbacks();
    const voice = await connectedWithFakeTimers(events, "xai");
    const socket = sockets[0];
    acceptInput(socket, "Birinci", "input1");
    acceptInput(socket, "İkinci", "input2");
    await vi.advanceTimersByTimeAsync(2_000);
    const creates = () => socket.sent().filter((event) => event.type === "response.create");
    expect(creates()).toHaveLength(2);
    const call = (responseId: string, callId: string) =>
      socket.emit({
        type: "response.function_call_arguments.done",
        response_id: responseId,
        call_id: callId,
        name: "app_context",
        arguments: "{}",
      });
    // The cancelled request's response shows up late; it must not match the new request.
    socket.emit({ type: "response.created", response: { id: "late" } });
    call("late", "c-late");
    socket.emit({ type: "response.created", response: { id: "fresh" } });
    call("fresh", "c-fresh");
    await vi.advanceTimersByTimeAsync(0);
    expect(events.tool).toHaveBeenCalledTimes(1);
    expect(
      socket.sent().filter((event) => event.type === "response.cancel").length,
    ).toBeGreaterThan(0);
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("ignores the assistant's own echoed words in OpenAI partials and transcripts while allowing real barge-in", async () => {
  setup();
  const activate = vi.fn();
  const consumeOwnerTranscript = vi.fn(() => false);
  const events = {
    ...callbacks(),
    partial: vi.fn(),
    consumeOwnerTranscript,
    captureTurn: () => activate,
  };
  const voice = new RealtimeVoice("openai", events, "tr");
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Anlat");
  activate.mockClear();
  consumeOwnerTranscript.mockClear();
  events.transcript.mockClear();
  events.turnStart.mockClear();
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.output_audio_transcript.delta",
    response_id: "r1",
    delta: "Bugün hava çok güzel dışarı çıkmak için harika bir gün.",
  });
  socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
  const player = contexts[1].createBufferSource.mock.results[0].value;
  expect(events.playback).toHaveBeenLastCalledWith(true);

  candidateInput(socket, "echo1");
  expect(contexts[1].suspend).toHaveBeenCalledOnce();
  socket.emit({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "echo1",
    delta: "bugün hava çok güzel dışarı",
  });
  expect(events.partial).not.toHaveBeenCalled();
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "echo1",
    transcript: "bugün hava çok güzel dışarı çıkmak için",
  });
  expect(activate).not.toHaveBeenCalled();
  expect(events.transcript).not.toHaveBeenCalled();
  expect(consumeOwnerTranscript).not.toHaveBeenCalled();
  expect(contexts[1].resume).toHaveBeenCalledTimes(2);
  expect(player.stop).not.toHaveBeenCalled();
  expect(socket.sent().filter((event) => event.type === "response.cancel")).toHaveLength(0);

  acceptInput(socket, "dur testleri çalıştır önce", "barge1");
  expect(activate).toHaveBeenCalledOnce();
  expect(events.transcript).toHaveBeenCalledExactlyOnceWith("dur testleri çalıştır önce");
  expect(player.stop).toHaveBeenCalledOnce();
  expect(socket.sent().filter((event) => event.type === "response.cancel")).toHaveLength(1);
  voice.close();
});

it("filters non-speech tags from OpenAI and local preview partials without triggering side effects", async () => {
  setup();
  const events = { ...callbacks(), partial: vi.fn(), captureTurn: vi.fn(() => vi.fn()) };
  const voice = new RealtimeVoice("openai", events, "en", undefined, undefined, "", "auto", {
    localPreview: { natural: false },
  });
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  pushFrame(new Int16Array(1024));
  localPreview.show!("[cough]");
  expect(events.partial).not.toHaveBeenCalled();
  localPreview.show!("open the file");
  expect(events.partial).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "open the file", final: false }),
  );
  expect(events.transcript).not.toHaveBeenCalled();
  expect(events.tool).not.toHaveBeenCalled();
  expect(socket.sent().some((event) => event.type === "response.create")).toBe(false);

  voice.mute(true);
  voice.mute(false);
  candidateInput(socket, "noise-only");
  socket.emit({
    type: "conversation.item.input_audio_transcription.delta",
    item_id: "noise-only",
    delta: "[breathing]",
  });
  expect(events.partial).toHaveBeenLastCalledWith(undefined);
  voice.close();
});

it("cancels an uncreated response, clears stale watchdogs, and suppresses notices when consumeOwnerTranscript handles a turn", async () => {
  vi.useFakeTimers();
  try {
    let consume = false;
    const events = {
      ...callbacks(),
      consumeOwnerTranscript: vi.fn(() => consume),
    };
    const voice = await connectedWithFakeTimers(events, "openai");
    const socket = sockets[0];
    const creates = () => socket.sent().filter((event) => event.type === "response.create");

    acceptInput(socket, "İlk soru", "turn1");
    expect(creates()).toHaveLength(1);
    voice.speak("The connection dropped.", false, { notice: true });

    consume = true;
    events.consumeOwnerTranscript.mockClear();
    acceptInput(socket, "Tam ekran yap", "turn2");
    expect(events.consumeOwnerTranscript).toHaveBeenCalledExactlyOnceWith("Tam ekran yap");
    expect(creates()).toHaveLength(1);

    socket.emit({ type: "response.created", response: { id: "late-turn1" } });
    expect(socket.sent()).toContainEqual(
      expect.objectContaining({ type: "response.cancel", response_id: "late-turn1" }),
    );
    socket.emit({ type: "response.done", response: { id: "late-turn1", output: [] } });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(creates()).toHaveLength(1);
    expect(events.error).not.toHaveBeenCalled();
    expect(events.state).toHaveBeenLastCalledWith("listening");
    voice.close();
  } finally {
    vi.useRealTimers();
  }
});

it("continues OpenAI live partials and ongoing listening while a tool executes", async () => {
  setup();
  let finishTool!: (value: unknown) => void;
  const events = {
    ...callbacks(),
    partial: vi.fn(),
    tool: vi.fn(
      () =>
        new Promise<unknown>((resolve) => {
          finishTool = resolve;
        }),
    ),
  };
  const voice = new RealtimeVoice("openai", events, "en", undefined, undefined, "", "auto", {
    localPreview: { natural: false },
  });
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Run the build", "turn1");
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({
    type: "response.function_call_arguments.done",
    response_id: "r1",
    call_id: "c1",
    name: "app_tool_call",
    arguments: "{}",
  });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });

  localPreview.show!("also check tests");
  expect(events.partial).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "also check tests", final: false }),
  );
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
  expect(commitsOf(socket)).toHaveLength(1);

  finishTool({ ok: true });
  await vi.waitFor(() => expect(commitsOf(socket)).toHaveLength(2));
  socket.emit({ type: "input_audio_buffer.committed", item_id: "turn2" });
  socket.emit({
    type: "conversation.item.input_audio_transcription.completed",
    item_id: "turn2",
    transcript: "Also check tests",
  });
  expect(events.transcript).toHaveBeenLastCalledWith("Also check tests");
  expect(events.partial).toHaveBeenLastCalledWith(undefined);
  voice.close();
});

it("discards an unsubmitted speech fragment when playback begins with allowBargeIn disabled", async () => {
  setup();
  const events = { ...callbacks(), partial: vi.fn() };
  const voice = new RealtimeVoice("openai", events, "en", undefined, undefined, "", "auto", {
    allowBargeIn: false,
    localPreview: { natural: false },
  });
  await voice.connect(secret("openai"));
  const socket = sockets[0];
  acceptInput(socket, "Speak", "turn1");
  const speech = Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 24000)),
  );
  for (let i = 0; i < 9; i++) pushFrame(speech);
  socket.emit({ type: "response.created", response: { id: "r1" } });
  socket.emit({ type: "response.output_audio.delta", response_id: "r1", delta: "AAA=" });
  socket.emit({ type: "response.done", response: { id: "r1", output: [] } });
  expect(contexts[1].suspend).not.toHaveBeenCalled();
  contexts[1].createBufferSource.mock.results[0].value.onended?.();
  for (let i = 0; i < 30; i++) pushFrame(new Int16Array(1024));
  expect(commitsOf(socket)).toHaveLength(1);
  voice.close();
});
