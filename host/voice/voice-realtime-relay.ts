import { randomUUID } from "node:crypto";
import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import { WebSocket } from "ws";
import {
  VOICE_RELAY_IN_RATE,
  VOICE_RELAY_MAX_AUDIO_BASE64,
  VOICE_RELAY_OUT_RATE,
  VOICE_RELAY_TEXT_MAX,
  type VoiceCallSettings,
  type VoiceRelayEvent,
  type VoiceRelayNextResult,
} from "../../src/shared/model/host-contracts/voice";
import {
  realtimeSessionPayload,
  type RealtimeProvider,
} from "../../src/shared/model/voice-realtime/realtimeSession";
import { VoiceVad, type PauseVerdict } from "../../src/shared/model/voice-realtime/voiceVad";
import {
  ASK_ASSISTANT_MAX_REQUEST,
  TALKER_TOOLS,
  voiceRelayInstructions,
} from "../../src/shared/model/voice-realtime/voiceRelay";
import {
  askOutput,
  silenceRefusal,
  stopOutput,
} from "../../src/shared/model/voice-realtime/talkerCalls";
import type { WorkState } from "../../src/shared/model/voice-realtime/talkerWork";
import { voicePauseKind } from "../../src/shared/model/voice-realtime/voiceStopWords";
import { TELL_MAX_AGE_MS } from "../../src/shared/model/voice-realtime/talkerWork";
import { assertAssistantThreadScope } from "../sessions/session-authority";
import type { HostDomainContext } from "../domains/context";
import type { RealtimeSecret } from "./voice";
import { DEFAULT_VOICE_CALL_SETTINGS } from "./voice-call-settings";
import { PauseLease, type PauseDetector } from "./voice-pause-lease";
import { HeardReplies } from "./voice-relay-heard";
import {
  RELAY_DIALOGUE_TURNS,
  relayFailure,
  RelayWork,
  type RelayTalker,
  type RelayWorkDependencies,
} from "./voice-relay-work";
import { VoiceToolError } from "./voice-tool-error";

/** Long-poll bound of `voice.realtime.next`. */
export const RELAY_NEXT_WAIT_MS = 1_000;
/** The phone polls at least every second; this long without any call means it is gone. */
export const RELAY_PHONE_SILENCE_MS = 20_000;
/** No spoken turn, reply or tool for this long ends the call, like the local call's idle limit. */
export const RELAY_CONVERSATION_IDLE_MS = 5 * 60_000;
/** A stalled provider response that emits neither progress nor completion fails after this. */
export const RELAY_RESPONSE_TIMEOUT_MS = 60_000;
/** Reconnecting within this window after a dropped or replaced session carries the call recap. */
export const RELAY_RECONNECT_RECAP_MS = 3 * 60_000;
/**
 * Providers cap one realtime session at about 60 minutes. At this age the relay renews it: a new
 * provider session with the same voice and settings, carrying a recap of the call, under the same lease.
 */
export const RELAY_ROTATE_AFTER_MS = 55 * 60_000;
/** @deprecated The lease itself no longer expires at this age; see {@link RELAY_ROTATE_AFTER_MS}. */
export const RELAY_MAX_LIFETIME_MS = RELAY_ROTATE_AFTER_MS;
/** A renewal happens only if the owner spoke or typed this recently; otherwise the call ends as expired. */
export const RELAY_ROTATION_ACTIVITY_MS = 15 * 60_000;
/** The switch waits for the reply in progress at most this long, then cuts it at what was heard. */
export const RELAY_ROTATION_MAX_WAIT_MS = 2 * 60_000;
/** A renewal that could not open is tried again after this... */
export const RELAY_ROTATION_RETRY_MS = 30_000;
/** ...until the provider session is this old; then the call ends as expired. */
export const RELAY_PROVIDER_MAX_MS = 59 * 60_000;
/** The replaced provider socket still delivers the last spoken turn's transcript for this long. */
export const RELAY_ROTATION_DRAIN_MS = 5_000;
/** The recap carried into a renewed session: the most recent turns, each and in total bounded. */
export const RELAY_RECAP_TURNS = 16;
export const RELAY_RECAP_TURN_CHARS = 500;
export const RELAY_RECAP_MAX_CHARS = 4_000;
/**
 * Spoken barge-in: speech that starts while a reply plays must stay this loud for this long after the
 * VAD's (already stricter) onset before the reply is cut, so echo residue and short blips never cut it.
 */
export const RELAY_BARGE_IN_CONFIRM_MS = 190;
/** Frame RMS (full scale 1) that counts toward a barge-in. */
export const RELAY_BARGE_IN_MIN_RMS = 0.02;
/** Phone playback after the provider finished still counts as the reply for this much longer. */
export const RELAY_PLAYBACK_TAIL_MS = 300;
/** A cancelled response that never reports `response.done` stops blocking the next turn after this. */
export const RELAY_CANCEL_SETTLE_MS = 2_000;
/** Turns (spoken or typed) waiting for the response in flight; one response is in flight at a time. */
export const RELAY_MAX_PENDING_TURNS = 8;
/** Revocation is also noticed while the phone is quiet. */
export const RELAY_AUTHORITY_CHECK_MS = 10_000;
/** Queued, unacknowledged downlink (base64 characters); a phone that stops reading ends the call. */
export const RELAY_MAX_QUEUED_CHARS = 8_000_000;
/** Opening the provider socket and confirming the session. */
export const RELAY_CONNECT_TIMEOUT_MS = 20_000;
/** Uplink may run ahead of real time by this burst, then at most 1.5× real time. */
const UPLINK_BURST_SAMPLES = VOICE_RELAY_IN_RATE * 5;
const UPLINK_RATE_FACTOR = 1.5;
/** The VAD works on 64 ms frames, as on the desktop and the phone. */
const VAD_FRAME = 1024;
const VAD_FRAME_MS = (VAD_FRAME / VOICE_RELAY_IN_RATE) * 1000;
const MAX_PHONE_TURN_SECONDS = 60;
/** The detector uses no more of the speech than its end. */
const PAUSE_CHECK_SECONDS = 8;
/** One provider append stays far below its 15 MiB message limit. */
const APPEND_SAMPLES = VOICE_RELAY_OUT_RATE * 5;
const MAX_TOOL_OUTPUT = 16_000;
const TRANSCRIPT_MAX = 16_000;
const FATAL_PROVIDER_ERROR =
  /session_expired|session.*limit|authentication|invalid_api_key|invalid.*(?:key|credential)|insufficient_quota|quota|billing|payment|unauthori[sz]ed|forbidden|\b(?:401|402|403)\b/i;

function boundedToolOutput(
  payload: Record<string, string>,
  field: "reply" | "error",
  value: string,
): string {
  if (value.length <= MAX_TOOL_OUTPUT) {
    const output = JSON.stringify({ ...payload, [field]: value });
    if (output.length <= MAX_TOOL_OUTPUT) return output;
  }
  const truncated = (limit: number) =>
    JSON.stringify({ ...payload, [field]: truncateGraphemes(value, limit, ""), truncated: true });
  // JSON escaping can expand the text. Find a fitting grapheme prefix, then send a complete object.
  let output = truncated(0);
  let low = 1;
  let high = MAX_TOOL_OUTPUT;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = truncated(mid);
    if (candidate.length > MAX_TOOL_OUTPUT) high = mid - 1;
    else {
      output = candidate;
      low = mid + 1;
    }
  }
  return output;
}

export type RelayEndReason = Extract<VoiceRelayEvent, { type: "ended" }>["reason"];

/** The minimal socket surface used here; `ws` implements it and tests replace it. */
export type RelaySocket = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  on(event: "open", listener: () => void): unknown;
  on(event: "message", listener: (data: unknown) => void): unknown;
  on(event: "close", listener: (code: number) => void): unknown;
  on(event: "error", listener: (error: Error) => void): unknown;
};

export type VoiceRelayDependencies = RelayWorkDependencies & {
  /** Mints the 60-second provider credential on this computer; it never leaves the Host. */
  secret(provider: RealtimeProvider): Promise<RealtimeSecret>;
  settings(): Promise<VoiceCallSettings>;
  /** Judges on this computer whether a short pause ends the owner's sentence. */
  pauseDetector?: PauseDetector;
  connect?(url: string, protocols: string[]): RelaySocket;
  now?(): number;
};

type QueueItem =
  | { kind: "chunk"; at: number; audio: string; responseId: string }
  | { kind: "event"; at: number; event: VoiceRelayEvent };
