import { VoiceOutput } from "./voiceOutputDevice";
import captureUrl from "./voiceCapture.js?url&no-inline";
import {
  localVoiceBackend,
  type LocalVoiceInfo,
  type LocalVoiceTranscript,
  type VoiceRuntimeConfig,
} from "./localVoiceClient";
import {
  VoiceVad,
  decodePcmBase64,
  pcmBase64,
  resamplePcm,
} from "../../../shared/model/voice-realtime/voiceVad";
import { errorText } from "../../../shared/lib/errors";
import { removeSpeechFillers, speechTranscript } from "./voiceTranscript";
import type { TranscriptUtterance } from "./liveTranscript";
import { MICROPHONE_KEPT_NOTICE, openVoiceMicrophone, swapMicrophone } from "./microphoneSwap";
import { silenceCaptureAudioOutput, stopMicrophone } from "./microphoneAccess";
import { VOICE_MICROPHONE_STEP_MS, voiceConnectionStep } from "./voiceConnectionStep";
import { t } from "../../../shared/i18n";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { renderSystemSpeech, shouldRenderSystemSpeech } from "./systemSpeechRender";
import { isEchoOfSpeech } from "./localVoiceEcho";
import { joinTranscripts, splitForRecognition } from "./localVoiceSegments";

export type SpeechBinding = { sessionId?: string; sequence: number };
type Callbacks = {
  /** Snapshot the target at onset without cancelling the current reply. */
  start: () => SpeechBinding;
  /** Promote a snapshot only after recognition accepted actual words. */
  accept?: (binding: SpeechBinding) => SpeechBinding | undefined;
  /** Consume a recognized backchannel before it interrupts playback or pending work. */
  interceptTranscript?: (result: LocalVoiceTranscript, binding: SpeechBinding) => boolean;
  /** Consume an accepted owner command/rule after activation and silence without a model turn. */
  consumeOwnerTranscript?: (text: string) => boolean;
  transcript: (result: LocalVoiceTranscript, binding: SpeechBinding) => void;
  /** Words of the current turn so far, for display only; undefined once they are settled. */
  partial?: (utterance: TranscriptUtterance | undefined) => void;
  state: (state: "speaking" | "transcribing" | "listening") => void;
  error: (message: string, fatal?: boolean) => void;
  /** See `VoiceOutputReports`. */
  speakerNotice?: (message: string, choice: string) => void;
  /** The rest of a reply could not be played. */
  replyCutOff?: () => void;
  /** `MICROPHONE_KEPT_NOTICE`, or empty once the chosen microphone is open. */
  microphoneNotice?: (message: string, choice: string) => void;
  playback?: (active: boolean) => void;
};

/** A piece of speech on the output. `offset` is how much of it earlier outputs played. */
type SpeechPart = {
  buffer: AudioBuffer;
  epoch: number;
  lead: number;
  offset: number;
  start: number;
  ended: () => void;
};

/** New speech needed before the current turn is recognized again for display. */
const PREVIEW_SECONDS = 0.9;
/** Room echo trails the reply by about this long; speech that began then may still be it. */
const ECHO_TAIL_MS = 500;
const RECOGNITION_FAILED = "Local speech recognition failed. Please speak again.";

/** Local audio capture + local ASR. No remote audio or provider credentials. */
export class LocalVoice {
  isOutputReady(): boolean {
    if (this.closed || !this.info || this.outputMuted) return false;
    if (this.config?.natural)
      return (
        this.audio?.state === "running" && (!this.output || this.output.context.state === "running")
      );
    return (
      !!globalThis.speechSynthesis &&
      !speechSynthesis.paused &&
      speechSynthesis
        .getVoices()
        .some(
          (voice) => voice.localService && voice.lang.toLowerCase().split("-")[0] === this.language,
        )
    );
  }
  private stream?: MediaStream;
  private audio?: AudioContext;
  /** Playback runs at the device rate; the 16 kHz capture context would turn
   * 44–48 kHz speech into telephone quality. */
  private output?: VoiceOutput;
  /** What the speaker plays now, for the call artwork. */
  get outputMeter(): AnalyserNode | undefined {
    return this.output?.meter;
  }
  private outputMuted = false;
  private readonly lifetime = new AbortController();
  private utterances = new Set<SpeechSynthesisUtterance>();
  private synthesisPaused = false;
  private source?: MediaStreamAudioSourceNode;
  /** Device switches run one after another; each awaits the previous capture's release. */
  private microphoneSwap: Promise<void> = Promise.resolve();
  /** The open microphone. `conversation.deviceId` is the owner's latest choice. */
  private openDeviceId?: string;
  /** Counts the owner's choices; each is tried once. */
  private microphoneChoice = 0;
  private triedMicrophone = 0;
  private capture?: AudioWorkletNode;
  private vad?: VoiceVad;
  private info?: LocalVoiceInfo;
  private heartbeat?: ReturnType<typeof setInterval>;
  private closed = false;
  private resourceClosure: Promise<void> = Promise.resolve();
  private muted = false;
  private capturePaused = false;
  private pushToTalkActive = false;
  private requests = 0;
  /** Preview never decides or delays what counts as accepted speech. */
  private previewing?: Promise<void>;
  private previewed = 0;
  private partialId = crypto.randomUUID();
  private hasPartial = false;
  private earlierWords = "";
  private lastPartialText = "";
  private carriedWords: string[] = [];
  private speechEpoch = 0;
  /** Only accepted words (or explicit mic reset) supersede pending ASR. */
  private acceptedSpeechEpoch = 0;
  private speaking = false;
  /** Epochs whose finished speech is still awaiting ASR resolution. */
  private pendingRecognitions = new Set<number>();
  private bindings = new Set<SpeechBinding>();
  private binding?: SpeechBinding;
  /** Chunks of the open turn the VAD handed over at its length cap, recognized in order. A failed
   * one is `undefined`. The turn's last chunk joins them, so a long turn is answered once, whole. */
  private carried: Promise<LocalVoiceTranscript | undefined>[] = [];
  /** What the assistant said in the current reply, to tell its echo from the owner's words. */
  private spoken: string[] = [];
  /** Turns whose first words came while the reply played, or just after. */
  private overlapped = new WeakSet<SpeechBinding>();
  private playbackEndedAt?: number;
  private playbackEpoch = 0;
  private speechId?: string;
  private playback = new Map<AudioBufferSourceNode, SpeechPart>();
  /** Speech that waits until a replaced output can play, in order. */
  private held?: SpeechPart[];
  private playbackStarts = new Map<AudioBufferSourceNode, ReturnType<typeof setTimeout>>();
  private playbackActive = false;
  /** Natural sentences are synthesized one after another (the Host speaks one at a time). */
  private naturalQueue: Promise<void> = Promise.resolve();
  /** Audio clock time where the next natural chunk starts, shared by queued sentences. */
  private nextTime?: number;
  /** App language: Whisper uses it when its own language guess is uncertain. */
  private readonly hint: string;
  constructor(
    private callbacks: Callbacks,
    private language: string,
    private config?: VoiceRuntimeConfig,
    /** Shared with the decorative visualizer; capture never causes React renders. */
    readonly level = { current: 0 },
    private conversation: {
      turnEndSilence?: number;
      allowBargeIn?: boolean;
      manualTurnEnd?: boolean;
      removeFillers?: boolean;
      languageLock?: string;
      deviceId?: string;
    } = {},
  ) {
    this.hint = language;
  }

