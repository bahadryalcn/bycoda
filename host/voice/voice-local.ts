import { spawnOffMainThread, type OffloadedChild } from "../execution/spawn-worker";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import type { DiagnosticLogFields } from "@bycoda/account-contracts";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { createInterface } from "node:readline";
import { measure } from "../diagnostics/perf-metrics";
import { createLogger } from "../diagnostics/logger";
import { currentRequestTrace, type RequestOutcome } from "../diagnostics/request-trace";
import { localVoicePython } from "./voice-python";
import { ggufWorkerArgs, ownedGgufModel } from "./voice-gguf";
import {
  inspectVoiceRuntime,
  voiceRuntimeConfig,
  type VoiceRuntimeConfig,
  type VoiceRuntimeStatus,
} from "./voice-runtime";
import { VoiceSpeechService, type VoiceSpeechDependencies } from "./voice-speech";

/** `turn`: the recognizer can judge from a pause whether the sentence is finished. */
export type LocalVoiceInfo = {
  lease: string;
  model: string;
  device: string;
  turn?: boolean;
  detectOnly?: boolean;
};
/** `complete: false` (endpoint checks only): the speaker paused mid-sentence; no text. */
export type LocalVoiceTranscript =
  | { text: string; language: string; inferenceMs: number; complete?: true }
  | { complete: boolean };

const voiceStartLog = createLogger("host.voice");
const SLOW_VOICE_START_MS = 5_000;
type StartPhase = { at: number; outcome: "ready" | "failed" | "cached" | "not-ready"; ms?: number };
/** Why a start was refused, for the startup log; `none` while no refusal was named. */
type StartRefusal =
  | "settings-changed"
  | "config-invalid"
  | "probe"
  | "recognizer"
  | "speech"
  | "none";
/** Request outcomes that mean the transport will not deliver this start's result to anyone. */
const ABANDONED_REQUEST = new Set<RequestOutcome>(["cancelled", "disconnected", "deadline"]);
type StartPhases = Partial<Record<"probe" | "recognizer" | "speech", StartPhase>>;

function recognizerKey(config: VoiceRuntimeConfig): string {
  const {
    ttsPath: _ttsPath,
    engine: _engine,
    voiceId: _voiceId,
    natural,
    dictationLanguage,
    dictationSilenceFilter,
    ...recognizer
  } = config;
  // `natural` affects the recognizer only when it selects an owned GGUF model (`natural === false`).
  // `"auto"` language and `true` silence filter match the Python worker's defaults.
  return JSON.stringify({
    ...recognizer,
    ...(ownedGgufModel(homedir(), config.whisperPath) ? { natural } : {}),
    ...(dictationLanguage && dictationLanguage !== "auto" ? { dictationLanguage } : {}),
    ...(dictationSilenceFilter === false ? { dictationSilenceFilter: false } : {}),
  });
}

/** Installation fields that `inspectVoiceRuntime` actually checks; ignores dictation/voice preferences. */
function probeKey(config: VoiceRuntimeConfig): string {
  return JSON.stringify({
    ...(config.python ? { python: config.python } : {}),
    ...(config.whisperPath ? { whisperPath: config.whisperPath } : {}),
    ...(config.whisperModel ? { whisperModel: config.whisperModel } : {}),
    ...(config.whisperExact ? { whisperExact: config.whisperExact } : {}),
    ...(config.ttsPath ? { ttsPath: config.ttsPath } : {}),
    natural: config.natural !== false,
    ...(config.engine ? { engine: config.engine } : {}),
    ...(config.device ? { device: config.device } : {}),
  });
}

async function timeStartPhase<T>(
  phases: StartPhases,
  name: keyof StartPhases,
  work: () => Promise<T>,
): Promise<T> {
  const phase: StartPhase = { at: monotonicNow(), outcome: "failed" };
  phases[name] = phase;
  try {
    const value = await work();
    phase.outcome = "ready";
    return value;
  } finally {
    phase.ms = elapsedSince(phase.at);
  }
}