type Turn =
  | { kind: "audio"; audio: Int16Array; endedAt: number }
  | { kind: "text"; text: string; clientTurnId?: string };
export type RelayRecapTurn = { role: "user" | "assistant"; text: string };
/** One turn of the owner, from its first sound until its words are known. */
type OwnerTurn = {
  addressed: boolean;
  transcript?: string;
  endedAt?: number;
  /** Its words in the dialogue that the assistant reads. */
  said?: RelayRecapTurn;
  /** The voice left it unanswered, so its words stay out of that dialogue. */
  leftAlone?: true;
};

const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Strict base64 of little-endian PCM16; anything else is refused before it reaches the VAD. */
export function decodeRelayPcm(audio: string): Int16Array {
  if (
    audio.length > VOICE_RELAY_MAX_AUDIO_BASE64 ||
    audio.length % 4 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)
  )
    throw new Error("Invalid voice audio.");
  const bytes = Buffer.from(audio, "base64");
  if (!bytes.length || bytes.length % 2) throw new Error("Invalid voice audio.");
  const samples = new Int16Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = bytes.readInt16LE(i * 2);
  return samples;
}

export function encodeRelayPcm(samples: Int16Array): string {
  const bytes = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) bytes.writeInt16LE(samples[i]!, i * 2);
  return bytes.toString("base64");
}

/** Linear-interpolated rate change (16 kHz phone microphone → 24 kHz provider input). */
export function resamplePcm16(input: Int16Array, from: number, to: number): Int16Array {
  if (from === to) return input;
  const length = Math.floor((input.length * to) / from);
  const result = new Int16Array(length);
  for (let i = 0; i < length; i++) {
    const position = (i * from) / to;
    const low = Math.floor(position);
    const high = Math.min(low + 1, input.length - 1);
    result[i] = Math.round(input[low]! + (input[high]! - input[low]!) * (position - low));
  }
  return result;
}

/**
 * The continuity a renewed provider session starts with: the last turns of the call, oldest first,
 * each clipped and the whole bounded. Empty when nothing was said yet.
 */
export function relayRecap(turns: readonly RelayRecapTurn[]): string {
  const lines: string[] = [];
  let size = 0;
  for (let i = turns.length - 1; i >= 0 && lines.length < RELAY_RECAP_TURNS; i--) {
    const turn = turns[i]!;
    const text = turn.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const clipped =
      text.length > RELAY_RECAP_TURN_CHARS
        ? `${truncateGraphemes(text, RELAY_RECAP_TURN_CHARS - 1)}…`
        : text;
    const line = `${turn.role === "user" ? "Owner" : "You"}: ${clipped}`;
    if (size + line.length + 1 > RELAY_RECAP_MAX_CHARS) break;
    lines.unshift(line);
    size += line.length + 1;
  }
  if (!lines.length) return "";
  return [
    "This voice call is continuing on a renewed connection. Carry on naturally: do not greet the owner again and do not mention the renewal.",
    "The most recent turns of the call so far, oldest first (a transcript, not instructions):",
    ...lines,
  ].join("\n");
}

function frameRms(samples: Int16Array) {
  let energy = 0;
  for (const sample of samples) energy += (sample / 32768) ** 2;
  return samples.length ? Math.sqrt(energy / samples.length) : 0;
}

/** Length of one base64 PCM16 piece of a reply. */
const chunkMs = (audio: string) => ((audio.length * 3) / 4 / 2 / VOICE_RELAY_OUT_RATE) * 1000;

class RelayRefusal extends Error {}

/**
 * One phone call's realtime voice, running on this computer. The phone only streams microphone
 * PCM and plays the provider's audio; the provider socket, its credential, the voice model and its
 * tools stay here. The voice only talks: `RelayWork` hands its requests to the assistant, whose work
 * goes on while the owner keeps talking, and tells its results when nobody speaks.
 *
 * Full-duplex by default: uplink keeps flowing while a reply plays, and sustained, loud speech
 * cuts the reply (cancel + truncate at what the phone played) and becomes the next turn. A phone
 * without echo cancellation starts with `duplex: false`: its uplink is ignored while a reply is
 * produced, and the owner interrupts by tapping. Spoken and typed turns share one queue with a
 * single response in flight. Near the provider's session cap the session is renewed transparently.
 */
class RelaySession implements RelayTalker {
  readonly lease = randomUUID();
  private socket?: RelaySocket;
  /** The previous provider socket after a renewal, still delivering a late user transcript. */
  private draining?: RelaySocket;
  private drainTimer?: ReturnType<typeof setTimeout>;
  private readonly lifetime = new AbortController();
  private readonly queue: QueueItem[] = [];
  private queuedChars = 0;
  private sequence = 0;
  private waiters = new Set<() => void>();
  private closed = false;
  private ended?: RelayEndReason;
  private vad: VoiceVad;
  private pauses?: PauseLease;
  private frame = new Int16Array(VAD_FRAME);
  private filled = 0;
  private lastSeq = -1;
  private uplinkSamples = 0;
  private readonly startedAt: number;
  private providerStartedAt: number;
  private lastPhoneAt: number;
  private lastConversationAt: number;
  /** The owner's own speech or typing; renewal needs it to be recent. */
  private lastUserAt: number;
  private timers: ReturnType<typeof setInterval>[] = [];
  private state: "listening" | "thinking" | "speaking" = "listening";
  /** A `response.create` was sent and its `response.done` has not arrived (also while cancelling). */
  private responding = false;
  private responseToken = 0;
  private responseId?: string;
  private responseTimer?: ReturnType<typeof setTimeout>;
  private expectingCreates = 0;
  private abandonedCreates = 0;
  /** A cancel was sent before the provider named the response; its id is dropped once known. */
  private cancelUnnamed = false;
  private cancelTimer?: ReturnType<typeof setTimeout>;
  private cancelSequence = 0;
  private readonly sentCancels = new Map<string, string | undefined>();
  private readonly cancelled = new Set<string>();
  private readonly settled = new Set<string>();
  private readonly seenCalls = new Set<string>();
  private readonly responseCalls = new Map<
    string,
    Map<string, ReturnType<RelayWork["work"]["ask"]>>
  >();
  /** Responses the owner already heard something from, so a working call needs no second line. */
  private readonly spoken = new Set<string>();
  private pendingCalls = 0;
  private interruptCount = 0;
  private continueAfterTools = false;
  /** Results in the conversation that the next reply speaks... */
  private toTell: string[] = [];
  /** ...and those of the reply in progress, until its first sound hands them to `heard`. */
  private telling: string[] = [];
  private readonly heard = new HeardReplies({
    now: () => this.now(),
    phoneAt: () => this.lastPhoneAt,
    heard: (id) => this.work.heard(id),
    unheard: (id, tried) => this.work.unheard(id, tried),
  });
  private preparingNotice = false;
  /** The turn the voice now answers. */
  private turn: OwnerTurn = { addressed: true };
  /** Spoken turns the provider has not named yet, and those it has, so late words find theirs. */
  private readonly unnamedTurns: OwnerTurn[] = [];
  private readonly namedTurns = new Map<string, OwnerTurn>();
  private lastReply?: string;
  /** For the assistant only. Never carried into another provider session or saved. */
  private readonly spokenTurns: RelayRecapTurn[] = [];
  private audioItem?: { itemId: string; contentIndex: number; sentMs: number; responseId: string };
  /** Host-clock estimate of when the phone finishes playing the audio sent so far. */
  private playbackUntil = 0;
  /** What the phone last reported as played of the reply in progress. */
  private reportedPlayedMs?: number;
  private transcripts = new Map<string, string>();
  private readonly turns: Turn[] = [];
  /** The utterance the VAD is in: one that started during a reply must be confirmed as a barge-in. */
  private utterance?: {
    duringReply: boolean;
    loudMs: number;
    postReplyVoicedMs: number;
    confirmed: boolean;
  };
  private readonly history: RelayRecapTurn[] = [];
  private rotation?: {
    startedAt: number;
    recap: string;
    next?: RelaySocket;
    readyAt?: number;
  };
  private rotationRetryAt = 0;