  async connect() {
    try {
      if (!navigator.mediaDevices?.getUserMedia)
        throw new Error(
          t("Microphone access requires the desktop app or a secure browser context."),
        );
      this.info = await localVoiceBackend.start(this.config);
      if (this.closed) {
        await localVoiceBackend.release(this.info.lease);
        return;
      }
      const open = () => {
        this.triedMicrophone = this.microphoneChoice;
        this.openDeviceId = this.conversation.deviceId;
        return openVoiceMicrophone(this.openDeviceId, this.lifetime.signal, (opening) =>
          voiceConnectionStep(
            "microphone",
            "local",
            opening,
            VOICE_MICROPHONE_STEP_MS,
            t("Voice could not start: microphone did not respond."),
          ),
        );
      };
      this.stream = await open().catch((cause: unknown) => {
        // The owner may have chosen another one because this one does not work.
        if (this.closed || this.microphoneChoice === this.triedMicrophone) throw cause;
        return open();
      });
      if (this.closed) {
        stopMicrophone(this.stream);
        return;
      }
      for (const track of this.stream.getAudioTracks()) track.onended = this.microphoneLost;
      navigator.mediaDevices?.addEventListener?.("devicechange", this.deviceChanged);
      this.audio = new AudioContext({ sampleRate: 16000 });
      void silenceCaptureAudioOutput(this.audio);
      await this.audio.resume();
      await this.audio.audioWorklet.addModule(captureUrl);
      if (this.closed) return;
      this.vad = new VoiceVad(
        this.audio.sampleRate,
        () => {
          this.speechEpoch++;
          this.carried = [];
          this.binding = { ...this.callbacks.start() };
          this.bindings.add(this.binding);
          this.speaking = true;
          if (
            this.playbackActive ||
            (this.playbackEndedAt !== undefined &&
              elapsedSince(this.playbackEndedAt) < ECHO_TAIL_MS)
          )
            this.overlapped.add(this.binding);
          // Yield the speaker now. Only accepted words may cancel the reply.
          this.syncPlaybackPause();
          this.callbacks.state("speaking");
        },
        (audio, continued) => {
          if (!this.binding) return;
          if (continued) this.carry(audio);
          else {
            const binding = this.binding;
            this.binding = undefined;
            this.speaking = false;
            void this.transcribe(audio, binding, this.speechEpoch);
          }
        },
        () => {
          this.speaking = false;
          if (this.binding) this.bindings.delete(this.binding);
          this.binding = undefined;
          this.clearPartial();
          this.syncPlaybackPause();
          this.callbacks.state("listening");
        },
        this.vadOptions(),
      );
      this.source = this.audio.createMediaStreamSource(this.stream);
      this.capture = new AudioWorkletNode(this.audio, "bycoda-voice-capture");
      this.capture.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (
          this.closed ||
          this.muted ||
          this.capturePaused ||
          (this.playbackActive && this.conversation.allowBargeIn === false)
        ) {
          this.level.current = 0;
          return;
        }
        const frame = new Int16Array(event.data);
        let squares = 0;
        for (const sample of frame) squares += (sample / 32768) ** 2;
        const rms = frame.length ? Math.sqrt(squares / frame.length) : 0;
        const next = Math.min(1, rms);
        const smoothing = next > this.level.current ? 0.55 : 0.2;
        this.level.current += (next - this.level.current) * smoothing;
        this.vad?.push(frame);
        this.preview();
      };
      this.source.connect(this.capture);
      this.capture.connect(this.audio.destination);
      // Another one may have been chosen while this one was opening.
      await this.applyMicrophone();
      if (this.closed) return;
      this.heartbeat = setInterval(() => {
        const info = this.info;
        if (!info || this.closed) return;
        void localVoiceBackend.keepAlive(info.lease).catch(() => {
          if (this.closed || this.info !== info) return;
          this.close();
          this.callbacks.error("Local voice disconnected. Start voice again.", true);
        });
      }, 30_000);
      this.callbacks.state("listening");
      return this.info;
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private vadOptions() {
    const smart = Boolean(
      this.info?.turn &&
      this.conversation.turnEndSilence === undefined &&
      !this.conversation.manualTurnEnd,
    );
    return {
      endSilence: smart ? 1.3 : (this.conversation.turnEndSilence ?? 1.2),
      manualTurnEnd: this.conversation.manualTurnEnd,
      closeSplitTurns: true,
      responsiveBargeIn: true,
      pause: smart
        ? (audio: Int16Array, pauseId: number) => {
            return this.binding
              ? this.endpoint(audio, pauseId, this.binding, this.speechEpoch)
              : Promise.resolve(undefined);
          }
        : undefined,
      limit: () =>
        this.callbacks.error(
          "Voice capture reached its limit. Finish this turn before continuing.",
        ),
    };
  }
  configureConversation(options: {
    turnEndSilence?: number;
    allowBargeIn?: boolean;
    manualTurnEnd?: boolean;
    removeFillers?: boolean;
  }) {
    this.conversation = { ...this.conversation, ...options };
    const vadOptions = this.vadOptions();
    this.vad?.setEndSilence(vadOptions.endSilence, vadOptions.pause);
    this.vad?.setManualTurnEnd(this.pushToTalkActive || this.conversation.manualTurnEnd === true);
    if (this.playbackActive && this.conversation.allowBargeIn === false) this.discardActiveSpeech();
    this.syncPlaybackPause();
  }
  finishTurn() {
    if (!this.closed && !this.muted && !this.capturePaused) this.vad?.flush();
  }

  /** Owner key gesture resumes an existing paused capture; it never opens a microphone. */
  beginPushToTalk(): boolean {
    const tracks = this.stream?.getAudioTracks();
    if (
      this.closed ||
      !this.info ||
      !this.vad ||
      !tracks?.length ||
      tracks.some((track) => track.readyState === "ended")
    )
      return false;
    if (this.pushToTalkActive) return true;
    if (!this.muted && !this.capturePaused) return false;
    if (this.muted) this.mute(false);
    this.capturePaused = false;
    this.pushToTalkActive = true;
    this.vad.setManualTurnEnd(true);
    tracks.forEach((track) => {
      track.enabled = true;
    });
    return true;
  }

  /** Stop capture while retaining the just-submitted recognition and its onset target. */
  endPushToTalk(): void {
    if (this.closed || !this.pushToTalkActive) return;
    this.vad?.flush();
    this.pushToTalkActive = false;
    this.capturePaused = true;
    this.level.current = 0;
    this.vad?.setManualTurnEnd(this.conversation.manualTurnEnd === true);
    this.stream?.getAudioTracks().forEach((track) => {
      track.enabled = false;
    });
  }

  /** Shows the words so far. At most one at a time, and none while a turn is being decided or audio plays. */
  private preview() {
    if (
      !this.callbacks.partial ||
      !this.info ||
      this.previewing ||
      this.requests ||
      this.playbackActive
    )
      return;
    const rate = this.audio!.sampleRate;
    // Long turns are recognized less often, because each preview covers the whole turn.
    const audio = this.vad?.current(
      this.previewed + Math.max(rate * PREVIEW_SECONDS, this.previewed * 0.1),
    );
    // The Host recognizes about 30 s at a time; a longer manual turn is shown once it is sent.
    if (!audio || audio.length > rate * 25) return;
    this.previewed = audio.length;
    const { partialId: id, speechEpoch: epoch, binding, earlierWords: earlier } = this;
    this.previewing = localVoiceBackend
      .transcribe(
        this.info.lease,
        pcmBase64(resamplePcm(audio, rate)),
        /^[a-z]{2}$/.test(this.hint) ? this.hint : undefined,
        this.conversation.languageLock,
      )
      .then(
        (result) => {
          const spoken = speechTranscript(result.text);
          if (
            !spoken ||
            this.closed ||
            this.requests ||
            this.playbackActive ||
            id !== this.partialId ||
            epoch !== this.speechEpoch
          )
            return;
          if (binding && this.overlapped.has(binding) && isEchoOfSpeech(spoken, this.spoken))
            return;
          const text = `${earlier} ${spoken}`.trim();
          this.hasPartial = true;
          this.lastPartialText = text;
          this.callbacks.partial?.({ id, source: "microphone", text, final: false });
        },
        // The finished turn is recognized again and reports its own problem.
        () => {},
      )
      .finally(() => {
        this.previewing = undefined;
      });
  }

  /** The turn was accepted, rejected or dropped: a late preview of it must not appear. */
  private clearPartial() {
    this.partialId = crypto.randomUUID();
    this.previewed = 0;
    this.earlierWords = "";
    this.lastPartialText = "";
    this.carriedWords = [];
    if (!this.hasPartial) return;
    this.hasPartial = false;
    this.callbacks.partial?.(undefined);
  }

  private discardActiveSpeech() {
    this.speaking = false;
    if (this.binding) this.bindings.delete(this.binding);
    this.binding = undefined;
    this.vad?.reset();
    this.carried = [];
    this.clearPartial();
    this.syncPlaybackPause();
    if (!this.closed && !this.requests) this.callbacks.state("listening");
  }

  private hasPendingRecognition(): boolean {
    for (const epoch of this.pendingRecognitions) if (epoch > this.acceptedSpeechEpoch) return true;
    return false;
  }

  private shouldYieldPlayback(): boolean {
    return (
      !this.closed &&
      !this.muted &&
      this.conversation.allowBargeIn !== false &&
      (this.speaking || this.hasPendingRecognition())
    );
  }

  private hasRoutedPlayback(): boolean {
    return this.playback.size > 0 || (this.held?.length ?? 0) > 0;
  }

  private syncPlaybackPause() {
    if (this.closed) return;
    const yieldPlayback = this.shouldYieldPlayback();
    if (this.output) this.output.setPaused(yieldPlayback && this.hasRoutedPlayback());
    const synthesis = globalThis.speechSynthesis;
    const pauseSynthesis = yieldPlayback && this.utterances.size > 0;
    if (pauseSynthesis) {
      if (!this.synthesisPaused && typeof synthesis?.pause === "function") {
        this.synthesisPaused = true;
        synthesis.pause();
      }
    } else if (this.synthesisPaused) {
      this.synthesisPaused = false;
      synthesis?.resume?.();
    }
  }

  private async startOutput(output: VoiceOutput): Promise<void> {
    // Already paused to yield to local speech: do not resume the frozen output clock.
    if (output.paused) return;
    await output.start(this.lifetime.signal);
    if (this.closed || this.output !== output) return;
    // Local speech may have started while waiting for output routing or resume.
    if (this.shouldYieldPlayback() && this.hasRoutedPlayback()) {
      if (output.paused && output.context.state === "running") output.setPaused(false);
      output.setPaused(true);
    }
  }

  /** Recognizes the audio in pieces the Host accepts and joins their words. */
  private async recognize(lease: string, audio: Int16Array): Promise<LocalVoiceTranscript> {
    const rate = this.audio!.sampleRate;
    const parts: LocalVoiceTranscript[] = [];
    for (const piece of splitForRecognition(audio, rate)) {
      if (this.closed) throw new Error("Local voice disconnected.");
      parts.push(
        await localVoiceBackend.transcribe(
          lease,
          pcmBase64(resamplePcm(piece, rate)),
          /^[a-z]{2}$/.test(this.hint) ? this.hint : undefined,
          this.conversation.languageLock,
        ),
      );
    }
    return parts.length === 1 ? parts[0] : joinTranscripts(parts);
  }

  /** A chunk of a turn that is still going: recognized now, answered with the rest of the turn. */
  private carry(audio: Int16Array) {
    if (!this.info || this.closed) return;
    const index = this.carried.length;
    const epoch = this.speechEpoch;
    if (this.lastPartialText) this.earlierWords = this.lastPartialText;
    this.previewed = 0;
    this.requests++;
    const chunk = this.recognize(this.info.lease, audio).then(
      (result) => {
        const spoken = speechTranscript(result.text);
        if (spoken && !this.closed && epoch === this.speechEpoch) {
          this.carriedWords[index] = spoken;
          this.earlierWords = this.carriedWords.filter(Boolean).join(" ");
        }
        return result;
      },
      () => undefined,
    );
    this.carried.push(chunk);
    void chunk.finally(() => {
      this.requests--;
    });
  }

  /** The words of the earlier chunks of this turn with the last chunk's; throws if one failed. */
  private async joinCarried(
    earlier: Promise<LocalVoiceTranscript | undefined>[],
    last: LocalVoiceTranscript | undefined,
  ): Promise<LocalVoiceTranscript> {
    const parts = await Promise.all(earlier);
    if (parts.some((part) => !part) || (!last && !parts.length))
      throw new Error(RECOGNITION_FAILED);
    return joinTranscripts([...(parts as LocalVoiceTranscript[]), ...(last ? [last] : [])]);
  }

  private async transcribe(audio: Int16Array, binding: SpeechBinding, epoch: number) {
    const earlier = this.carried;
    this.carried = [];
    if (!this.info || this.closed) {
      this.syncPlaybackPause();
      return;
    }
    if (this.requests >= 2) {
      this.bindings.delete(binding);
      this.syncPlaybackPause();
      this.callbacks.error("Speech recognition is busy. Please speak again.");
      return;
    }
    this.pendingRecognitions.add(epoch);
    this.requests++;
    this.syncPlaybackPause();
    this.callbacks.state("transcribing");
    try {
      // The Host accepts two recognitions at a time, so a third waits for the preview.
      if (this.requests > 1 && this.previewing) await this.previewing;
      if (this.closed || epoch <= this.acceptedSpeechEpoch) return;
      // A long turn can end with nothing but silence after its last chunk.
      const tail = audio.length ? await this.recognize(this.info.lease, audio) : undefined;
      const result = earlier.length ? await this.joinCarried(earlier, tail) : tail!;
      if (!this.closed && epoch > this.acceptedSpeechEpoch)
        this.acceptTranscript(result, binding, epoch);
    } catch {
      if (!this.closed) this.callbacks.error(RECOGNITION_FAILED);
    } finally {
      this.pendingRecognitions.delete(epoch);
      this.bindings.delete(binding);
      this.requests--;
      if (this.speechEpoch === epoch) this.clearPartial();
      this.syncPlaybackPause();
      if (!this.closed && !this.requests) this.callbacks.state("listening");
    }
  }

  /**
   * Asks at a pause whether the sentence is finished; if so, its text ends the turn.
   * Resolves to the verdict, or to nothing when no check ran, so the pause asks again.
   */
  private async endpoint(
    audio: Int16Array,
    pauseId: number,
    binding: SpeechBinding,
    epoch: number,
  ): Promise<boolean | undefined> {
    // A busy recognizer is asked again later in the pause, else the fallback silence ends it.
    if (!this.info || this.closed || this.requests + (this.previewing ? 1 : 0) >= 2) return;
    this.requests++;
    let ended = false;
    try {
      const result = await localVoiceBackend.endpoint(
        this.info.lease,
        pcmBase64(resamplePcm(audio, this.audio!.sampleRate)),
        /^[a-z]{2}$/.test(this.hint) ? this.hint : undefined,
        this.conversation.languageLock,
      );
      if (this.closed || epoch !== this.speechEpoch) return;
      if (!("text" in result)) return false;
      // A transcript without a verdict means no detector judged the pause.
      if (!("complete" in result)) return;
      // The speaker may have continued while the check ran; then the turn goes on.
      if (!this.vad?.commit(pauseId)) return true;
      ended = true;
      if (this.binding === binding) this.binding = undefined;
      this.speaking = false;
      this.pendingRecognitions.add(epoch);
      const earlier = this.carried;
      this.carried = [];
      try {
        this.acceptTranscript(
          earlier.length ? await this.joinCarried(earlier, result) : result,
          binding,
          epoch,
        );
      } catch {
        if (!this.closed) this.callbacks.error(RECOGNITION_FAILED);
      }
      this.bindings.delete(binding);
      return true;
    } catch {
      // The fallback silence still transcribes the turn.
    } finally {
      if (ended) this.pendingRecognitions.delete(epoch);
      this.requests--;
      if (ended) {
        this.clearPartial();
        this.syncPlaybackPause();
      }
      if (ended && !this.closed && !this.requests) this.callbacks.state("listening");
    }
  }

  private acceptTranscript(result: LocalVoiceTranscript, binding: SpeechBinding, epoch: number) {
    const spoken = speechTranscript(result.text);
    // A hesitation alone ("eee") is no turn when the owner opted into filler removal.
    const text = this.conversation.removeFillers
      ? removeSpeechFillers(spoken, { language: result.language || this.language })
      : spoken;
    if (!text || epoch <= this.acceptedSpeechEpoch) return;
    // The reply heard back through the microphone is no turn: it must neither answer nor interrupt.
    if (this.overlapped.has(binding) && isEchoOfSpeech(text, this.spoken)) return;
    if (this.speechEpoch === epoch) this.clearPartial();
    const { sequence } = binding;
    if (this.callbacks.interceptTranscript?.({ ...result, text }, binding)) {
      // Words that began before this command was recognized are still for the assistant.
      for (const pending of this.bindings)
        if (pending !== binding && pending.sequence === sequence)
          pending.sequence = binding.sequence;
      // A consumed spoken turn still supersedes older recognitions. It does not
      // promote the UI sequence or interrupt the answer being acknowledged.
      this.acceptedSpeechEpoch = epoch;
      return;
    }
    const accepted = this.callbacks.accept ? this.callbacks.accept(binding) : binding;
    if (!accepted) return;
    this.acceptedSpeechEpoch = epoch;
    // Other in-flight candidates took the same UI sequence snapshot. Carry our
    // own promotion forward; external cancellation still fails callbacks.accept.
    for (const pending of this.bindings)
      if (pending !== binding && pending.sequence === binding.sequence)
        pending.sequence = accepted.sequence;
    this.silence();
    if (!this.conversation.languageLock && /^[a-z]{2}$/.test(result.language))
      this.language = result.language;
    if (this.callbacks.consumeOwnerTranscript?.(text)) return;
    this.callbacks.transcript({ ...result, text }, accepted);
  }

  /** Speaks `text`, replacing current speech, or after it with `append` (streamed replies). */
  speak(text: string, append = false, delivered?: () => void): boolean {
    if (this.closed) return false;
    if (!append) this.spoken = [];
    this.spoken.push(text.slice(0, 700));
    // A truncated utterance cannot prove delivery of the entire supplied text.
    if (text.length > 700) delivered = undefined;
    if (this.config?.natural) {
      if (!this.info || !this.audio || this.audio.state === "closed") return false;
      if (!append) {
        this.silence();
        this.naturalQueue = this.speakNatural(text.slice(0, 700), this.playbackEpoch, delivered);
        return true;
      }
      const epoch = this.playbackEpoch;
      this.naturalQueue = this.naturalQueue.then(() =>
        this.closed || epoch !== this.playbackEpoch
          ? undefined
          : this.speakNatural(text.slice(0, 700), epoch, delivered),
      );
      return true;
    }
    if (this.closed || !globalThis.speechSynthesis) return false;
    const voices = speechSynthesis.getVoices().filter((voice) => voice.localService);
    const voice = voices.find((voice) => voice.lang.toLowerCase().split("-")[0] === this.language);
    if (!voice) return false; // Never silently send speech to a network voice.
    // Queued utterances play in order; a new reply replaces them.
    if (!append) this.silence();
    if (shouldRenderSystemSpeech()) {
      const epoch = this.playbackEpoch;
      this.naturalQueue = this.naturalQueue.then(() =>
        this.closed || epoch !== this.playbackEpoch
          ? undefined
          : this.speakRendered(text.slice(0, 700), voice, epoch, delivered),
      );
      return true;
    }
    this.speakUtterance(text.slice(0, 700), voice, delivered);
    return true;
  }

  private speakUtterance(text: string, voice: SpeechSynthesisVoice, delivered?: () => void) {
    const utterance = new SpeechSynthesisUtterance(text);
    if (!this.synthesisPaused && speechSynthesis.paused) speechSynthesis.resume?.();
    utterance.volume = this.outputMuted ? 0 : 1;
    this.utterances.add(utterance);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    const epoch = this.playbackEpoch;
    utterance.onstart = () => {
      if (!this.closed && epoch === this.playbackEpoch) this.setPlayback(true);
    };
    utterance.onend = () => {
      this.utterances.delete(utterance);
      if (!this.closed && epoch === this.playbackEpoch) {
        this.setPlayback(false);
        this.syncPlaybackPause();
        delivered?.();
      }
    };
    utterance.onerror = ({ error }) => {
      this.utterances.delete(utterance);
      if (this.closed || epoch !== this.playbackEpoch) return;
      this.setPlayback(false);
      this.syncPlaybackPause();
      if (error !== "canceled" && error !== "interrupted")
        this.callbacks.error("Local voice playback failed.");
    };
    speechSynthesis.speak(utterance);
    this.syncPlaybackPause();
  }

  private async speakNatural(text: string, epoch: number, delivered?: () => void) {
    const lease = this.info!.lease;
    let id: string | undefined;
    const completed: Promise<void>[] = [];
    let successful = false;
    try {
      ({ id } = await localVoiceBackend.speak(
        lease,
        text,
        /^[a-z]{2}$/.test(this.language) ? this.language : undefined,
      ));
      if (this.closed || epoch !== this.playbackEpoch) {
        await localVoiceBackend.speechCancel(lease, id);
        return;
      }
      this.speechId = id;
      const output = this.openOutput();
      await this.startOutput(output);
      while (!this.closed && epoch === this.playbackEpoch) {
        const chunk = await localVoiceBackend.speechNext(lease, id);
        if (this.closed || epoch !== this.playbackEpoch) break;
        if (chunk.error) throw new Error(chunk.error);
        if (chunk.done) {
          successful = true;
          break;
        }
        if (!chunk.audio) continue;
        const rate = chunk.sampleRate ?? 0;
        if (!Number.isInteger(rate) || rate < 16000 || rate > 48000 || chunk.audio.length > 262144)
          throw new Error("Invalid local speech audio.");
        const samples = decodePcmBase64(chunk.audio);
        const buffer = output.context.createBuffer(1, samples.length, rate);
        const channel = buffer.getChannelData(0);
        for (let i = 0; i < channel.length; i++) channel[i] = samples[i] / 32768;
        // Only streamed VoxCPM2 audio needs a longer lead: Supertonic delivers each sentence complete.
        completed.push(
          this.schedule(output, buffer, epoch, this.config?.engine === "voxcpm2" ? 0.35 : 0.05),
        );
      }
      if (successful && completed.length) {
        void Promise.all(completed)
          .then(() => {
            if (!this.closed && epoch === this.playbackEpoch) delivered?.();
          })
          .catch(() => this.callbacks.error("Local voice playback completion failed."));
      }
    } catch (cause) {
      if (!this.closed && epoch === this.playbackEpoch) {
        this.silence();
        this.callbacks.error(errorText(cause).trim() || "Local voice playback failed.");
      }
    } finally {
      if (this.speechId === id) this.speechId = undefined;
      if (id) void localVoiceBackend.speechCancel(lease, id).catch(() => {});
    }
  }

  private openOutput() {
    return (this.output ??= new VoiceOutput(this.outputMuted, {
      problem: (message) => {
        if (!this.closed) this.callbacks.error(message);
      },
      notice: (message, choice) => {
        if (!this.closed) this.callbacks.speakerNotice?.(message, choice);
      },
      replaced: () => {
        this.holdPlayback();
      },
    }));
  }

  /** Moves speech that was not played yet from the old output to its replacement. */
  private holdPlayback() {
    const output = this.output!;
    const now = output.context.currentTime;
    for (const timer of this.playbackStarts.values()) clearTimeout(timer);
    this.playbackStarts.clear();
    const held: SpeechPart[] = [];
    for (const [source, part] of this.playback) {
      source.onended = null;
      source.stop();
      source.disconnect();
      part.offset += Math.max(0, now - part.start);
      if (part.offset < part.buffer.duration) held.push(part);
      else part.ended();
    }
    this.playback.clear();
    this.nextTime = undefined;
    // The first wait also covers an output that is replaced while it lasts.
    if (this.held) return;
    this.held = held;
    void output
      .start(this.lifetime.signal)
      .then(() => {
        if (this.closed || this.output !== output) return;
        // `silence` empties it, so speech that was stopped during the wait never starts again.
        const parts = this.held ?? [];
        this.held = undefined;
        for (const part of parts) this.startPart(output, part);
        if (!this.playback.size) this.setPlayback(false);
        else if (this.shouldYieldPlayback()) {
          if (output.paused && output.context.state === "running") output.setPaused(false);
          output.setPaused(true);
        }
      })
      .catch(() => {
        // The output reports why it cannot play.
        const lost = (this.held?.length ?? 0) + this.playback.size;
        this.held = undefined;
        if (this.closed) return;
        // The last part may have just ended, and its event was removed with the old output.
        if (!lost) return this.setPlayback(false);
        this.silence();
        this.callbacks.replyCutOff?.();
      });
  }

  /** Queues `buffer` after earlier audio; resolves when it finished playing or was stopped. */
  private schedule(output: VoiceOutput, buffer: AudioBuffer, epoch: number, lead: number) {
    let ended = () => {};
    const finished = new Promise<void>((resolve) => {
      ended = resolve;
    });
    const part = { buffer, epoch, lead, offset: 0, start: 0, ended };
    if (this.held) this.held.push(part);
    else this.startPart(output, part);
    return finished;
  }

  private startPart(output: VoiceOutput, part: SpeechPart) {
    const { buffer, epoch, lead } = part;
    const { context, gain } = output;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(gain);
    this.playback.set(source, part);
    source.onended = () => {
      part.ended();
      const timer = this.playbackStarts.get(source);
      if (timer !== undefined) clearTimeout(timer);
      this.playbackStarts.delete(source);
      source.disconnect();
      this.playback.delete(source);
      if (epoch === this.playbackEpoch && !this.playback.size) {
        this.setPlayback(false);
        this.syncPlaybackPause();
      }
    };
    // Continue right after queued audio; after a gap, buffer again against underruns.
    const start =
      this.nextTime !== undefined && this.nextTime > context.currentTime
        ? this.nextTime
        : context.currentTime + lead;
    part.start = start;
    this.syncPlaybackPause();
    source.start(start, part.offset);
    this.watchPlaybackStart(source, context, start, epoch);
    this.nextTime = start + buffer.duration - part.offset;
  }

  /**
   * The system voice rendered to audio, so it plays on the routed output. If rendering fails the
   * reply still plays through `speechSynthesis` on the default output.
   */
  private async speakRendered(
    text: string,
    voice: SpeechSynthesisVoice,
    epoch: number,
    delivered?: () => void,
  ) {
    let wav: ArrayBuffer;
    try {
      wav = await renderSystemSpeech(
        text,
        voice.lang.toLowerCase().split("-")[0],
        this.lifetime.signal,
      );
    } catch {
      if (!this.closed && epoch === this.playbackEpoch) this.speakUtterance(text, voice, delivered);
      return;
    }
    if (this.closed || epoch !== this.playbackEpoch) return;
    try {
      const output = this.openOutput();
      const buffer = await output.context.decodeAudioData(wav);
      await this.startOutput(output);
      if (this.closed || epoch !== this.playbackEpoch) return;
      void this.schedule(output, buffer, epoch, 0.05).then(() => {
        if (!this.closed && epoch === this.playbackEpoch) delivered?.();
      });
    } catch (cause) {
      if (!this.closed && epoch === this.playbackEpoch) {
        this.silence();
        this.callbacks.error(errorText(cause).trim() || "Local voice playback failed.");
      }
    }
  }

  private setPlayback(active: boolean) {
    if (this.playbackActive === active) return;
    this.playbackActive = active;
    if (!active) this.playbackEndedAt = monotonicNow();
    else {
      if (this.binding && this.bindings.has(this.binding)) this.overlapped.add(this.binding);
      if (this.conversation.allowBargeIn === false) this.discardActiveSpeech();
    }
    // While the reply plays, echo residue and breaths must not interrupt it.
    this.vad?.setStrict(active);
    this.syncPlaybackPause();
    this.callbacks.playback?.(active);
  }

  private watchPlaybackStart(
    source: AudioBufferSourceNode,
    context: AudioContext,
    startTime: number,
    epoch: number,
  ) {
    // Web Audio has no onstart event. Use its clock, rather than reporting queued
    // synthesis as audible speech. A suspended context must not start the visual.
    let suspendedAt: number | undefined;
    const check = () => {
      if (this.closed || epoch !== this.playbackEpoch || !this.playback.has(source)) return;
      if (context.state === "closed") {
        this.silence();
        this.callbacks.error("Voice playback is suspended. Start voice again.");
        return;
      }
      if (this.output?.paused) {
        suspendedAt = undefined;
        this.playbackStarts.set(source, setTimeout(check, 100));
        return;
      }
      const remaining = startTime - context.currentTime;
      if (context.state !== "running") {
        suspendedAt ??= monotonicNow();
        if (elapsedSince(suspendedAt) >= 5_000) {
          this.silence();
          this.callbacks.error("Voice playback is suspended. Start voice again.");
          return;
        }
      } else suspendedAt = undefined;
      if (context.state === "running" && remaining <= 0) {
        this.playbackStarts.delete(source);
        this.setPlayback(true);
      } else {
        this.playbackStarts.set(
          source,
          setTimeout(check, context.state === "running" ? Math.max(16, remaining * 1000) : 100),
        );
      }
    };
    check();
  }

  mute(value: boolean) {
    this.capturePaused = false;
    this.pushToTalkActive = false;
    this.vad?.setManualTurnEnd(this.conversation.manualTurnEnd === true);
    this.muted = value;
    this.speaking = false;
    this.level.current = 0;
    this.vad?.reset();
    this.carried = [];
    this.clearPartial();
    this.speechEpoch++;
    this.acceptedSpeechEpoch = this.speechEpoch;
    this.binding = undefined;
    this.bindings.clear();
    this.pendingRecognitions.clear();
    this.syncPlaybackPause();
    this.stream?.getAudioTracks().forEach((track) => {
      track.enabled = !value;
    });
  }
  private swappingMicrophone = false;
  private microphoneLost = () => {
    if (this.closed) return;
    this.close();
    this.callbacks.error("Microphone lost.", true);
  };
  private deviceChanged = () => {
    const tracks = this.stream?.getAudioTracks();
    if (
      !this.closed &&
      !this.swappingMicrophone &&
      tracks &&
      (!tracks.length || tracks.every((track) => track.readyState === "ended"))
    )
      this.microphoneLost();
  };

  /** Moves capture to another microphone without ending the conversation. */
  switchMicrophone(deviceId: string | undefined): Promise<void> {
    this.conversation.deviceId = deviceId;
    this.microphoneChoice++;
    return this.applyMicrophone();
  }

  private applyMicrophone(): Promise<void> {
    this.microphoneSwap = this.microphoneSwap.then(async () => {
      // Before the capture exists, `connect` applies the latest choice itself.
      if (this.closed || !this.audio || !this.stream || !this.source || !this.capture) return;
      const choice = this.microphoneChoice;
      const previous = this.openDeviceId;
      const wanted = this.conversation.deviceId;
      const notice = (message: string) => {
        // A newer choice is tried next and gives its own notice.
        if (choice === this.microphoneChoice)
          this.callbacks.microphoneNotice?.(message, wanted ?? "");
      };
      // Every queued switch uses the latest choice, so the others have nothing left to do.
      if (choice !== this.triedMicrophone || previous === wanted) notice("");
      if (choice === this.triedMicrophone) return;
      this.triedMicrophone = choice;
      if (previous === wanted) return;
      this.speaking = false;
      if (this.binding) this.bindings.delete(this.binding);
      this.binding = undefined;
      this.vad?.reset();
      this.carried = [];
      this.clearPartial();
      this.syncPlaybackPause();
      this.level.current = 0;
      this.swappingMicrophone = true;
      try {
        const next = await swapMicrophone({
          context: this.audio,
          capture: this.capture,
          stream: this.stream,
          source: this.source,
          deviceId: wanted,
          previousDeviceId: previous,
          muted: () => this.muted,
          onEnded: this.microphoneLost,
          signal: this.lifetime.signal,
        });
        if (this.closed) {
          next.source.disconnect();
          stopMicrophone(next.stream);
          return;
        }
        this.stream = next.stream;
        this.source = next.source;
        this.openDeviceId = next.deviceId;
        if (next.deviceId !== wanted) notice(MICROPHONE_KEPT_NOTICE);
      } catch {
        if (this.closed) return;
        this.close();
        this.callbacks.error("Microphone lost.", true);
      } finally {
        this.swappingMicrophone = false;
      }
    });
    return this.microphoneSwap;
  }
  setOutputMuted(value: boolean) {
    this.outputMuted = value;
    this.output?.setMuted(value);
    for (const utterance of this.utterances) utterance.volume = value ? 0 : 1;
  }
  silence() {
    this.playbackEpoch++;
    this.naturalQueue = Promise.resolve();
    this.nextTime = undefined;
    for (const timer of this.playbackStarts.values()) clearTimeout(timer);
    this.playbackStarts.clear();
    if (this.held) this.held = [];
    for (const source of this.playback.keys()) {
      source.stop();
      source.disconnect();
    }
    this.playback.clear();
    if (this.speechId && this.info)
      void localVoiceBackend.speechCancel(this.info.lease, this.speechId).catch(() => {});
    this.speechId = undefined;
    this.utterances.clear();
    const wasSynthesisPaused = this.synthesisPaused;
    this.synthesisPaused = false;
    globalThis.speechSynthesis?.cancel();
    if (wasSynthesisPaused && !this.closed) globalThis.speechSynthesis?.resume?.();
    if (!this.closed) this.output?.setPaused(false);
    this.setPlayback(false);
  }
  async retire(): Promise<void> {
    this.close();
    await this.resourceClosure;
    const speech = globalThis.speechSynthesis;
    if (speech)
      await new Promise<void>((resolve, reject) => {
        let interval: ReturnType<typeof setInterval> | undefined;
        let deadline: ReturnType<typeof setTimeout> | undefined;
        const finish = (error?: Error) => {
          if (interval) clearInterval(interval);
          if (deadline) clearTimeout(deadline);
          if (error) reject(error);
          else resolve();
        };
        const check = () => {
          if (typeof speech.speaking !== "boolean" || typeof speech.pending !== "boolean")
            finish(new Error("Speech output closure is unavailable."));
          else if (!speech.speaking && !speech.pending) finish();
        };
        interval = setInterval(check, 20);
        deadline = setTimeout(
          () => finish(new Error("Speech output closure is unconfirmed.")),
          10000,
        );
        check();
      });
    if (
      (this.audio && this.audio.state !== "closed") ||
      (this.output && !this.output.closed) ||
      this.stream?.getTracks().some((track) => track.readyState !== "ended")
    )
      throw new Error("Local voice generation closure is unconfirmed.");
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.lifetime.abort();
    this.speaking = false;
    this.binding = undefined;
    this.bindings.clear();
    this.pendingRecognitions.clear();
    this.level.current = 0;
    this.silence();
    this.vad?.reset();
    this.carried = [];
    this.clearPartial();
    if (this.heartbeat) clearInterval(this.heartbeat);
    navigator.mediaDevices?.removeEventListener?.("devicechange", this.deviceChanged);
    for (const track of this.stream?.getAudioTracks() ?? []) track.onended = null;
    stopMicrophone(this.stream);
    this.source?.disconnect();
    this.capture?.disconnect();
    if (this.capture) this.capture.port.onmessage = null;
    this.resourceClosure = Promise.all([
      this.audio && this.audio.state !== "closed" ? this.audio.close() : undefined,
      this.output?.close(),
      ...(this.info ? [localVoiceBackend.release(this.info.lease)] : []),
    ]).then(() => {});
    void this.resourceClosure.catch(() => {});
  }
}
