import captureUrl from "./voiceCapture.js?url&no-inline";
import {
  localVoiceBackend,
  type CloudDictationProvider,
  type VoiceRuntimeConfig,
} from "./localVoiceClient";
import { VoiceVad, pcmBase64, resamplePcm } from "../../../shared/model/voice-realtime/voiceVad";
import { errorText } from "../../../shared/lib/errors";
import { openMicrophone, silenceCaptureAudioOutput, stopMicrophone } from "./microphoneAccess";
import { t } from "../../../shared/i18n";
import {
  dictationFillerLanguage,
  processDictationText,
  type DictationProcessingOptions,
} from "./dictationProcessing";
import { reportDictationLanguage } from "./dictationActivity";
import type { TranscriptUtterance } from "./liveTranscript";
import { LocalPreview, PREVIEW_SECONDS } from "./localPreview";
import { acceptedVoiceLanguage } from "../../../shared/model/voice-realtime/voiceSpokenLanguage";

const noop = () => {};
/** A forgotten microphone closes after this much audio without any recognized words. */
const SILENT_STOP_SECONDS = 120;
/** Longest wait for the last captured block when dictation stops. */
const DRAIN_MS = 150;
/** Audio arrives many times a second. A longer gap means the computer slept. */
const CAPTURE_GAP_MS = 10_000;

export type DictationState = "idle" | "starting" | "listening" | "finishing";
/** `complete` is false when pending words were cancelled; `problem` is a failure while ending. */
export type DictationResult = { complete: boolean; problem?: string };
type Callbacks = {
  /**
   * Recognized speech in spoken order. A partial utterance is replaced by the next
   * update with its id. The final one may be empty when it turned out to be no speech.
   */
  utterance: (utterance: TranscriptUtterance) => void;
  state: (state: DictationState) => void;
  error: (message: string) => void;
  /** Normalized microphone RMS; zero after capture stops. */
  level?: (level: number) => void;
};

/**
 * Microphone-to-text for the composer, with the local recognizer (no natural
 * speech) or a cloud speech-to-text provider through the Host. With the local
 * recognizer a phrase in progress is previewed about every second. With a provider, the
 * installed local recognizer makes the preview if there is one, and the provider's text is
 * the final one. Each pause ends the phrase, which is transcribed and handed over at
 * once; stopping transcribes the unfinished phrase.
 */
export class Dictation {
  private readonly captureAbort = new AbortController();
  private lease?: string;
  private stream?: MediaStream;
  private audio?: AudioContext;
  private source?: MediaStreamAudioSourceNode;
  private capture?: AudioWorkletNode;
  private vad?: VoiceVad;
  private heartbeat?: ReturnType<typeof setInterval>;
  /** Resolves to the recognizer lease; capture does not wait for it. */
  private backend?: Promise<string>;
  private localFallback?: Promise<string>;
  /** Completion of the latest recognition requests, bounding concurrency. */
  private inflight: Promise<void>[] = [];
  /** Keeps phrases in spoken order even when recognition overlaps. */
  private queue: Promise<void> = Promise.resolve();
  private closed = false;
  /** Set once stop begins: no more capture, only the rest of the text. */
  private ending = false;
  private stopping?: Promise<void>;
  /** Whether everything that was said got its final text. */
  private complete = false;
  /** A failure since `finishForSend` was called. */
  private problem?: string;
  /** Live words while a provider makes the final text. */
  private localPreview?: LocalPreview;
  private lastFrameAt?: number;
  private drained?: () => void;
  /** The utterance being spoken now. */
  private utteranceId: string = crypto.randomUUID();
  /** Partial text on screen that no final text has replaced yet. */
  private partial?: TranscriptUtterance;
  /** Audio captured since the last recognized words, in seconds. */
  private withoutWords = 0;
  /** The recognizer is reachable; until then audio is buffered and state stays "starting". */
  private ready = false;
  /** Ended phrases whose final text has not been handed over yet. */
  private finals = 0;
  /** Increments when a phrase ends, so a late preview cannot overwrite it. */
  private phrase = 0;
  private previewing = false;
  /** Phrase length (samples) at the last preview. */
  private previewed = 0;
  private rawChunks: Int16Array[] = [];
  private rawLength = 0;
  private audioRate = 16000;
  private readonly cleanupRunId = crypto.randomUUID();

  constructor(
    private callbacks: Callbacks,
    /** App language: Whisper uses it when its own language guess is uncertain. */
    private language: string,
    private config?: VoiceRuntimeConfig,
    private microphoneId?: string,
    private engine: "local" | CloudDictationProvider = "local",
    /** Cloud transcription model; omitted uses the provider default. */
    private model?: string,
    private processing: DictationProcessingOptions = {},
  ) {
    this.processing = {
      ...processing,
      ...(processing.dictionary
        ? {
            dictionary: processing.dictionary.map((entry) => ({
              ...entry,
              aliases: [...entry.aliases],
            })),
          }
        : {}),
      ...(processing.cleanup ? { cleanup: { ...processing.cleanup } } : {}),
    };
  }