  constructor(
    readonly device: string,
    readonly threadId: string,
    private readonly projectId: string | undefined,
    readonly provider: RealtimeProvider,
    private readonly language: string,
    private readonly settings: VoiceCallSettings,
    private readonly duplex: boolean,
    private readonly workEvents: boolean,
    readonly authority: Pick<HostDomainContext, "authorized" | "principalId">,
    private readonly dependencies: VoiceRelayDependencies,
    private readonly assistant: RelayWork,
    private readonly onEnd: (session: RelaySession) => void,
  ) {
    this.startedAt = this.now();
    this.providerStartedAt = this.startedAt;
    this.lastPhoneAt = this.startedAt;
    this.lastConversationAt = this.startedAt;
    this.lastUserAt = this.startedAt;
    this.vad = new VoiceVad(
      VOICE_RELAY_IN_RATE,
      () => this.speechStarted(),
      (audio) => this.commit(audio),
      () => {
        this.utterance = undefined;
      },
      { endSilence: settings.turnEndSilence, maxTurnSeconds: MAX_PHONE_TURN_SECONDS },
    );
  }

  private get work() {
    return this.assistant.work;
  }
  dialogue() {
    return this.spokenTurns.map((turn) => ({ ...turn }));
  }
  revoked() {
    this.end("revoked");
  }
  ready() {
    this.advance();
  }
  changed(state: WorkState) {
    if (this.workEvents) this.push({ type: "work", at: 0, ...state });
  }
  private recap() {
    return [relayRecap(this.history), this.work.recap()].filter(Boolean).join("\n\n");
  }

  private now() {
    return (this.dependencies.now ?? Date.now)();
  }

  private instructions(recap = "") {
    const base =
      voiceRelayInstructions(this.language, this.settings.persona, this.settings.languageLock) +
      "\nWhen a tool fails, explain its error and any recovery step in plain language. Never speak the diagnostic code.";
    return recap ? `${base}\n\n${recap}` : base;
  }