export function validateVoiceAudio(audio: unknown, language: unknown) {
  if (
    typeof audio !== "string" ||
    audio.length < 4268 ||
    audio.length > 1_280_000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)
  )
    throw new Error("Invalid voice audio.");
  const bytes = Buffer.from(audio, "base64");
  if (
    bytes.length < 3200 ||
    bytes.length > 960_000 ||
    bytes.length % 2 ||
    bytes.toString("base64") !== audio
  )
    throw new Error("Invalid voice audio.");
  if (language !== undefined && (typeof language !== "string" || !/^[a-z]{2}$/.test(language)))
    throw new Error("Invalid voice language.");
  return { audio, language };
}

/**
 * After the last dictation ends, the recognizer stays loaded this long so the
 * next dictation starts at once instead of reloading Whisper.
 */
export const DICTATION_WARM_MS = 5 * 60_000;

/** One slow transcription fails alone after this long; the worker keeps running. */
export const LOCAL_REQUEST_TIMEOUT_MS = 30_000;
/**
 * A worker that owes replies and sends nothing at all for this long is treated as hung
 * and restarted. Any reply (also a late one for a timed-out request) proves it is alive.
 */
export const LOCAL_WORKER_UNRESPONSIVE_MS = 120_000;
/** Requests the worker may owe at once, including timed-out ones it has not answered yet. */
const MAX_OUTSTANDING_REQUESTS = 2;
/** How long a ready installation probe is trusted; startup failure discards it sooner. */
export const VOICE_PROBE_REUSE_MS = 10 * 60_000;

/**
 * Hosts before shared reply voices refused every spoken phone call while any dictation (also the
 * phone's own) held the recognizer. Kept so clients can still translate that older reason.
 */
export const VOICE_IN_USE_WITHOUT_SPEECH =
  "Voice is in use on this computer without spoken replies. End voice on the computer, then try again.";
/** A phone asked for spoken replies while a voice conversation without a reply voice is running. */
export const VOICE_CONVERSATION_WITHOUT_SPEECH =
  "A voice conversation without spoken replies is running on this computer. End it there, then try again.";

function busyError() {
  return new Error("Speech recognition is busy. Please speak again after transcription.");
}