  async start() {
    this.callbacks.state("starting");
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error(
          t("Microphone access requires the desktop app or a secure browser context."),
        );
      // The microphone opens while the recognizer loads (seconds when it is cold):
      // phrases spoken meanwhile wait for it instead of being lost or delayed.
      // Cloud dictation needs no lease; the Host holds the provider sign-in.
      const backend = this.engine !== "local" ? Promise.resolve("") : this.startLocal();
      this.backend = backend;
      backend.catch((cause) => this.fail(cause));
      if (this.engine !== "local" && this.config)
        this.localPreview = new LocalPreview(this.config, this.language);
      const stream = await openMicrophone(
        {
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            ...(this.microphoneId ? { deviceId: { exact: this.microphoneId } } : {}),
          },
          video: false,
        },
        { signal: this.captureAbort.signal },
      );
      this.stream = stream;
      if (this.ended()) return this.stopCapture();
      for (const track of stream.getTracks())
        track.addEventListener?.("ended", () => this.microphoneLost());
      const audio = (this.audio = new AudioContext({ sampleRate: 16000 }));
      void silenceCaptureAudioOutput(audio);
      await audio.resume();
      await audio.audioWorklet.addModule(captureUrl);
      if (this.ended()) return this.stopCapture();
      const rate = audio.sampleRate;
      this.audioRate = rate;
      this.vad = new VoiceVad(
        rate,
        () => {},
        (audio) => this.transcribe(audio, rate),
      );
      this.source = audio.createMediaStreamSource(stream);
      this.capture = new AudioWorkletNode(audio, "bycoda-voice-capture");
      this.capture.port.onmessage = (event: MessageEvent<ArrayBuffer | null>) => {
        if (this.closed) return;
        if (!event.data) return this.drained?.();
        const frame = new Int16Array(event.data);
        if (!frame.length) return;
        if (this.sleptSinceLastFrame()) return void this.stop().catch(noop);
        let squares = 0;
        for (const sample of frame) squares += (sample / 32768) ** 2;
        if (!this.ending) this.callbacks.level?.(Math.min(1, Math.sqrt(squares / frame.length)));
        if (this.processing.silenceFilter === false) {
          this.rawChunks.push(frame);
          this.rawLength += frame.length;
          if (this.rawLength >= rate * 19) this.flushRaw(rate);
        } else this.vad?.push(frame);
        this.preview(rate);
        this.stopWhenSilent(frame.length / rate);
      };
      this.source.connect(this.capture);
      this.capture.connect(audio.destination);
      // "Listening" only once speech can turn into text; until then the button
      // keeps showing preparation while the microphone buffers what is said.
      void backend.then(() => {
        if (this.ended()) return;
        this.ready = true;
        this.callbacks.state("listening");
      }, noop);
    } catch (cause) {
      // Stopping while the microphone opens aborts the request; that is no failure.
      if (!this.ending) this.fail(cause);
    }
  }

  private ended() {
    return this.closed || this.ending;
  }

  private microphoneLost() {
    if (this.ended()) return;
    this.reportProblem(t("The microphone was disconnected. Dictation stopped."));
    void this.stop().catch(noop);
  }

  private reportProblem(message: string) {
    this.problem = message;
    this.callbacks.error(message);
  }

  /** Uses the wall clock: on some systems the monotonic clock stops during sleep. */
  private sleptSinceLastFrame() {
    const last = this.lastFrameAt;
    const now = Date.now();
    this.lastFrameAt = now;
    return last !== undefined && now - last > CAPTURE_GAP_MS && !this.ended();
  }

  private stopWhenSilent(seconds: number) {
    if (!this.ready) this.withoutWords = 0;
    // Transcribing can take a while without any new words, so the count waits for it. Only
    // words restart it: without the silence filter, silence is transcribed too.
    if (!this.ready || this.finals) return;
    this.withoutWords += seconds;
    if (this.withoutWords < SILENT_STOP_SECONDS || this.ended()) return;
    this.reportProblem(t("Dictation stopped after 2 minutes without speech."));
    void this.stop().catch(noop);
  }

  private report(id: string, text: string, final: boolean, raw?: string) {
    const utterance: TranscriptUtterance = {
      id,
      source: "microphone",
      text,
      final,
      ...(raw !== undefined && { raw }),
    };
    if (!final) this.partial = utterance;
    else if (this.partial?.id === id) this.partial = undefined;
    // Partial words of unfiltered audio can be invented from silence.
    if (text && (final || this.processing.silenceFilter !== false)) this.withoutWords = 0;
    this.callbacks.utterance(utterance);
  }

  /** When no final text can come, the words on screen stay as they are. */
  private keepPartial(id = this.partial?.id) {
    if (this.partial && this.partial.id === id)
      this.report(id, this.partial.text, true, this.partial.text);
  }

  private startLocal() {
    return localVoiceBackend.start(this.config, true).then(({ lease }) => {
      if (this.closed) {
        void localVoiceBackend.release(lease).catch(() => {});
        throw new Error("Dictation was cancelled.");
      }
      this.lease = lease;
      // Runs until the final release, so it also covers the stop() drain.
      this.heartbeat = setInterval(() => {
        const current = this.lease;
        if (!current || this.closed) return;
        void localVoiceBackend.keepAlive(current).catch((cause) => this.fail(cause));
      }, 30_000);
      return lease;
    });
  }

  /** Recognizes `audio`, waiting for the recognizer and a free slot (Host limit: two). */
  private recognize(audio: Int16Array, rate: number) {
    const backend = this.backend!;
    const pcm = pcmBase64(resamplePcm(audio, rate));
    const hint = /^[a-z]{2}$/.test(this.language) ? this.language : undefined;
    const slot = this.inflight.length >= 2 ? this.inflight[0] : undefined;
    const pending = Promise.all([backend, slot]).then(async ([lease]) => {
      if (this.closed) return { text: "", language: undefined };
      if (this.engine === "local") return localVoiceBackend.transcribe(lease, pcm, hint);
      if (this.localFallback) {
        const localLease = await this.localFallback;
        return this.closed
          ? { text: "", language: undefined }
          : localVoiceBackend.transcribe(localLease, pcm, hint);
      }
      try {
        return await localVoiceBackend.cloudTranscribe(this.engine, pcm, hint, this.model);
      } catch (cause) {
        // The Host's quota refusal is distinct from a temporary 429. Keep the
        // run on this computer once the cloud route has run out of quota.
        if (
          this.closed ||
          !this.config ||
          this.engine !== "openai" ||
          !errorText(cause).includes("OpenAI speech recognition quota is exhausted.")
        )
          throw cause;
        const localLease = await (this.localFallback ??= this.startLocal().then(
          async (id) => {
            const preview = this.localPreview;
            this.localPreview = undefined;
            preview?.close();
            // Live words share the Host's request limit, so a phrase could be refused as busy.
            await preview?.running;
            return id;
          },
          () => {
            // The next phrase tries again.
            this.localFallback = undefined;
            throw cause;
          },
        ));
        if (this.closed) return { text: "", language: undefined };
        return localVoiceBackend.transcribe(localLease, pcm, hint);
      }
    });
    this.inflight = [...this.inflight, pending.then(noop, noop)].slice(-2);
    return pending;
  }

  /**
   * Live text while a phrase is still spoken. One preview at a time and none while
   * a finished phrase is pending, so previews never delay or reorder final text.
   */
  private preview(rate: number) {
    if (this.ended() || !this.ready || this.finals) return;
    // A provider would bill the whole phrase so far again at every step, so its phrases
    // are sent once, at the pause, and only the local recognizer makes previews.
    if (this.engine !== "local" && !this.localFallback) {
      const id = this.utteranceId;
      this.localPreview?.update(
        rate,
        (needed) => this.phraseAudio(needed),
        (text) => {
          if (!this.ended() && !this.finals) this.report(id, text, false);
        },
      );
      return;
    }
    if (this.previewing) return;
    // Long speech is recognized less often, because each preview covers all of it.
    const step = Math.max(rate * PREVIEW_SECONDS, this.previewed * 0.1);
    const audio = this.phraseAudio(this.previewed + step);
    // The Host recognizes at most 30 s at a time; longer phrases keep their last preview until sent.
    if (!audio || audio.length > rate * 25) return;
    this.previewed = audio.length;
    this.previewing = true;
    const phrase = this.phrase;
    const id = this.utteranceId;
    void this.recognize(audio, rate)
      .then(({ text }) => {
        const value = text.trim();
        if (value && !this.closed && phrase === this.phrase && !this.finals)
          this.report(id, value, false);
      }, noop)
      .finally(() => {
        this.previewing = false;
      });
  }

  /** The phrase in progress, copied only once it is at least `needed` samples long. */
  private phraseAudio(needed: number) {
    if (this.processing.silenceFilter !== false) return this.vad?.current(needed);
    return this.rawLength >= needed ? this.rawAudio() : undefined;
  }

  private rawAudio() {
    const audio = new Int16Array(this.rawLength);
    let offset = 0;
    for (const chunk of this.rawChunks) {
      audio.set(chunk, offset);
      offset += chunk.length;
    }
    return audio;
  }

  private flushRaw(rate: number) {
    const audio = this.rawAudio();
    this.rawChunks = [];
    this.rawLength = 0;
    if (audio.length >= rate * 0.1) this.transcribe(audio, rate);
  }

  private fail(cause: unknown) {
    if (this.closed) return;
    this.cancel();
    this.reportProblem(errorText(cause).trim() || t("Dictation could not start."));
  }

  private transcribe(audio: Int16Array, rate: number) {
    if (!this.backend || this.closed) return;
    // At most two recognitions in flight (the Host's limit), so phrases buffered
    // while the recognizer loaded do not overrun it once it is ready.
    const pending = this.recognize(audio, rate);
    const id = this.utteranceId;
    this.utteranceId = crypto.randomUUID();
    this.phrase++;
    this.previewed = 0;
    this.localPreview?.next();
    this.finals++;
    this.queue = this.queue.then(async () => {
      try {
        const recognized = await pending;
        if (this.closed) return;
        const raw = recognized.text.trim();
        const spoken = raw && acceptedVoiceLanguage(recognized.language);
        const detected = spoken || recognized.language;
        if (raw && detected) reportDictationLanguage(detected);
        let text = processDictationText(raw, {
          ...this.processing,
          language:
            this.processing.language ||
            detected ||
            (this.processing.removeFillers && dictationFillerLanguage(raw)) ||
            this.language,
        });
        if (text && this.processing.cleanup?.enabled && !this.closed) {
          this.report(id, text, false, raw);
          try {
            const cleanup = this.processing.cleanup;
            text = (
              await localVoiceBackend.processDictation({
                text,
                runId: this.cleanupRunId,
                model: cleanup.model,
                instructions: cleanup.instructions,
                correctionCue: cleanup.correctionCue,
                translateToEnglish: cleanup.translateToEnglish,
              })
            ).text;
          } catch {
            // Keep the recognized phrase when cleanup is unavailable; never lose speech.
            if (!this.closed)
              this.reportProblem(t("Dictation cleanup failed. The original transcript was kept."));
          }
        }
        // Delivered even when empty, so a preview of no real speech is removed.
        if (!this.closed) this.report(id, text, true, raw);
      } catch (cause) {
        if (!this.closed) {
          this.keepPartial(id);
          this.reportProblem(
            this.engine === "local"
              ? t("Speech recognition failed. Please try again.")
              : errorText(cause).trim() || t("Speech recognition failed. Please try again."),
          );
        }
      } finally {
        this.finals--;
      }
    });
  }

  /** Stops the microphone, transcribes what was already said, then releases. */
  stop(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.ending = true;
    return (this.stopping ??= this.finish());
  }

  /** Stops for a message that waits for the last words, and says whether it has them all. */
  async finishForSend(): Promise<DictationResult> {
    // Earlier problems were already shown to the owner.
    this.problem = undefined;
    await this.stop();
    return this.result();
  }

  private result(): DictationResult {
    return { complete: this.complete, problem: this.problem };
  }

  private async finish() {
    this.callbacks.state("finishing");
    this.callbacks.level?.(0);
    // The microphone closes at once. Blocks that are already captured still arrive.
    stopMicrophone(this.stream);
    await this.drainCapture();
    if (this.closed) return;
    this.stopCapture();
    if (this.processing.silenceFilter === false) this.flushRaw(this.audioRate);
    else this.vad?.flush();
    await this.queue;
    this.complete = !this.closed;
    this.cancel();
  }

  private drainCapture() {
    const port = this.capture?.port;
    if (!port) return;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, DRAIN_MS);
      this.drained = () => {
        clearTimeout(timer);
        resolve();
      };
      port.postMessage("flush");
    });
  }

  /** Releases everything at once and discards pending phrases. Words on screen stay. */
  cancel() {
    if (this.closed) return;
    this.keepPartial();
    this.closed = true;
    this.drained?.();
    if (this.processing.cleanup?.enabled) {
      void localVoiceBackend.cancelDictationCleanup(this.cleanupRunId).catch(noop);
    }
    this.stopCapture();
    this.rawChunks = [];
    this.rawLength = 0;
    this.stopHeartbeat();
    this.localPreview?.close();
    this.release();
    this.callbacks.state("idle");
  }

  private stopCapture() {
    this.captureAbort.abort();
    this.callbacks.level?.(0);
    stopMicrophone(this.stream);
    this.source?.disconnect();
    this.capture?.disconnect();
    if (this.capture) this.capture.port.onmessage = null;
    if (this.audio && this.audio.state !== "closed") void this.audio.close().catch(noop);
    // Start may still be resuming after a cancel and call this again.
    this.stream = undefined;
    this.audio = undefined;
  }

  private stopHeartbeat() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    this.heartbeat = undefined;
  }

  private release() {
    const lease = this.lease;
    this.lease = undefined;
    if (lease) void localVoiceBackend.release(lease).catch(() => {});
  }
}