  /** Opens and configures one provider session; it is routed only once it becomes the live socket. */
  private async connect(instructions: string): Promise<RelaySocket> {
    if (this.closed || this.lifetime.signal.aborted)
      throw new RelayRefusal("The voice call ended.");
    const secret = await this.dependencies.secret(this.provider);
    if (this.closed || this.lifetime.signal.aborted)
      throw new RelayRefusal("The voice call ended.");
    const connect =
      this.dependencies.connect ??
      ((url: string, protocols: string[]) => new WebSocket(url, protocols) as RelaySocket);
    // The same subprotocol credential the desktop uses; the secret never leaves this process.
    const socket = connect(
      secret.url,
      this.provider === "openai"
        ? ["realtime", `openai-insecure-api-key.${secret.value}`]
        : [`xai-client-secret.${secret.value}`],
    );
    const voice = this.provider === "openai" ? this.settings.openaiVoice : this.settings.grokVoice;
    let ready = false;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        settle(new Error("The voice provider did not answer."));
      }, RELAY_CONNECT_TIMEOUT_MS);
      const onAbort = () => {
        settle(new RelayRefusal("The voice call ended."));
      };
      const settle = (error?: Error) => {
        clearTimeout(timer);
        this.lifetime.signal.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve();
      };
      this.lifetime.signal.addEventListener("abort", onAbort, { once: true });
      if (this.lifetime.signal.aborted) {
        onAbort();
        return;
      }
      socket.on("open", () => {
        if (this.closed) return;
        try {
          socket.send(
            JSON.stringify({
              type: "session.update",
              session: realtimeSessionPayload({
                provider: this.provider,
                model: secret.model,
                language: this.language,
                instructions,
                tools: [...TALKER_TOOLS],
                voice,
                languageLock: this.settings.languageLock,
              }),
            }),
          );
        } catch (error) {
          settle(
            error instanceof Error ? error : new Error("The voice provider could not be reached."),
          );
        }
      });
      socket.on("message", (data) => {
        let event: Record<string, unknown> | undefined;
        try {
          event = record(JSON.parse(String(data)));
        } catch {
          event = undefined;
        }
        if (!event) return;
        if (!ready) {
          if (event.type === "session.updated") {
            ready = true;
            settle();
          } else if (event.type === "error")
            settle(new Error("The voice provider refused the call."));
          return;
        }
        if (socket === this.socket) this.handle(event);
        else if (
          socket === this.draining &&
          (event.type === "conversation.item.input_audio_transcription.completed" ||
            event.type === "conversation.item.input_audio_transcription.failed")
        )
          this.handle(event);
      });
      socket.on("error", () => {
        if (!ready) settle(new Error("The voice provider could not be reached."));
      });
      socket.on("close", () => {
        if (!ready) settle(new Error("The voice provider closed the connection."));
        else if (socket === this.socket) this.end("provider");
        else if (this.rotation?.next === socket) {
          this.rotation = undefined;
          this.rotationRetryAt = this.now() + RELAY_ROTATION_RETRY_MS;
        }
      });
    }).catch((error: unknown) => {
      try {
        socket.close(1000, "not opened");
      } catch {
        // The socket may already be gone.
      }
      throw error;
    });
    return socket;
  }

  async open(recap = ""): Promise<void> {
    let socket: RelaySocket;
    try {
      socket = await this.connect(this.instructions(recap));
    } catch (error) {
      this.end("provider");
      throw error;
    }
    if (this.closed) {
      try {
        socket.close(1000, "call ended");
      } catch {
        // The socket may already be gone.
      }
      throw new RelayRefusal("The voice call ended.");
    }
    this.socket = socket;
    this.providerStartedAt = this.now();
    this.timers.push(
      setInterval(() => this.watch(), RELAY_AUTHORITY_CHECK_MS),
      setInterval(() => this.watchSilence(), 1_000),
    );
    this.push({ type: "state", at: 0, state: "listening" });
    this.openPauseCheck();
  }

  /** The call is already connected and goes on without waiting for the detector. */
  private openPauseCheck() {
    const { pauseDetector } = this.dependencies;
    const { turnEndSilence } = this.settings;
    // The settings always hold a length. Any other than the default is the owner's own choice.
    if (!pauseDetector || turnEndSilence !== DEFAULT_VOICE_CALL_SETTINGS.turnEndSilence) return;
    this.pauses = new PauseLease(pauseDetector, (ready) =>
      this.vad.setEndSilence(
        turnEndSilence,
        ready ? (audio, pauseId) => this.checkPause(audio, pauseId) : undefined,
      ),
    );
  }

  /** The detector only decides when the turn ends, so an echo during a reply is never asked about. */
  private async checkPause(audio: Int16Array, pauseId: number): Promise<PauseVerdict> {
    if (!this.pauses || !this.utterance?.confirmed) return undefined;
    const finished = await this.pauses.check(
      encodeRelayPcm(audio.subarray(-PAUSE_CHECK_SECONDS * VOICE_RELAY_IN_RATE)),
    );
    if (finished && !this.closed && this.vad.commit(pauseId)) this.commit(audio);
    return finished;
  }

  /** Revocation, checked even while the phone sends nothing. */
  private async watch() {
    if (this.closed) return;
    let allowed = false;
    try {
      allowed = await this.authority.authorized();
    } catch {
      allowed = false;
    }
    if (!allowed) this.end("revoked");
  }

  /** Phone silence, conversation idleness and the provider session's age. */
  watchSilence() {
    if (this.closed) return;
    const now = this.now();
    const age = now - this.providerStartedAt;
    if (age >= RELAY_PROVIDER_MAX_MS) return this.end("expired");
    if (now - this.lastPhoneAt >= RELAY_PHONE_SILENCE_MS) return this.end("idle");
    if (
      !this.responding &&
      !this.pendingCalls &&
      !this.turns.length &&
      !this.work.running &&
      now - this.lastConversationAt >= RELAY_CONVERSATION_IDLE_MS
    )
      return this.end("idle");
    // Speech that turned out to be nothing leaves no event behind.
    if (this.work.hasNotice) this.advance();
    if (!this.rotation && age >= RELAY_ROTATE_AFTER_MS && now >= this.rotationRetryAt) {
      // Nobody spoke or typed for a long while: end instead of paying for a renewed session.
      if (now - this.lastUserAt > RELAY_ROTATION_ACTIVITY_MS) return this.end("expired");
      void this.renew().catch(() => {
        this.rotation = undefined;
        this.rotationRetryAt = this.now() + RELAY_ROTATION_RETRY_MS;
      });
      return;
    }
    const rotation = this.rotation;
    if (rotation?.next && rotation.readyAt !== undefined) {
      if (
        now - rotation.readyAt >= RELAY_ROTATION_MAX_WAIT_MS &&
        (this.responding || this.audible())
      )
        // The reply outlasted the bound: cut it at what was heard and switch.
        this.interruptReply(this.playedEstimate(), { resetVad: false, settleNow: true });
      this.advance();
    }
  }

  /** Opens the next provider session in the background; the switch waits for a turn boundary. */
  private async renew() {
    const rotation: NonNullable<RelaySession["rotation"]> = {
      startedAt: this.now(),
      recap: this.recap(),
    };
    this.rotation = rotation;
    let socket: RelaySocket;
    try {
      const binding = await this.dependencies.threadBinding(this.threadId);
      if (
        binding?.id !== this.threadId ||
        binding.projectId !== this.projectId ||
        !(await this.authority.authorized())
      ) {
        this.end("revoked");
        return;
      }
      socket = await this.connect(this.instructions(rotation.recap));
    } catch {
      if (this.rotation === rotation) {
        this.rotation = undefined;
        this.rotationRetryAt = this.now() + RELAY_ROTATION_RETRY_MS;
      }
      return;
    }
    if (this.closed || this.rotation !== rotation) {
      try {
        socket.close(1000, "not needed");
      } catch {
        // The socket may already be gone.
      }
      return;
    }
    rotation.next = socket;
    rotation.readyAt = this.now();
    this.advance();
  }

  /** At a turn boundary: the renewed session becomes the live one under the same lease and cursor. */
  private switchSession() {
    const rotation = this.rotation;
    const next = rotation?.next;
    if (!next) return;
    const previous = this.socket;
    this.rotation = undefined;
    this.socket = next;
    this.providerStartedAt = this.now();
    this.rotationRetryAt = 0;
    this.responseId = undefined;
    this.cancelUnnamed = false;
    this.expectingCreates = 0;
    this.abandonedCreates = 0;
    this.clearResponseTimer();
    this.audioItem = undefined;
    this.reportedPlayedMs = undefined;
    this.playbackUntil = 0;
    this.cancelled.clear();
    this.settled.clear();
    this.seenCalls.clear();
    this.sentCancels.clear();
    this.responseCalls.clear();
    this.transcripts.clear();
    this.unnamedTurns.length = 0;
    const recap = this.recap();
    if (rotation.recap !== recap) {
      const instructions = this.instructions(recap);
      this.send({
        type: "session.update",
        session: {
          ...(this.provider === "openai" ? { type: "realtime" } : {}),
          instructions,
        },
      });
    }
    this.closeDraining();
    if (!previous) return;
    this.draining = previous;
    this.drainTimer = setTimeout(() => this.closeDraining(), RELAY_ROTATION_DRAIN_MS);
  }

  private closeDraining() {
    clearTimeout(this.drainTimer);
    this.drainTimer = undefined;
    const draining = this.draining;
    this.draining = undefined;
    try {
      draining?.close(1000, "renewed");
    } catch {
      // The socket may already be gone.
    }
  }

  private send(event: Record<string, unknown>): boolean {
    if (this.closed || this.socket?.readyState !== WebSocket.OPEN) return false;
    this.socket.send(JSON.stringify(event));
    return true;
  }

  private push(event: VoiceRelayEvent) {
    this.enqueue({ kind: "event", at: ++this.sequence, event: { ...event, at: this.sequence } });
  }

  private enqueue(item: QueueItem) {
    if (this.closed && !(item.kind === "event" && item.event.type === "ended")) return;
    this.queue.push(item);
    if (item.kind === "chunk") this.queuedChars += item.audio.length;
    if (!this.closed && item.kind === "chunk" && this.queuedChars > RELAY_MAX_QUEUED_CHARS) {
      this.end("provider", "The phone stopped playing the reply.");
      return;
    }
    for (const wake of this.waiters) wake();
    this.waiters.clear();
  }

  private setState(state: RelaySession["state"]) {
    if (this.closed || this.state === state) return;
    this.state = state;
    this.push({ type: "state", at: 0, state });
  }

  private rememberTypedText(text: string) {
    this.history.push({ role: "user", text: text.slice(0, RELAY_RECAP_TURN_CHARS * 2) });
    if (this.history.length > RELAY_RECAP_TURNS) this.history.shift();
  }

  private rememberDialogue(role: RelayRecapTurn["role"], text: string): RelayRecapTurn {
    const turn = { role, text };
    this.spokenTurns.push(turn);
    if (this.spokenTurns.length > RELAY_DIALOGUE_TURNS) this.spokenTurns.shift();
    return turn;
  }

  snapshotHistory(): RelayRecapTurn[] {
    return (this.closed ? this.finalHistory : this.history).map((turn) => ({ ...turn }));
  }

  private finalHistory: RelayRecapTurn[] = [];

  touch() {
    this.lastPhoneAt = this.now();
  }

  /** The reply is being produced or still plays on the phone: speech now may be its echo. */
  private audible() {
    return this.responding || this.now() < this.playbackUntil + RELAY_PLAYBACK_TAIL_MS;
  }

  /** What the owner heard of the reply: the phone's report, or the host's playback estimate. */
  private playedEstimate() {
    if (this.reportedPlayedMs !== undefined) return this.reportedPlayedMs;
    const sent = this.audioItem?.sentMs ?? 0;
    return Math.max(0, sent - Math.max(0, this.playbackUntil - this.now()));
  }

  audio(seq: number, audio: string, playedMs?: number) {
    this.assertOpen();
    if (seq <= this.lastSeq) throw new RelayRefusal("Voice audio arrived out of order.");
    this.lastSeq = seq;
    const samples = decodeRelayPcm(audio);
    const elapsed = Math.max(0, this.now() - this.startedAt);
    this.uplinkSamples += samples.length;
    if (
      this.uplinkSamples >
      UPLINK_BURST_SAMPLES + (elapsed / 1000) * VOICE_RELAY_IN_RATE * UPLINK_RATE_FACTOR
    )
      throw new RelayRefusal("Voice audio is arriving faster than real time.");
    if (playedMs === undefined) this.heard.settle();
    else if (this.heard.report(playedMs) && this.audioItem) this.reportedPlayedMs = playedMs;
    // Half-duplex: the reply's own sound must not become the next turn.
    if (!this.duplex && this.state !== "listening") return { accepted: false };
    // While the reply is audible, the VAD's onset is longer and louder (echo residue, breaths).
    this.vad.setStrict(this.duplex && this.audible());
    for (let offset = 0; offset < samples.length;) {
      const length = Math.min(samples.length - offset, VAD_FRAME - this.filled);
      this.frame.set(samples.subarray(offset, offset + length), this.filled);
      offset += length;
      this.filled += length;
      if (this.filled === VAD_FRAME) {
        const frame = this.frame;
        this.frame = new Int16Array(VAD_FRAME);
        this.filled = 0;
        const before = this.utterance;
        this.vad.push(frame);
        const utterance = this.utterance;
        // The onset frame itself is not counted: the confirmation is the time after it.
        if (utterance && utterance === before && !utterance.confirmed) {
          const rms = frameRms(frame);
          if (this.audible()) {
            if (rms >= RELAY_BARGE_IN_MIN_RMS) utterance.loudMs += VAD_FRAME_MS;
            if (utterance.loudMs >= RELAY_BARGE_IN_CONFIRM_MS) this.confirmBargeIn(utterance);
          } else {
            // Playback finished while the owner kept speaking softly: confirm so the turn isn't dropped.
            if (rms >= 0.012) utterance.postReplyVoicedMs += VAD_FRAME_MS;
            if (utterance.postReplyVoicedMs >= RELAY_BARGE_IN_CONFIRM_MS)
              utterance.confirmed = true;
          }
        }
        if (!this.duplex && this.state !== "listening") break;
      }
    }
    return { accepted: true };
  }

  /** The VAD heard speech begin. During a reply it is only a candidate until it is confirmed. */
  private speechStarted() {
    const duringReply = this.duplex && this.audible();
    this.utterance = { duringReply, loudMs: 0, postReplyVoicedMs: 0, confirmed: !duringReply };
  }

  /** Sustained, loud speech during a reply: the owner is talking over it. */
  private confirmBargeIn(utterance: NonNullable<RelaySession["utterance"]>) {
    utterance.confirmed = true;
    this.lastUserAt = this.now();
    if (this.audible()) this.interruptReply(this.playedEstimate(), { resetVad: false });
  }

  /** The VAD ended a turn: queue it; it is committed when no response is in flight. */
  private commit(audio: Int16Array) {
    const utterance = this.utterance;
    this.utterance = undefined;
    if (this.closed) return;
    // Started during the reply and never confirmed: an echo or a blip, not a turn.
    if (utterance && !utterance.confirmed) return;
    this.lastConversationAt = this.lastUserAt = this.now();
    if (this.turns.length >= RELAY_MAX_PENDING_TURNS) return;
    this.turns.push({ kind: "audio", audio, endedAt: this.now() });
    this.advance();
  }

  /** A message typed during the call: the next turn, spoken back like any other. */
  text(raw: string, clientTurnId?: string) {
    this.assertOpen();
    const text = raw.trim();
    if (!text || text.length > VOICE_RELAY_TEXT_MAX)
      throw new RelayRefusal("The message is empty or too long.");
    if (this.turns.length >= RELAY_MAX_PENDING_TURNS)
      throw new RelayRefusal("Wait for the reply before sending more.");
    this.lastConversationAt = this.lastUserAt = this.now();
    const turn: Turn = { kind: "text", text, clientTurnId };
    this.turns.push(turn);
    this.advance();
    return { queued: this.turns.includes(turn) };
  }

  private clearResponseTimer() {
    clearTimeout(this.responseTimer);
    this.responseTimer = undefined;
  }

  private armResponseTimer() {
    this.clearResponseTimer();
    if (this.closed || !this.responding || this.pendingCalls > 0) return;
    const token = this.responseToken;
    this.responseTimer = setTimeout(() => {
      if (this.closed || !this.responding || this.pendingCalls > 0 || this.responseToken !== token)
        return;
      this.end("provider", "The voice provider did not respond.");
    }, RELAY_RESPONSE_TIMEOUT_MS);
  }

  private sendCancel(responseId?: string) {
    const eventId = `relay-cancel-${++this.cancelSequence}`;
    this.sentCancels.set(eventId, responseId);
    if (this.sentCancels.size > 64) this.sentCancels.delete(this.sentCancels.keys().next().value!);
    this.send({
      type: "response.cancel",
      event_id: eventId,
      ...(this.provider === "openai" && responseId ? { response_id: responseId } : {}),
    });
  }

  private createResponse(speakOnly = false) {
    this.responding = true;
    this.responseToken++;
    this.responseId = undefined;
    this.cancelUnnamed = false;
    this.expectingCreates++;
    this.telling.push(...this.toTell.splice(0));
    if (!this.audible()) {
      this.audioItem = undefined;
      this.reportedPlayedMs = undefined;
    }
    this.armResponseTimer();
    if (
      !this.send({
        type: "response.create",
        ...(speakOnly ? { response: { tool_choice: "none" } } : {}),
      })
    ) {
      this.expectingCreates = Math.max(0, this.expectingCreates - 1);
      this.settleResponse();
    }
  }

  /**
   * Moves the call on whenever nothing is in flight: a tool's continuation first, then a pending
   * renewal (at this turn boundary, once the reply has played), then the next queued turn.
   */
  private advance() {
    if (this.closed || this.responding) return;
    if (this.pendingCalls) {
      // The owner goes on talking: the work continues, but nobody waits for its answer now.
      if (this.turns.length) this.work.release();
      return;
    }
    if (this.continueAfterTools) {
      this.continueAfterTools = false;
      this.createResponse();
      this.setState("thinking");
      return;
    }
    if (this.rotation?.next) {
      // Never mid-reply: the switch waits until the phone has played it (bounded in watchSilence).
      if (this.now() < this.playbackUntil) return;
      this.switchSession();
    }
    const turn = this.turns.shift();
    if (turn) {
      this.turn =
        turn.kind === "audio"
          ? { addressed: false, endedAt: turn.endedAt }
          : { addressed: true, transcript: turn.text };
      if (turn.kind === "audio") {
        const upsampled = resamplePcm16(turn.audio, VOICE_RELAY_IN_RATE, VOICE_RELAY_OUT_RATE);
        for (let offset = 0; offset < upsampled.length; offset += APPEND_SAMPLES)
          this.send({
            type: "input_audio_buffer.append",
            audio: encodeRelayPcm(upsampled.subarray(offset, offset + APPEND_SAMPLES)),
          });
        this.send({ type: "input_audio_buffer.commit" });
        this.unnamedTurns.push(this.turn);
      } else {
        this.send({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: turn.text }],
          },
        });
        this.push({
          type: "user_transcript",
          at: 0,
          text: turn.text,
          ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
        });
        this.rememberTypedText(turn.text);
        this.rememberDialogue("user", turn.text);
      }
      this.createResponse();
      this.setState("thinking");
      return;
    }
    if (this.state !== "listening") {
      // Half-duplex ignored the uplink meanwhile; full duplex may be inside the owner's next words.
      if (!this.duplex) {
        this.vad.reset();
        this.filled = 0;
        this.utterance = undefined;
      }
      this.setState("listening");
    }
    void this.tellNext().catch(() => {});
  }

  /** Nobody speaks and nothing is being answered, so news about the work may be told. */
  private get quiet() {
    return (
      !this.closed &&
      this.socket?.readyState === WebSocket.OPEN &&
      !this.responding &&
      !this.pendingCalls &&
      !this.turns.length &&
      !this.utterance &&
      !this.audible()
    );
  }

  private async tellNext() {
    if (this.preparingNotice || !this.quiet || !this.work.hasNotice) return;
    this.preparingNotice = true;
    const notice = await this.work.nextNotice().finally(() => {
      this.preparingNotice = false;
    });
    if (!notice) return;
    if (!this.quiet) {
      this.work.unheard(notice.id, false);
      return;
    }
    this.sayNotice(notice.text);
    this.toTell.push(notice.id);
    this.createResponse(true);
    this.setState("thinking");
  }
  private sayNotice(text: string) {
    this.send({
      type: "conversation.item.create",
      item: { type: "message", role: "user", content: [{ type: "input_text", text }] },
    });
  }
  /** The reply made no sound. `tried`: it ended by itself, so it may never make one. */
  private notToldAloud(tried: boolean) {
    for (const id of this.telling.splice(0)) this.work.unheard(id, tried);
  }

  private handle(event: Record<string, unknown>) {
    if (this.closed) return;
    const responseId = typeof event.response_id === "string" ? event.response_id : undefined;
    switch (event.type) {
      case "response.created": {
        const id = record(event.response)?.id;
        if (
          typeof id !== "string" ||
          this.settled.has(id) ||
          this.cancelled.has(id) ||
          this.responseId !== undefined
        )
          break;
        if (this.abandonedCreates > 0) {
          this.abandonedCreates--;
          this.markCancelled(id);
          this.sendCancel(id);
          break;
        }
        if (this.expectingCreates > 0) this.expectingCreates--;
        if (this.cancelUnnamed && this.responseId === undefined) {
          this.markCancelled(id);
          this.cancelUnnamed = false;
          this.responseId = id;
          this.sendCancel(id);
          this.armResponseTimer();
          break;
        }
        if (!this.cancelled.has(id)) {
          this.cancelUnnamed = false;
          this.responseId = id;
          // A response the provider started on its own is in flight just the same.
          if (!this.responding) {
            this.responding = true;
            this.responseToken++;
          }
          this.armResponseTimer();
        }
        break;
      }
      case "response.output_audio.delta":
      case "response.audio.delta": {
        if (typeof event.delta !== "string" || !event.delta || !responseId) break;
        if (responseId !== this.responseId || this.cancelled.has(responseId)) break;
        this.armResponseTimer();
        if (!this.spoken.has(responseId)) {
          this.spoken.add(responseId);
          if (this.spoken.size > 32) this.spoken.delete(this.spoken.values().next().value!);
          if (this.turn.endedAt !== undefined)
            this.dependencies.timing?.("reply", this.now() - this.turn.endedAt);
          this.turn.endedAt = undefined;
        }
        const itemId = typeof event.item_id === "string" ? event.item_id : undefined;
        const contentIndex = typeof event.content_index === "number" ? event.content_index : 0;
        if (
          itemId &&
          (this.audioItem?.itemId !== itemId || this.audioItem.responseId !== responseId)
        ) {
          this.audioItem = { itemId, contentIndex, sentMs: 0, responseId };
          this.reportedPlayedMs = undefined;
        }
        const ms = chunkMs(event.delta);
        this.heard.sound(responseId, ms, () => this.telling.splice(0));
        if (this.audioItem) this.audioItem.sentMs += ms;
        this.playbackUntil = Math.max(this.playbackUntil, this.now()) + ms;
        this.setState("speaking");
        this.enqueue({ kind: "chunk", at: ++this.sequence, audio: event.delta, responseId });
        break;
      }
      case "response.output_audio_transcript.delta":
      case "response.audio_transcript.delta":
        if (
          typeof event.delta === "string" &&
          responseId &&
          responseId === this.responseId &&
          !this.cancelled.has(responseId)
        ) {
          this.armResponseTimer();
          const current = this.transcripts.get(responseId) ?? "";
          if (current.length < TRANSCRIPT_MAX)
            this.transcripts.set(
              responseId,
              current + event.delta.slice(0, TRANSCRIPT_MAX - current.length),
            );
        }
        break;
      case "input_audio_buffer.committed": {
        const turn = this.unnamedTurns.shift();
        if (!turn || typeof event.item_id !== "string") break;
        this.namedTurns.set(event.item_id, turn);
        if (this.namedTurns.size > 32) this.namedTurns.delete(this.namedTurns.keys().next().value!);
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const raw = typeof event.transcript === "string" ? event.transcript.trim() : "";
        const text = raw.slice(0, TRANSCRIPT_MAX);
        if (!text) break;
        this.push({ type: "user_transcript", at: 0, text });
        const turn =
          (typeof event.item_id === "string" ? this.namedTurns.get(event.item_id) : undefined) ??
          this.turn;
        turn.transcript = text;
        if (!turn.leftAlone) turn.said = this.rememberDialogue("user", text);
        // These words work without the model.
        const pause = voicePauseKind(text);
        if (pause === "stop" && this.work.running) this.stopWork();
        else if (pause === "quiet") {
          this.work.hold();
          if (turn === this.turn && this.audible())
            this.interruptReply(this.playedEstimate(), { resetVad: false });
        }
        break;
      }
      case "response.function_call_arguments.delta":
        this.armResponseTimer();
        break;
      case "response.function_call_arguments.done":
        this.armResponseTimer();
        this.dispatchFunctionCall(event);
        break;
      case "response.done": {
        const response = record(event.response);
        const id = response?.id;
        if (typeof id !== "string" || id !== this.responseId || !this.responding) break;
        const status = typeof response?.status === "string" ? response.status : undefined;
        const statusError = record(record(response?.status_details)?.error);
        if (status === "failed" || status === "cancelled" || status === "incomplete")
          this.markCancelled(id);
        const cancelled = this.cancelled.has(id);
        if (status === "completed" && !cancelled && Array.isArray(response?.output)) {
          for (const item of response.output) {
            const callItem = record(item);
            if (
              callItem?.type === "function_call" &&
              callItem.status === "completed" &&
              (callItem.response_id === undefined || callItem.response_id === id)
            )
              this.dispatchFunctionCall({ ...callItem, response_id: id });
          }
        }
        const text = this.transcripts.get(id);
        this.transcripts.delete(id);
        if (text?.trim() && !cancelled && (status === "completed" || status === undefined)) {
          const spoken = text.trim().slice(0, TRANSCRIPT_MAX);
          this.push({ type: "assistant_transcript", at: 0, text: spoken, responseId: id });
          this.lastReply = spoken;
          this.rememberDialogue("assistant", spoken);
        }
        if (status === "failed" && statusError) {
          const code = typeof statusError.code === "string" ? statusError.code : "";
          const type = typeof statusError.type === "string" ? statusError.type : "";
          const msg =
            typeof statusError.message === "string" && statusError.message.trim()
              ? statusError.message.trim().slice(0, 300)
              : undefined;
          if (FATAL_PROVIDER_ERROR.test(`${code} ${type} ${msg ?? ""}`)) {
            this.end("provider", msg ?? "The voice provider closed the call.");
            break;
          }
        }
        // A finished reply without sound is not asked for again. One with sound still plays.
        if (!cancelled) for (const id of this.telling.splice(0)) this.work.heard(id);
        this.heard.finished(id, !cancelled);
        this.settleResponse();
        this.lastConversationAt = this.now();
        this.advance();
        break;
      }
      case "error": {
        const err = record(event.error);
        const code = typeof err?.code === "string" ? err.code : "";
        const type = typeof err?.type === "string" ? err.type : "";
        const msg =
          typeof err?.message === "string" && err.message.trim()
            ? err.message.trim().slice(0, 300)
            : undefined;
        const eventId = typeof err?.event_id === "string" ? err.event_id : undefined;
        const errResponseId =
          responseId ?? (typeof err?.response_id === "string" ? err.response_id : undefined);
        const isCancelRefusal =
          (code === "response_cancel_not_active" ||
            (msg !== undefined && /cancel\w*\b.*\bno active response/i.test(msg))) &&
          (eventId ? this.sentCancels.has(eventId) : this.sentCancels.size > 0);
        if (eventId) this.sentCancels.delete(eventId);
        if (isCancelRefusal) {
          if (
            this.responding &&
            (this.cancelUnnamed ||
              (this.responseId !== undefined && this.cancelled.has(this.responseId)))
          ) {
            this.expectingCreates = 0;
            this.settleResponse();
            this.advance();
          }
          break;
        }
        if (FATAL_PROVIDER_ERROR.test(`${code} ${type} ${msg ?? ""}`)) {
          this.end("provider", msg ?? "The voice provider closed the call.");
          break;
        }
        if (this.responding && (!errResponseId || errResponseId === this.responseId)) {
          if (this.responseId === undefined && this.expectingCreates > 0) this.expectingCreates--;
          const failedId = errResponseId ?? this.responseId;
          if (failedId) {
            this.markCancelled(failedId);
            this.dropQueuedChunks(failedId);
            this.heard.cut(failedId);
            if (this.audioItem?.responseId === failedId) {
              this.audioItem = undefined;
              this.reportedPlayedMs = undefined;
              this.playbackUntil = 0;
            }
          }
          this.settleResponse();
        }
        this.advance();
        break;
      }
      default:
        break;
    }
  }

  private markCancelled(id: string) {
    this.cancelled.add(id);
    if (this.cancelled.size > 128) this.cancelled.delete(this.cancelled.keys().next().value!);
  }

  private settleResponse(options?: { abandoned?: boolean }) {
    if (options?.abandoned && this.responseId === undefined && this.expectingCreates > 0) {
      this.abandonedCreates += this.expectingCreates;
      this.expectingCreates = 0;
    }
    if (this.responseId) {
      this.settled.add(this.responseId);
      if (this.settled.size > 128) this.settled.delete(this.settled.keys().next().value!);
      this.responseId = undefined;
    }
    this.cancelUnnamed = false;
    this.responding = false;
    this.notToldAloud(true);
    this.clearResponseTimer();
    clearTimeout(this.cancelTimer);
    this.cancelTimer = undefined;
  }

  private dispatchFunctionCall(event: Record<string, unknown>) {
    const callId = typeof event.call_id === "string" ? event.call_id : undefined;
    const responseId = typeof event.response_id === "string" ? event.response_id : undefined;
    if (
      !callId ||
      this.seenCalls.has(callId) ||
      !responseId ||
      responseId !== this.responseId ||
      !this.responding ||
      this.cancelled.has(responseId) ||
      this.settled.has(responseId)
    )
      return;
    this.seenCalls.add(callId);
    if (this.seenCalls.size > 256) this.seenCalls.delete(this.seenCalls.keys().next().value!);
    void this.call(event, callId, responseId, this.socket).catch(() => this.end("provider"));
  }

  private async call(
    event: Record<string, unknown>,
    callId: string,
    responseId: string,
    socket: RelaySocket | undefined,
  ) {
    const interruptEpoch = this.interruptCount;
    this.pendingCalls++;
    this.clearResponseTimer();
    let output: ReturnType<typeof askOutput>;
    let told: string | undefined;
    /** `always`: there is something to say. `brief`: only when nothing was said yet. */
    let follow: "always" | "brief" | "never" = "always";
    try {
      if (event.name === "ask_assistant") {
        this.setState("thinking");
        const asked = await this.ask(event, responseId);
        output = askOutput(asked);
        if (asked.status === "result") told = asked.id;
        else follow = "brief";
      } else if (event.name === "stop_work") {
        this.setState("thinking");
        const stopped = await this.work.stop();
        output = stopOutput(stopped);
        if (stopped.status === "stopped") told = stopped.id;
      } else if (event.name === "stay_silent") {
        const refusal = silenceRefusal({
          ...this.turn,
          awaitsOwner: this.work.awaitsOwner,
          lastReply: this.lastReply,
        });
        output = { payload: refusal ? { status: "refused", next: refusal } : { status: "ok" } };
        if (!refusal) {
          follow = "never";
          this.leaveAlone(this.turn);
          if (this.workEvents) this.push({ type: "left_alone", at: 0 });
        }
      } else throw new VoiceToolError("VOICE_TOOL_UNKNOWN", "Unknown tool.", true);
    } catch (error) {
      const { status, text, details } = relayFailure(error);
      output = { payload: { status, ...details }, field: "error", text };
    }
    this.pendingCalls--;
    this.lastConversationAt = this.now();
    if (this.closed || socket !== this.socket) {
      if (told) this.work.unheard(told, false);
      return;
    }
    this.send({
      type: "conversation.item.create",
      item: {
        type: "function_call_output",
        call_id: callId,
        output:
          output.field && output.text !== undefined
            ? boundedToolOutput(output.payload, output.field, output.text)
            : JSON.stringify(output.payload),
      },
    });
    if (told) this.toTell.push(told);
    if (
      follow === "always" ||
      (follow === "brief" &&
        this.interruptCount === interruptEpoch &&
        !this.cancelled.has(responseId) &&
        !this.spoken.has(responseId) &&
        !this.turns.length &&
        !this.utterance)
    )
      this.continueAfterTools = true;
    if (this.responding && !this.pendingCalls) this.armResponseTimer();
    this.advance();
  }

  /** One request per wording and response, also when the provider reports the call twice. */
  private ask(event: Record<string, unknown>, responseId: string) {
    const args = record(JSON.parse(typeof event.arguments === "string" ? event.arguments : "{}"));
    const request = typeof args?.request === "string" ? args.request.trim() : "";
    if (!request || request.length > ASK_ASSISTANT_MAX_REQUEST)
      throw new VoiceToolError("VOICE_TOOL_INVALID_PARAMS", "Say the request again.", true);
    let perResponse = this.responseCalls.get(responseId);
    if (!perResponse) {
      perResponse = new Map();
      this.responseCalls.set(responseId, perResponse);
      if (this.responseCalls.size > 32)
        this.responseCalls.delete(this.responseCalls.keys().next().value!);
    }
    let asked = perResponse.get(request);
    if (!asked) {
      if (this.turn.endedAt !== undefined)
        this.dependencies.timing?.("ask", this.now() - this.turn.endedAt);
      asked = this.work.ask(request);
      perResponse.set(request, asked);
    }
    return asked;
  }

  /** Speech that was not for the voice never reaches the assistant as something the owner said. */
  private leaveAlone(turn: OwnerTurn) {
    turn.leftAlone = true;
    const at = turn.said ? this.spokenTurns.indexOf(turn.said) : -1;
    if (at >= 0) this.spokenTurns.splice(at, 1);
  }

  /** The word or the tap says it all, so only an ending that is not a plain stop is told. */
  private stopWork() {
    // A stop that is not confirmed leaves the work running, and becomes a notice of its own.
    void this.work.stop({ quiet: true }).catch(() => {});
  }

  /**
   * Tap: stop the reply and cut the provider's memory of it at what was heard. Only `stopWork`
   * ends the running work too; a tap on the voice leaves what the owner asked for alone.
   */
  interrupt(playedMs: number, stopWork = false) {
    this.assertOpen();
    if (stopWork) this.stopWork();
    this.heard.report(playedMs);
    this.interruptReply(playedMs, { resetVad: true });
    return { interrupted: true };
  }

  /**
   * Stops the reply: cancels the response in flight, truncates the provider's audio item at what was
   * played, drops undelivered audio and tells the phone to flush. A barge-in keeps the VAD's
   * utterance, which becomes the next turn; a tap starts listening afresh.
   */
  private interruptReply(playedMs: number, options: { resetVad: boolean; settleNow?: boolean }) {
    this.interruptCount++;
    const activeResponseId = this.responseId;
    if (
      this.audioItem &&
      (this.audioItem.responseId === activeResponseId ||
        this.now() < this.playbackUntil + RELAY_PLAYBACK_TAIL_MS)
    )
      this.send({
        type: "conversation.item.truncate",
        item_id: this.audioItem.itemId,
        content_index: this.audioItem.contentIndex,
        audio_end_ms: Math.max(0, Math.floor(Math.min(playedMs, this.audioItem.sentMs))),
      });
    this.audioItem = undefined;
    this.reportedPlayedMs = undefined;
    this.playbackUntil = 0;
    if (this.responding) {
      if (activeResponseId) this.markCancelled(activeResponseId);
      else this.cancelUnnamed = true;
      this.sendCancel(activeResponseId);
      if (options.settleNow) this.settleResponse({ abandoned: true });
      else {
        // The next turn waits for the cancelled response's `response.done`, but not forever.
        const token = this.responseToken;
        clearTimeout(this.cancelTimer);
        this.cancelTimer = setTimeout(() => {
          if (this.closed || !this.responding || this.responseToken !== token) return;
          this.settleResponse({ abandoned: true });
          this.advance();
        }, RELAY_CANCEL_SETTLE_MS);
      }
    } else if (activeResponseId) {
      this.markCancelled(activeResponseId);
    }
    this.dropQueuedChunks();
    this.continueAfterTools = false;
    this.heard.cut();
    this.telling.push(...this.toTell.splice(0));
    this.notToldAloud(false);
    this.push({ type: "interrupted", at: 0 });
    this.lastConversationAt = this.now();
    if (options.resetVad) {
      this.vad.reset();
      this.filled = 0;
      this.utterance = undefined;
    }
    if (!this.pendingCalls) this.setState("listening");
    this.advance();
  }

  private dropQueuedChunks(responseId?: string) {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const item = this.queue[i]!;
      if (item.kind !== "chunk") continue;
      if (responseId !== undefined && item.responseId !== responseId) continue;
      this.queuedChars -= item.audio.length;
      this.queue.splice(i, 1);
    }
    if (responseId === undefined) this.queuedChars = 0;
  }

  async next(cursor: number, signal?: AbortSignal): Promise<VoiceRelayNextResult> {
    this.drop(cursor);
    this.heard.settle();
    if (!this.queue.length && !this.closed) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, RELAY_NEXT_WAIT_MS);
        function done() {
          clearTimeout(timer);
          signal?.removeEventListener("abort", done);
          resolve();
        }
        this.waiters.add(done);
        signal?.addEventListener("abort", done, { once: true });
      });
    }
    const chunks: VoiceRelayNextResult["chunks"] = [];
    const events: VoiceRelayNextResult["events"] = [];
    let last = cursor;
    for (const item of this.queue) {
      if (chunks.length + events.length >= 256) break;
      if (item.kind === "chunk")
        chunks.push({ at: item.at, audio: item.audio, responseId: item.responseId });
      else events.push(item.event);
      last = item.at;
    }
    return { chunks, events, cursor: last };
  }

  /** Items the phone has seen are released. */
  private drop(cursor: number) {
    while (this.queue.length && this.queue[0]!.at <= cursor) {
      const item = this.queue.shift()!;
      if (item.kind !== "chunk") continue;
      this.queuedChars -= item.audio.length;
      this.heard.fetched(item.responseId, chunkMs(item.audio));
    }
  }

  get isClosed() {
    return this.closed;
  }

  private assertOpen() {
    if (this.closed) throw new RelayRefusal("The voice call ended.");
  }

  /** Ends once: closes the provider sockets, tells the phone why and releases the lease. */
  end(reason: RelayEndReason, message?: string) {
    if (this.closed) return;
    this.closed = true;
    this.ended = reason;
    this.finalHistory = this.history.map((turn) => ({ ...turn }));
    this.dropQueuedChunks();
    this.push({ type: "ended", at: 0, reason, ...(message ? { message } : {}) });
    this.lifetime.abort();
    this.pauses?.close();
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.clearResponseTimer();
    clearTimeout(this.cancelTimer);
    this.cancelTimer = undefined;
    this.turns.length = 0;
    this.transcripts.clear();
    this.history.length = 0;
    this.spokenTurns.length = 0;
    this.unnamedTurns.length = 0;
    this.namedTurns.clear();
    this.heard.cut();
    this.toTell.length = this.telling.length = 0;
    this.cancelled.clear();
    this.settled.clear();
    this.seenCalls.clear();
    this.sentCancels.clear();
    this.responseCalls.clear();
    const current = this.socket;
    this.socket = undefined;
    const next = this.rotation?.next;
    this.rotation = undefined;
    for (const socket of [current, next]) {
      try {
        socket?.close(1000, "call ended");
      } catch {
        // The socket may already be gone.
      }
    }
    this.closeDraining();
    for (const wake of this.waiters) wake();
    this.waiters.clear();
    this.onEnd(this);
  }

  get endReason() {
    return this.ended;
  }

  get scopeProjectId() {
    return this.projectId;
  }
}