/** One on-demand recognizer per host. Leases keep other desktop windows independent. */
export class LocalVoiceService {
  private speech: VoiceSpeechService;
  private runtime: VoiceRuntimeConfig = {};
  private runtimeKey = "";
  private child?: OffloadedChild;
  private loading?: Promise<{ model: string; device: string; turn: boolean }>;
  private leases = new Map<string, number>();
  private requests = new Map<
    string,
    {
      resolve: (value: LocalVoiceTranscript) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  /**
   * Requests that timed out for their caller while the single-threaded worker may still be
   * computing them. They keep counting as queued work and their late replies are dropped.
   */
  private orphans = new Set<string>();
  /** Restarts a worker that owes replies but has gone silent. */
  private watchdog?: ReturnType<typeof setTimeout>;
  private idle?: ReturnType<typeof setInterval>;
  private starting = 0;
  /** Recognition-only leases. Only a wake listener gets a vocabulary hint, never the shared worker config. */
  private dictation = new Map<string, string | undefined>();
  /** Leases that give way to a client with other settings, and how each holder hears of it. */
  private yielding = new Map<string, () => void>();
  /** Starts in flight that hold or will hold only a yielding lease. */
  private yieldingStarts = 0;
  /** Starts in flight that may hold a voice conversation (not recognition only). */
  private conversationStarts = 0;
  /**
   * Reply voice settings a phone call brought to a recognizer that dictation loaded without one.
   * The recognizer keeps the dictation's settings; only speech uses these.
   */
  private adoptedSpeech?: VoiceRuntimeConfig;
  /** Set while an unused recognizer is kept loaded for the next dictation. */
  private warm?: ReturnType<typeof setTimeout>;
  /** Last ready probe; survives `close` so reconnecting skips the Python scan. */
  private probe?: { key: string; at: number; found: VoiceRuntimeStatus };
  /** In-flight installation probes coalesced by normalized `probeKey`. */
  private probing = new Map<string, Promise<VoiceRuntimeStatus>>();
  private probeRevision = 0;

  /** `cloudKey` (Host vault) enables the ElevenLabs reply voice; omitted, it reports no key. */
  constructor(private readonly dependencies: VoiceSpeechDependencies = {}) {
    this.speech = new VoiceSpeechService(dependencies);
  }

  /**
   * Includes asynchronous preflight so setup cannot race a new voice connection.
   * A recognizer kept warm without connections is not active; `close` unloads it.
   */
  get isActive(): boolean {
    return (
      this.starting > 0 ||
      this.leases.size > 0 ||
      this.requests.size > 0 ||
      (!this.warm && Boolean(this.loading || this.child))
    );
  }

  /**
   * `recognitionOnly` (dictation) shares the recognizer without loading natural speech.
   * `joinLoaded` (the paired phone) joins a runtime another client already loaded with other
   * settings instead of being refused: the phone cannot disconnect the computer's own voice.
   * Desktop windows omit it so their changed settings are applied, not silently ignored.
   * `yields` marks an optional use: when a client needs other settings and nobody else holds the
   * recognizer, the lease ends, `yields` is called and that client is served.
   */
  async start(
    value?: unknown,
    recognitionOnly = false,
    options: { joinLoaded?: boolean; yields?: () => void } = {},
  ): Promise<LocalVoiceInfo> {
    const startedAt = monotonicNow();
    const phases: StartPhases = {};
    const trace = currentRequestTrace();
    const recognizerPresentAtStart = this.loading !== undefined;
    const speechStartedAtStart = this.speech.started;
    let outcome = "failed";
    const refusal: { reason: StartRefusal } = { reason: "none" };
    this.starting++;
    if (options.yields) this.yieldingStarts++;
    if (!recognitionOnly) this.conversationStarts++;
    try {
      const info = await this.startRuntime(
        value,
        recognitionOnly,
        options.joinLoaded === true,
        phases,
        refusal,
        options.yields,
      );
      // The caller gave up while the models loaded (its window closed, its request was cancelled or
      // timed out): the transport drops this result, so nobody would ever release the lease. An
      // orphan lease kept the runtime as in use until the idle sweep, refusing a reconnect with
      // other settings meanwhile. Released, dictation leaves the recognizer warm for the retry.
      // shortcut: reads the finished request's trace because the owner RPC passes no abort signal;
      // take the request signal once the dispatchers hand one to voice handlers.
      if (trace?.outcome && ABANDONED_REQUEST.has(trace.outcome)) {
        outcome = "abandoned";
        this.release(info.lease);
        return info;
      }
      outcome = "ready";
      return info;
    } finally {
      this.starting--;
      if (options.yields) this.yieldingStarts--;
      if (!recognitionOnly) this.conversationStarts--;
      const totalMs = Math.round(elapsedSince(startedAt));
      if (outcome === "failed" || totalMs >= SLOW_VOICE_START_MS) {
        // A failure the start did not name itself came from loading the recognizer or the speech voice.
        if (outcome === "failed" && refusal.reason === "none")
          refusal.reason = phases.speech?.outcome === "failed" ? "speech" : "recognizer";
        const fields: Record<string, DiagnosticLogFields[string]> = {
          traceId: trace?.id,
          outcome,
          reason: refusal.reason,
          totalMs,
          recognitionOnly,
          recognizerPresentAtStart,
          speechStartedAtStart,
        };
        for (const name of ["probe", "recognizer", "speech"] as const) {
          const phase = phases[name];
          fields[`${name}Outcome`] = phase
            ? phase.ms === undefined
              ? "pending"
              : phase.outcome
            : "skipped";
          if (phase) fields[`${name}Ms`] = Math.round(phase.ms ?? elapsedSince(phase.at));
        }
        voiceStartLog.warn("local voice startup", fields);
      }
    }
  }

  private async startRuntime(
    value: unknown,
    recognitionOnly: boolean,
    joinLoaded: boolean,
    phases: StartPhases,
    refusal: { reason: StartRefusal },
    yields?: () => void,
  ): Promise<LocalVoiceInfo> {
    refusal.reason = "config-invalid";
    const config = voiceRuntimeConfig(value);
    const phrase =
      recognitionOnly && value && typeof value === "object" && "wakePhrase" in value
        ? value.wakePhrase
        : undefined;
    if (phrase !== undefined && (typeof phrase !== "string" || phrase.length > 128))
      throw new Error("Invalid wake phrase.");
    // Separate vocabulary items in reverse order. Supplying the complete phrase can make
    // the decoder echo it for a different name. Keep single-word triggers unprompted.
    const words = phrase?.match(/[\p{L}\p{M}\p{N}]+/gu);
    const wakeWords = words && words.length > 1 ? words.reverse().join(", ") : undefined;
    refusal.reason = "none";
    const { idleUnloadMinutes, ...workerConfig } = config;
    const key = JSON.stringify(workerConfig);
    let reusingWarmRecognizer = false;
    if (this.warm) {
      clearTimeout(this.warm);
      this.warm = undefined;
      if (this.runtimeKey !== key && !this.leases.size) {
        // Warm dictation uses the recognizer only. Keep the original full configuration
        // so a later conversation still verifies its own requested speech settings.
        reusingWarmRecognizer =
          recognitionOnly &&
          !!this.runtimeKey &&
          recognizerKey(JSON.parse(this.runtimeKey) as VoiceRuntimeConfig) ===
            recognizerKey(workerConfig);
        if (!reusingWarmRecognizer) this.close();
      }
    }
    // Talk wins over a runtime held only by dictation or wake leases with other settings, as long as
    // none is transcribing. Those leases expire and their clients start again.
    if (
      this.loading &&
      this.runtimeKey !== key &&
      !recognitionOnly &&
      !joinLoaded &&
      !this.requests.size &&
      this.onlyDictation()
    )
      this.close();
    // An optional use never refuses anybody. Its own start may still be loading.
    if (
      this.loading &&
      this.runtimeKey !== key &&
      !joinLoaded &&
      this.yielding.size + this.yieldingStarts > 0 &&
      this.starting - this.yieldingStarts === 1 &&
      [...this.leases.keys()].every((lease) => this.yielding.has(lease))
    ) {
      const holders = [...this.yielding.values()];
      this.close();
      for (const yielded of holders) yielded();
    }
    /** Whether this start uses a runtime loaded for other settings. */
    let joined = false;
    /** Set when this start brings the reply voice a dictation-only runtime lacks. */
    let adopt = false;
    const join = (message: string) => {
      if (!joinLoaded) {
        refusal.reason = "settings-changed";
        throw new Error(message);
      }
      // Any loaded recognizer can transcribe; a reply voice exists only if the owner enabled it.
      // Dictation alone (the computer's or this phone's) chose no reply voice, so the call brings its own.
      // Only a running voice conversation that chose silent replies keeps the refusal.
      if (!recognitionOnly && config.natural && !this.speechConfig.natural) {
        if (!this.onlyDictation()) {
          refusal.reason = "speech";
          throw new Error(VOICE_CONVERSATION_WITHOUT_SPEECH);
        }
        adopt = true;
      }
      joined = true;
    };
    if (this.loading && this.runtimeKey !== key && !reusingWarmRecognizer)
      join("Voice settings changed. Disconnect voice in other windows before reconnecting.");
    if (!this.loading) {
      if (value !== undefined) {
        const found = await this.inspectInstallation(config, phases);
        if (!found.ready) {
          refusal.reason = "probe";
          const page = recognitionOnly ? "Dictation" : "Voice assistant";
          throw new Error(
            `Voice setup is incomplete: ${found.missing.join(", ")}. Open Settings > ${page}. Choose Locate files or Install.`,
          );
        }
        // A concurrent start may have finished probing while this one was waiting.
        if (this.loading && this.runtimeKey !== key)
          join("Another voice configuration is connected.");
        if (!this.loading) {
          this.runtime = {
            ...config,
            python: found.python,
            whisperPath: found.whisperPath,
            ttsPath: found.ttsPath,
          };
          this.runtimeKey = key;
        }
      } else if (!this.loading) {
        this.runtime = config;
        this.runtimeKey = key;
      }
    }
    if (adopt) {
      // The dictation probe did not look for speech files; this call's settings must be installed.
      const found = await this.inspectInstallation(config, phases);
      if (!found.ready) {
        refusal.reason = "probe";
        throw new Error(
          `Voice setup is incomplete: ${found.missing.join(", ")}. Open Settings > Voice assistant. Choose Locate files or Install.`,
        );
      }
      if (!this.loading) throw new Error("Local voice disconnected.");
      // A concurrent call may have brought a reply voice while this one probed.
      if (!this.speechConfig.natural) {
        if (!this.onlyDictation()) {
          refusal.reason = "speech";
          throw new Error(VOICE_CONVERSATION_WITHOUT_SPEECH);
        }
        this.adoptedSpeech = { ...config, python: found.python, ttsPath: found.ttsPath };
      }
    }
    // A joined runtime keeps its owner's idle timeout.
    if (recognitionOnly && !joined) this.runtime.idleUnloadMinutes = idleUnloadMinutes;
    const info = await this.loadModels(recognitionOnly, phases);
    // A start sharing this load may have been abandoned and left the recognizer warm. A live lease
    // owns the runtime again, so its own release decides between warm and unload.
    if (this.warm) {
      clearTimeout(this.warm);
      this.warm = undefined;
    }
    const lease = randomUUID();
    this.leases.set(lease, monotonicNow());
    if (yields) this.yielding.set(lease, yields);
    if (recognitionOnly) this.dictation.set(lease, wakeWords);
    if (!this.idle) {
      this.idle = setInterval(() => {
        for (const [id, used] of this.leases)
          if (elapsedSince(used) > 90_000) {
            this.leases.delete(id);
            this.dictation.delete(id);
            this.yielding.delete(id);
            this.speech.release(id);
          }
        if (!this.leases.size && !this.requests.size) this.close();
      }, 15_000);
      this.idle.unref();
    }
    return { ...info, lease, ...(recognitionOnly && info.turn ? { detectOnly: true } : {}) };
  }

  /** The reply voice settings in effect: the runtime's own, or those a phone call brought. */
  private get speechConfig(): VoiceRuntimeConfig {
    return this.adoptedSpeech ?? this.runtime;
  }

  /** No voice conversation holds or is opening a lease besides the start asking (dictation only). */
  private onlyDictation() {
    for (const lease of this.leases.keys()) if (!this.dictation.has(lease)) return false;
    return this.conversationStarts <= 1;
  }

  /** Always refresh the settings UI. Wake checks the same recognition-only
   * installation before opening the mic, so its first burst can skip a scan. */
  async inspect(value: unknown): Promise<VoiceRuntimeStatus> {
    const { idleUnloadMinutes: _idle, ...config } = voiceRuntimeConfig(value);
    const revision = this.probeRevision;
    const found = await inspectVoiceRuntime(value, {
      cloudKey: async (provider) => Boolean(await this.dependencies.cloudKey?.(provider)),
    });
    if (config.natural === false && revision === this.probeRevision) {
      const key = probeKey(config);
      if (found.ready) this.probe = { key, at: monotonicNow(), found };
      else if (this.probe?.key === key) this.probe = undefined;
    }
    return found;
  }

  private async inspectInstallation(config: VoiceRuntimeConfig, phases: StartPhases) {
    const key = probeKey(config);
    const known = this.probe;
    if (known?.key === key && elapsedSince(known.at) < VOICE_PROBE_REUSE_MS) {
      phases.probe = { at: monotonicNow(), outcome: "cached", ms: 0 };
      return known.found;
    }
    const existing = this.probing.get(key);
    if (existing) {
      const found = await timeStartPhase(phases, "probe", () => existing);
      if (!found.ready && phases.probe) phases.probe.outcome = "not-ready";
      return found;
    }
    const revision = ++this.probeRevision;
    const cloudKey = this.dependencies.cloudKey;
    const scan = measure("voice.local.start.inspect", () =>
      inspectVoiceRuntime(config, {
        readinessOnly: true,
        cloudKey: async (provider) => Boolean(await cloudKey?.(provider)),
      }),
    );
    this.probing.set(key, scan);
    try {
      const found = await timeStartPhase(phases, "probe", () => scan);
      if (!found.ready && phases.probe) phases.probe.outcome = "not-ready";
      if (revision === this.probeRevision)
        this.probe = found.ready ? { key, at: monotonicNow(), found } : undefined;
      return found;
    } finally {
      if (this.probing.get(key) === scan) this.probing.delete(key);
    }
  }

  /**
   * Resolves only when every model this start needs is ready. CPU and cloud speech load beside
   * the recognizer; VoxCPM2 waits for it so two models never claim GPU memory at the same time.
   */
  private async loadModels(recognitionOnly: boolean, phases: StartPhases) {
    const worker = timeStartPhase(phases, "recognizer", () =>
      this.loading
        ? this.ensureWorker()
        : measure("voice.local.start.worker", () => this.ensureWorker()),
    );
    const loading = this.loading;
    const loadSpeech = () =>
      timeStartPhase(phases, "speech", () =>
        this.speech.started
          ? this.speech.start(this.speechConfig)
          : measure("voice.local.start.speech", () => this.speech.start(this.speechConfig)),
      );
    const needsSpeech = this.speechConfig.natural && !recognitionOnly;
    try {
      if (needsSpeech && this.speechConfig.engine !== "voxcpm2") {
        const [info] = await Promise.all([worker, loadSpeech()]);
        return info;
      }
      const info = await worker;
      if (needsSpeech) await loadSpeech();
      return info;
    } catch (error) {
      // A cancelled launch can report its close after the next launch began.
      if (this.loading && this.loading !== loading) throw error;
      this.forgetRuntime();
      // A reply voice that failed to start is not kept for the next call.
      if (!this.speech.started) this.adoptedSpeech = undefined;
      if (!this.leases.size) this.close();
      throw error;
    }
  }

  /** The installation changed or failed to start: the next start probes it again. */
  forgetRuntime() {
    this.probeRevision++;
    this.probe = undefined;
    this.probing.clear();
  }

  keepAlive(lease: unknown) {
    this.checkLease(lease);
    return { ready: Boolean(this.child) };
  }

  release(lease: unknown) {
    // A release from an earlier connection has no authority over a replacement worker.
    if (typeof lease !== "string" || !this.leases.delete(lease)) return { released: true };
    this.yielding.delete(lease);
    const dictation = this.dictation.delete(lease);
    this.speech.release(lease);
    if (this.leases.size || this.warm) return { released: true };
    // Ending dictation keeps a loaded recognizer briefly; the companion unloads.
    if (dictation && this.child && !this.requests.size) this.keepWarm();
    else this.close();
    return { released: true };
  }

  private keepWarm() {
    if (this.idle) clearInterval(this.idle);
    this.idle = undefined;
    const duration = (this.runtime.idleUnloadMinutes ?? DICTATION_WARM_MS / 60_000) * 60_000;
    if (!duration) {
      this.close();
      return;
    }
    this.warm = setTimeout(() => {
      this.warm = undefined;
      if (!this.leases.size && !this.requests.size) this.close();
    }, duration);
    this.warm.unref();
  }

  speak(lease: unknown, text: unknown, language?: unknown) {
    this.checkLease(lease);
    return this.speech.speak(String(lease), text, language);
  }
  nextSpeech(lease: unknown, id: unknown) {
    this.checkLease(lease);
    return this.speech.next(String(lease), id);
  }
  cancelSpeech(lease: unknown, id: unknown) {
    this.checkLease(lease);
    this.speech.cancel(String(lease), id);
    return { cancelled: true };
  }

  async transcribe(
    lease: unknown,
    audio: unknown,
    language?: unknown,
    endpoint?: unknown,
    languageLock?: unknown,
  ): Promise<LocalVoiceTranscript> {
    this.checkLease(lease);
    if (
      languageLock !== undefined &&
      (typeof languageLock !== "string" || !/^[a-z]{2,3}$/.test(languageLock))
    )
      throw new Error("Invalid voice language.");
    const wakeWords = typeof lease === "string" ? this.dictation.get(lease) : undefined;
    const data = {
      ...validateVoiceAudio(audio, language),
      ...(wakeWords ? { wakeWords } : {}),
      ...(endpoint === true || endpoint === "detect" ? { endpoint } : {}),
      ...(languageLock ? { languageLock } : {}),
    };
    if (this.outstanding >= MAX_OUTSTANDING_REQUESTS) throw busyError();
    await this.ensureWorker();
    // The lease may have been released, or the worker closed, while it was loading.
    this.checkLease(lease);
    const child = this.child;
    if (!child) throw new Error("Local voice disconnected.");
    if (this.outstanding >= MAX_OUTSTANDING_REQUESTS) throw busyError();
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // Only this caller fails. The worker may still finish; its late reply is dropped,
        // and the watchdog restarts it only if it stops answering altogether.
        if (!this.requests.delete(id)) return;
        this.orphans.add(id);
        reject(new Error("Local speech recognition timed out."));
      }, LOCAL_REQUEST_TIMEOUT_MS);
      this.requests.set(id, { resolve, reject, timer });
      this.watchWorker(child, false);
      child.stdin!.write(JSON.stringify({ id, ...data }) + "\n", (error) => {
        if (!error) return;
        // A dead pipe also raises the stdin 'error' event, which restarts the worker.
        const pending = this.requests.get(id);
        if (!pending) return;
        clearTimeout(pending.timer);
        this.requests.delete(id);
        pending.reject(new Error("Local speech recognition failed."));
        this.watchWorker(child, true);
      });
    });
  }

  private get outstanding() {
    return this.requests.size + this.orphans.size;
  }

  /**
   * Arms (or with `restart`, re-arms after proof of life) the hung-worker deadline while the
   * worker owes replies. A stale worker never closes its replacement.
   */
  private watchWorker(child: OffloadedChild, restart: boolean) {
    if (restart && this.watchdog) {
      clearTimeout(this.watchdog);
      this.watchdog = undefined;
    }
    if (this.watchdog || !this.outstanding) return;
    this.watchdog = setTimeout(() => {
      this.watchdog = undefined;
      if (this.child === child) this.close();
    }, LOCAL_WORKER_UNRESPONSIVE_MS);
    this.watchdog.unref();
  }

  private checkLease(lease: unknown) {
    if (typeof lease !== "string" || !this.leases.has(lease))
      throw new Error("Voice connection expired. Start voice again.");
    this.leases.set(lease, monotonicNow());
  }

  private ensureWorker() {
    if (this.loading) return this.loading;
    const python =
      this.runtime.python ||
      process.env.BYCODA_VOICE_PYTHON ||
      (process.platform === "win32" ? "python" : "python3");
    const gguf =
      this.runtime.natural === false && ownedGgufModel(homedir(), this.runtime.whisperPath);
    const command = gguf ? process.execPath : python;
    const args = gguf
      ? ggufWorkerArgs(homedir(), gguf.path, gguf.model)
      : ["-u", "-c", localVoicePython];
    this.loading = new Promise<{ model: string; device: string; turn: boolean }>(
      (resolve, reject) => {
        const child = (this.child = spawnOffMainThread(command, args, {
          windowsHide: true,
          stderr: "drain",
          env: {
            ...process.env,
            PYTHONIOENCODING: "utf-8",
            BYCODA_VOICE_CONFIG: JSON.stringify(this.runtime),
          },
        }));
        let ready = false;
        const timer = setTimeout(() => {
          reject(new Error("Local voice startup timed out."));
          // A replaced worker's timer must not tear down its successor and the new leases.
          if (this.child === child) this.close();
        }, 45_000);
        createInterface({ input: child.stdout! }).on("line", (line) => {
          // Output of a closed or replaced worker is not this worker's protocol.
          if (this.child !== child || line.length > 32000) return;
          let message: Record<string, unknown>;
          try {
            const parsed: unknown = JSON.parse(line);
            if (!parsed || typeof parsed !== "object") return;
            message = parsed as Record<string, unknown>;
          } catch {
            return; // A library warning on stdout is not a worker failure.
          }
          if (
            message.ready &&
            typeof message.model === "string" &&
            typeof message.device === "string"
          ) {
            if (ready) return;
            ready = true;
            clearTimeout(timer);
            resolve({
              model: message.model,
              device: message.device,
              turn: message.turn === true,
            });
            return;
          }
          if (!ready) {
            if (!message.id && message.error) {
              clearTimeout(timer);
              reject(new Error(String(message.error)));
              this.close();
            }
            return;
          }
          if (typeof message.id !== "string") return;
          // Any reply, also a late one for a timed-out request, proves the worker is alive.
          const late = this.orphans.delete(message.id);
          const pending = late ? undefined : this.requests.get(message.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.requests.delete(message.id);
          }
          this.watchWorker(child, true);
          if (!pending) return;
          if (typeof message.detected === "boolean")
            pending.resolve({ complete: message.detected });
          else if (message.complete === false) pending.resolve({ complete: false });
          else if (typeof message.text === "string" && message.text.length <= 16000)
            pending.resolve({
              text: message.text,
              language: String(message.language),
              inferenceMs: Number(message.inferenceMs),
              ...(message.complete === true ? { complete: true as const } : {}),
            });
          else pending.reject(new Error("Local speech recognition failed."));
        });
        const failed = () => {
          clearTimeout(timer);
          if (this.child !== child) {
            reject(new Error("Local voice disconnected."));
            return;
          }
          reject(
            new Error(
              gguf
                ? "The local GGUF model could not be loaded."
                : "Local voice needs Python, faster-whisper and a cached Whisper model on this computer.",
            ),
          );
          this.close();
        };
        child.on("error", failed);
        child.on("exit", failed);
        // A launch cancelled while queued closes without a process exit.
        child.on("close", failed);
        // A dead worker pipe (EPIPE) must fail pending requests instead of crashing the Host.
        child.stdin!.on("error", failed);
      },
    );
    return this.loading;
  }

  close() {
    this.speech.close();
    this.adoptedSpeech = undefined;
    const child = this.child;
    this.child = undefined;
    this.loading = undefined;
    this.leases.clear();
    this.dictation.clear();
    this.yielding.clear();
    if (this.idle) clearInterval(this.idle);
    this.idle = undefined;
    if (this.warm) clearTimeout(this.warm);
    this.warm = undefined;
    if (this.watchdog) clearTimeout(this.watchdog);
    this.watchdog = undefined;
    this.orphans.clear();
    for (const pending of this.requests.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("Local voice disconnected."));
    }
    this.requests.clear();
    child?.kill();
  }
}
