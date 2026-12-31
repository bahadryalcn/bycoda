import { pcmBase64, resamplePcm } from "../../../shared/model/voice-realtime/voiceVad";
import { localVoiceBackend, type VoiceRuntimeConfig } from "./localVoiceClient";

/** New speech (seconds) before the words so far are recognized again. */
export const PREVIEW_SECONDS = 0.9;
const KEEP_ALIVE_MS = 30_000;
/** Wake listening gives up the recognizer only after dictation opens the microphone. */
const START_RETRY_MS = 1_000;
const START_RETRIES = 4;

/**
 * Live words from the recognizer that is already installed on this computer, while a cloud
 * provider makes the final text. The audio for it stays here and costs nothing. The Host
 * never installs or downloads anything for this; when nothing is installed or the
 * recognizer is used with other settings, there are simply no live words.
 */
export class LocalPreview {
  private lease?: string;
  private detectsTurns = false;
  private heartbeat?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private closed = false;
  /** The recognition in progress; it settles without an error. */
  running?: Promise<void>;
  /** A pause check is out. It may wait behind a caption, which cannot be interrupted. */
  private detecting = false;
  /** Length of the current speech (samples) when it was last recognized. */
  private previewed = 0;
  /** Changes with each utterance, so late words cannot appear in the next one. */
  private turn = 0;

  constructor(
    private config: VoiceRuntimeConfig,
    private language: string | undefined,
    private onDetectorReady?: () => void,
    private languageLock?: string,
  ) {
    this.start(START_RETRIES);
  }

  private start(retries: number) {
    localVoiceBackend.start(this.config, true).then(
      ({ lease, detectOnly }) => {
        if (this.closed) return this.release(lease);
        this.lease = lease;
        this.detectsTurns = detectOnly === true;
        if (this.detectsTurns) this.onDetectorReady?.();
        this.heartbeat = setInterval(() => {
          localVoiceBackend.keepAlive(lease).catch(() => this.close());
        }, KEEP_ALIVE_MS);
      },
      () => {
        if (this.closed) return;
        if (!retries) return this.close();
        this.retry = setTimeout(() => this.start(retries - 1), START_RETRY_MS);
      },
    );
  }

  /**
   * Recognizes the current speech again once enough of it is new. `speech` copies the audio,
   * so it is called only when a recognition can start, with the length that is needed.
   */
  update(
    rate: number,
    speech: (minSamples: number) => Int16Array | undefined,
    show: (text: string) => void,
  ) {
    const { lease, turn } = this;
    // A waiting pause check decides when the turn ends, so captions wait for it.
    if (!lease || this.running || this.detecting) return;
    // Long speech is recognized less often, because each preview covers all of it.
    const step = Math.max(rate * PREVIEW_SECONDS, this.previewed * 0.1);
    const audio = speech(this.previewed + step);
    // The Host recognizes at most 30 s at a time; longer turns keep their last preview until sent.
    if (!audio || audio.length > rate * 25) return;
    this.previewed = audio.length;
    const hint = this.language && /^[a-z]{2}$/.test(this.language) ? this.language : undefined;
    const pcm = pcmBase64(resamplePcm(audio, rate));
    const request = this.languageLock
      ? localVoiceBackend.transcribe(lease, pcm, hint, this.languageLock)
      : localVoiceBackend.transcribe(lease, pcm, hint);
    this.running = request
      .then(
        (result) => {
          const text = result.text.trim();
          if (text && !this.closed && turn === this.turn) show(text);
        },
        // The next step tries again; the final text comes from the provider.
        () => {},
      )
      .finally(() => {
        this.running = undefined;
      });
  }

  get canDetect() {
    return this.detectsTurns && !this.closed;
  }

  /**
   * Asks on the preview lease whether the speech so far sounds finished. `undefined` means no
   * answer (unavailable, busy, failed or about older speech), never "not finished". A running
   * caption does not stop the check: the recognizer takes it next.
   */
  async detect(rate: number, audio: Int16Array): Promise<boolean | undefined> {
    const { lease, turn } = this;
    if (!lease || !this.canDetect || this.detecting) return;
    this.detecting = true;
    // The local detector uses at most the last eight seconds.
    const tail = audio.subarray(-8 * rate);
    try {
      const result = await localVoiceBackend.detectTurn(lease, pcmBase64(resamplePcm(tail, rate)));
      if (!this.closed && this.turn === turn && typeof result.complete === "boolean")
        return result.complete;
    } catch {
      // The pause keeps its normal silence time.
    } finally {
      this.detecting = false;
    }
  }

  /** The current speech ended or was dropped. */
  next() {
    this.turn++;
    this.previewed = 0;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.retry);
    clearInterval(this.heartbeat);
    if (this.lease) this.release(this.lease);
    this.lease = undefined;
  }

  private release(lease: string) {
    localVoiceBackend.release(lease).catch(() => {});
  }
}