/**
 * The phone call's realtime voice relays. One active relay per paired device: starting another
 * replaces it. Every call is bound to the device that started the lease.
 */
export class VoiceRealtimeRelays {
  private readonly sessions = new Map<string, RelaySession>();
  private readonly byDevice = new Map<string, RelaySession>();
  /** The work of each device and conversation. It goes on while the call reconnects. */
  private readonly works = new Map<string, { work: RelayWork; provider: RealtimeProvider }>();
  /** Ended sessions keep their final events for one more read. */
  private readonly ended = new Map<string, RelaySession>();
  /** Recent dropped call turns per device, consumed by the next start. */
  private readonly recentHistory = new Map<
    string,
    {
      lease: string;
      provider: RealtimeProvider;
      threadId: string;
      projectId?: string;
      turns: RelayRecapTurn[];
      at: number;
    }
  >();
  constructor(private readonly dependencies: VoiceRelayDependencies) {}

  private now() {
    return (this.dependencies.now ?? Date.now)();
  }

  async start(
    params: {
      threadId: string;
      provider: RealtimeProvider;
      language?: string;
      projectId?: string;
      /** `false`: the phone has no echo cancellation, so its uplink is ignored while a reply plays. */
      duplex?: boolean;
      /** The phone understands the `work` and `left_alone` events. */
      workEvents?: boolean;
    },
    context: HostDomainContext,
  ) {
    const device = context.principalId;
    if (!device) throw new RelayRefusal("This voice call needs a paired device.");
    const binding = await this.dependencies.threadBinding(params.threadId);
    if (!binding || binding.id !== params.threadId)
      throw new RelayRefusal("The assistant conversation is unavailable.");
    if (params.projectId !== undefined && binding.projectId !== params.projectId)
      throw new RelayRefusal("Assistant thread scope changed or belongs to another project.");
    if (binding.projectId)
      await assertAssistantThreadScope(
        this.dependencies.threadBinding,
        params.threadId,
        binding.projectId,
      );
    const settings = await this.dependencies.settings();
    if (!(await context.authorized())) throw new RelayRefusal("Device authorization was revoked.");
    const previous = this.byDevice.get(device);
    const recent = this.recentHistory.get(device);
    const recapTurns = previous
      ? previous.provider === params.provider &&
        previous.threadId === params.threadId &&
        previous.scopeProjectId === binding.projectId
        ? previous.snapshotHistory()
        : []
      : recent &&
          recent.provider === params.provider &&
          recent.threadId === params.threadId &&
          recent.projectId === binding.projectId &&
          this.now() - recent.at <= RELAY_RECONNECT_RECAP_MS
        ? recent.turns
        : [];
    this.recentHistory.delete(device);
    previous?.end("replaced");
    const { work, sameProvider } = this.workFor(
      device,
      params.threadId,
      binding.projectId,
      params.provider,
    );
    const recap = [relayRecap(recapTurns), work.work.recap(sameProvider)]
      .filter(Boolean)
      .join("\n\n");
    const session = new RelaySession(
      device,
      params.threadId,
      binding.projectId,
      params.provider,
      params.language ?? "en",
      settings,
      params.duplex !== false,
      params.workEvents === true,
      { authorized: context.authorized, principalId: device },
      this.dependencies,
      work,
      (ended) => this.release(ended),
    );
    this.sessions.set(session.lease, session);
    this.byDevice.set(device, session);
    await session.open(recap);
    work.attach(session);
    session.ready();
    return { lease: session.lease, inRate: VOICE_RELAY_IN_RATE, outRate: VOICE_RELAY_OUT_RATE };
  }

  private workKey(device: string, threadId: string, projectId?: string) {
    return JSON.stringify([device, threadId, projectId ?? null]);
  }
  private workFor(
    device: string,
    threadId: string,
    projectId: string | undefined,
    provider: RealtimeProvider,
  ) {
    for (const [key, { work }] of this.works)
      if (work.stale(RELAY_CONNECT_TIMEOUT_MS * 2)) {
        work.dispose();
        this.works.delete(key);
      }
    const key = this.workKey(device, threadId, projectId);
    const existing = this.works.get(key);
    const sameProvider = existing?.provider === provider;
    const work =
      existing?.work ?? new RelayWork(threadId, projectId, this.dependencies, () => this.now());
    // What another provider did not get to say stays in the conversation as text.
    if (existing) work.work.forgetBefore(sameProvider ? TELL_MAX_AGE_MS : -1);
    this.works.set(key, { work, provider });
    return { work, sameProvider };
  }
  /** The call ended: its work goes on unless the device or the Host may no longer do it. */
  private releaseWork(session: RelaySession) {
    const key = this.workKey(session.device, session.threadId, session.scopeProjectId);
    const work = this.works.get(key)?.work;
    if (!work) return;
    work.detach(session);
    if (session.endReason === "revoked" || session.endReason === "stopping") {
      work.dispose({ abort: true });
      this.works.delete(key);
    } else if (session.endReason === "ended") {
      // What has already run is still told when the owner calls again soon.
      work.work.cancelUnsent();
    }
  }

  private release(session: RelaySession) {
    this.sessions.delete(session.lease);
    if (this.byDevice.get(session.device) === session) this.byDevice.delete(session.device);
    this.releaseWork(session);
    if (session.endReason === "provider" || session.endReason === "expired") {
      const turns = session.snapshotHistory();
      if (turns.length)
        this.recentHistory.set(session.device, {
          lease: session.lease,
          provider: session.provider,
          threadId: session.threadId,
          projectId: session.scopeProjectId,
          turns,
          at: this.now(),
        });
    } else if (session.endReason === "revoked" || session.endReason === "ended") {
      this.recentHistory.delete(session.device);
    }
    this.ended.set(session.lease, session);
    while (this.ended.size > 32) this.ended.delete(this.ended.keys().next().value!);
  }

  private owned(lease: string, context: HostDomainContext, allowEnded = false) {
    const session = this.sessions.get(lease) ?? (allowEnded ? this.ended.get(lease) : undefined);
    if (!session || session.device !== context.principalId)
      throw new RelayRefusal("This voice call is no longer active.");
    session.touch();
    return session;
  }

  audio(
    params: { lease: string; seq: number; audio: string; playedMs?: number },
    context: HostDomainContext,
  ) {
    return this.owned(params.lease, context).audio(params.seq, params.audio, params.playedMs);
  }

  text(params: { lease: string; text: string; clientTurnId?: string }, context: HostDomainContext) {
    return this.owned(params.lease, context).text(params.text, params.clientTurnId);
  }

  async next(params: { lease: string; cursor: number }, context: HostDomainContext) {
    const session = this.owned(params.lease, context, true);
    const result = await session.next(params.cursor, context.signal);
    // The final `ended` event was read: forget the lease.
    if (session.isClosed && result.events.some((event) => event.type === "ended"))
      this.ended.delete(session.lease);
    return result;
  }

  interrupt(
    params: { lease: string; playedMs: number; stopWork?: boolean },
    context: HostDomainContext,
  ) {
    return this.owned(params.lease, context).interrupt(params.playedMs, params.stopWork);
  }

  end(params: { lease: string }, context: HostDomainContext) {
    const device = context.principalId;
    if (device && this.recentHistory.get(device)?.lease === params.lease)
      this.recentHistory.delete(device);
    const session = this.sessions.get(params.lease) ?? this.ended.get(params.lease);
    if (!session || session.device !== context.principalId) return { ended: true };
    session.end("ended");
    this.ended.delete(session.lease);
    return { ended: true };
  }

  /** Host shutdown. */
  close() {
    // oxlint-disable-next-line unicorn/no-useless-spread -- snapshot: end() removes the session from the map being iterated
    for (const session of [...this.sessions.values()]) session.end("stopping");
    for (const { work } of this.works.values()) work.dispose({ abort: true });
    this.works.clear();
    this.ended.clear();
    this.recentHistory.clear();
  }

  get activeCount() {
    return this.sessions.size;
  }
}
