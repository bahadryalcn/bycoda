import { bytesToBase64 } from "../../lib/base64";

/** Per-frame speech evidence: loudness and voicing (pitch periodicity). */
export type FrameFeatures = { rms: number; periodicity: number };

/**
 * Onset tuning, chosen on FLEURS speech (en/tr/de/fr/es) against synthetic
 * breaths, fan/hum backgrounds and typing (temp/local/voice-vad/README.md).
 */
export const VAD_TUNING = {
  /** Below this, a frame is never speech, whatever the room noise. */
  minRms: 0.012,
  /** Speech must be this many times louder than the tracked background. */
  floorRatio: 2.5,
  /** Normalized autocorrelation peak (70–400 Hz pitch) of a voiced frame: 97% of
   * loud speech frames reach it; breath and hiss stay near 0.1–0.15. */
  minPeriodicity: 0.35,
  /** Normal onset: this much voiced speech within the window (seconds). */
  onsetVoiced: 0.13,
  onsetWindow: 0.26,
  /** A short word that already passed sustained onset must survive the end gate.
   * Two 64 ms voiced frames are enough for e.g. a brief yes/no. */
  minUtteranceVoiced: 0.12,
  /** Within a turn, loud unvoiced audio (consonants) counts as speech only this
   * long after the last voiced frame, so steady fan/hum noise cannot keep a
   * finished turn open until the 20 s cap. */
  unvoicedCarry: 0.5,
  /** While the assistant speaks: longer speech and a louder margin. */
  strictVoiced: 0.26,
  strictWindow: 0.39,
  strictFactor: 1.25,
  /** Two adjacent desktop capture frames at 24 kHz, including a clear pitch peak. */
  shortWordVoiced: 0.08,
};

/**
 * When a pause check (`pause` option) is used. Chosen on FLEURS speech with Smart Turn
 * v3.2 (temp/local/voice-agent-core/measure_endpoint.py): trailing silence alone turns
 * "not finished" into "finished" (28% of mid-sentence pauses at 0.2 s, 73% at 0.85 s),
 * so a later point is asked only while the check has not answered.
 */
export const VAD_ENDPOINT = {
  /** Quiet (seconds) at which the check is asked, until one of them answers. */
  checks: [0.2, 0.5, 0.85],
  /** Silence that ends the turn after the check says the speaker is mid-thought. */
  midThoughtSilence: 1.7,
};

/** `true`: the sentence sounds finished; `false`: mid-thought; `undefined`: no answer. */
export type PauseVerdict = boolean | undefined;
/**
 * Asked at a pause. To end the turn it calls `commit(pauseId)`. It resolves to its verdict;
 * `false` must mean a real "not finished", never "busy" or "unavailable". A check that
 * returns nothing is asked once per pause.
 */
export type PauseCheck = (audio: Int16Array, pauseId: number) => void | Promise<PauseVerdict>;

/**
 * Loudness and pitch periodicity of one capture frame. The periodicity is the
 * highest normalized autocorrelation over pitch lags 70–400 Hz, computed on a
 * 2× decimated signal so a 64 ms frame costs well under a millisecond.
 */
type FrameScratch = { signal: Float32Array; squares: Float64Array };

export function frameFeatures(
  samples: Int16Array,
  rate: number,
  scratch?: FrameScratch,
  loudnessThreshold = 0,
): FrameFeatures {
  let energy = 0;
  for (let i = 0; i < samples.length; i++) energy += (samples[i] / 32768) ** 2;
  const rms = samples.length ? Math.sqrt(energy / samples.length) : 0;
  // The gate only uses periodicity for loud frames. Keep the exact RMS for
  // adaptive noise tracking and retain all samples for pre-roll and turn end.
  if (rms <= loudnessThreshold) return { rms, periodicity: 0 };
  const half = rate / 2;
  const n = samples.length >> 1;
  const x = scratch && scratch.signal.length >= n ? scratch.signal : new Float32Array(n);
  if (scratch) scratch.signal = x;
  let mean = 0;
  for (let i = 0; i < n; i++) {
    x[i] = (samples[2 * i] + samples[2 * i + 1]) / 65536;
    mean += x[i];
  }
  mean /= n || 1;
  for (let i = 0; i < n; i++) x[i] -= mean;
  // Prefix sums of squares give each lag's window energy in O(1).
  const squares = scratch && scratch.squares.length > n ? scratch.squares : new Float64Array(n + 1);
  if (scratch) scratch.squares = squares;
  squares[0] = 0;
  for (let i = 0; i < n; i++) squares[i + 1] = squares[i] + x[i] * x[i];
  const minLag = Math.max(1, Math.floor(half / 400));
  const maxLag = Math.min(n - 32, Math.ceil(half / 70));
  let periodicity = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let dot = 0;
    for (let i = 0; i + lag < n; i++) dot += x[i] * x[i + lag];
    const norm = Math.sqrt(squares[n - lag] * (squares[n] - squares[lag]));
    if (norm > 0 && dot / norm > periodicity) periodicity = dot / norm;
  }
  return { rms, periodicity };
}

/**
 * PCM speech segmentation. Owns utterance boundaries, not application actions.
 *
 * Normal onset takes about 0.13 s of voiced speech within 0.26 s. Strict mode
 * needs 0.26 s within 0.39 s and a 25% louder signal. Responsive desktop playback
 * also accepts short, clearly pitched words across adjacent frames. Loudness is
 * relative to the room noise floor. Audio before onset is kept (pre-roll).
 */
export class VoiceVad {
  private readonly scratch: FrameScratch = {
    signal: new Float32Array(0),
    squares: new Float64Array(0),
  };
  private chunks: Int16Array[] = [];
  private preRoll: Int16Array[] = [];
  /** Recent frames: whether each was voiced speech (pitch + loudness). */
  private recent: boolean[] = [];
  private count = 0;
  private voiced = 0;
  private quiet = 0;
  /** Samples since the last voiced (pitched and loud) frame in this turn. */
  private sinceVoiced = 0;
  private talking = false;
  /** Background loudness, tracked while nobody speaks. */
  private floor = 0.003;
  /** While the assistant speaks, barge-in needs longer and louder speech. */
  private strict = false;
  private pitchedSamples = 0;
  private strongPitch = false;
  private shortWord = false;
  /** Changes whenever speech starts or resumes, so a stale pause cannot end the turn. */
  private pauseId = 0;
  private paused = false;
  /** Check points of the current pause already used, and whether it heard mid-thought. */
  private asked = 0;
  private midThought = false;
  /** A check is running. At most one, even across pauses and turns. */
  private checking = false;
  private full = false;
  /** A `continued` chunk of this turn was handed over; the turn is still open. */
  private split = false;
  constructor(
    private rate: number,
    private start: () => void,
    private end: (audio: Int16Array, continued?: boolean) => void,
    private discard?: () => void,
    /** With `pause`, a short silence asks the owner whether the sentence is finished
     * (`commit`); `endSilence` is then only the fallback, longer when it is mid-thought. */
    private options: {
      pause?: PauseCheck;
      endSilence?: number;
      manualTurnEnd?: boolean;
      /** Desktop calls can pause reversibly while recognition checks a short interruption. */
      responsiveBargeIn?: boolean;
      limit?: () => void;
      /** Length at which a still-running turn is handed over as a `continued` chunk (default 20). */
      maxTurnSeconds?: number;
      /** The owner joins `continued` chunks into one turn, so a turn that ends quietly after a
       * split still ends with an empty chunk (no `continued`) instead of being discarded. */
      closeSplitTurns?: boolean;
    } = {},
  ) {}
  /** The latest frame was speech within a turn. */
  get voicing() {
    return this.talking && this.quiet === 0;
  }
  /** Stricter onset while the assistant is speaking (echo residue, breaths). */
  setStrict(strict: boolean) {
    if (strict !== this.strict) this.resetPitch();
    this.strict = strict;
  }
  private resetPitch() {
    this.pitchedSamples = 0;
    this.strongPitch = false;
  }
  setEndSilence(seconds?: number, pause?: PauseCheck) {
    this.options.endSilence = seconds;
    this.options.pause = pause;
  }
  setManualTurnEnd(manual: boolean) {
    if (this.options.manualTurnEnd !== manual) this.full = false;
    this.options.manualTurnEnd = manual;
    this.endPause();
    this.pauseId++;
  }
  private endPause() {
    this.paused = false;
    this.asked = 0;
    this.midThought = false;
  }
  private threshold() {
    const base = Math.max(VAD_TUNING.minRms, VAD_TUNING.floorRatio * this.floor);
    return this.strict ? base * VAD_TUNING.strictFactor : base;
  }
  push(samples: Int16Array) {
    if (this.full) return;
    const threshold = this.threshold();
    const responsive = !this.talking && this.strict && this.options.responsiveBargeIn;
    const { rms, periodicity } = frameFeatures(
      samples,
      this.rate,
      this.scratch,
      responsive ? threshold / 2 : threshold,
    );
    const loud = rms > threshold;
    if (!this.talking) {
      const speech = loud && periodicity >= VAD_TUNING.minPeriodicity;
      // A short vowel can straddle two capture frames. Count softer pitched edges only
      // next to a strong voiced peak. Weak or intermittent audio still needs strict onset.
      if (responsive && periodicity >= VAD_TUNING.minPeriodicity) {
        this.pitchedSamples += samples.length;
        if (rms > threshold * 2 && periodicity >= 0.65) this.strongPitch = true;
      } else this.resetPitch();
      // Background adapts quickly downwards and slowly upwards, never from speech.
      if (!speech) this.floor += (rms - this.floor) * (rms < this.floor ? 0.3 : 0.03);
      this.preRoll.push(samples);
      this.recent.push(speech);
      const frame = samples.length / this.rate;
      const window = Math.max(
        2,
        Math.round((this.strict ? VAD_TUNING.strictWindow : VAD_TUNING.onsetWindow) / frame),
      );
      const needed = Math.max(
        2,
        Math.round((this.strict ? VAD_TUNING.strictVoiced : VAD_TUNING.onsetVoiced) / frame),
      );
      const keep = Math.max(window, Math.round(0.5 / frame));
      if (this.recent.length > window) this.recent.shift();
      if (this.preRoll.length > keep) this.preRoll.shift();
      const voicedFrames = this.recent.filter(Boolean).length;
      this.shortWord =
        this.strongPitch &&
        this.pitchedSamples >= Math.max(samples.length * 2, this.rate * VAD_TUNING.shortWordVoiced);
      if (voicedFrames < needed && !this.shortWord) return;
      this.talking = true;
      this.chunks = this.preRoll;
      this.preRoll = [];
      this.recent = [];
      this.count = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
      this.voiced = Math.max(
        voicedFrames * samples.length,
        this.shortWord ? this.pitchedSamples : 0,
      );
      this.resetPitch();
      this.quiet = 0;
      this.sinceVoiced = 0;
      this.start();
      return;
    }
    // Within a turn, consonants and soft endings count by loudness alone, as long
    // as they are close to pitched speech.
    this.sinceVoiced =
      loud && periodicity >= VAD_TUNING.minPeriodicity ? 0 : this.sinceVoiced + samples.length;
    const voice = loud && this.sinceVoiced <= this.rate * VAD_TUNING.unvoicedCarry;
    this.quiet = voice ? 0 : this.quiet + samples.length;
    // Long thinking pauses do not grow a manual recording without bound.
    if (!this.options.manualTurnEnd || voice || this.quiet <= this.rate * 1.2) {
      this.chunks.push(samples);
      this.count += samples.length;
    }
    if (voice) {
      this.voiced += samples.length;
      if (this.paused) this.pauseId++;
      this.endPause();
    }
    // Without a check (an owner's saved pause length) a verdict changes nothing.
    const end = Math.max(
      this.options.endSilence ?? 0.6,
      this.options.pause && this.midThought ? VAD_ENDPOINT.midThoughtSilence : 0,
    );
    if (this.options.manualTurnEnd) {
      if (this.count >= this.rate * 120) {
        this.full = true;
        this.options.limit?.();
      }
      return; // Only the owner's Finish turn control commits this audio.
    }
    if (this.quiet >= this.rate * end) return this.flush();
    if (this.count >= this.rate * (this.options.maxTurnSeconds ?? 20)) return this.splitTurn();
    this.askPause();
  }
  private askPause() {
    const { pause } = this.options;
    if (!pause || this.checking) return;
    let due = 0;
    for (const point of VAD_ENDPOINT.checks) if (this.quiet >= this.rate * point) due++;
    if (due <= this.asked || !this.hasSpeech()) return;
    this.asked = due;
    this.paused = true;
    const pauseId = this.pauseId;
    const answer = pause(this.audio(), pauseId);
    if (!answer) {
      this.asked = VAD_ENDPOINT.checks.length;
      return;
    }
    this.checking = true;
    void answer.then(
      (verdict) => this.answered(pauseId, verdict),
      () => this.answered(pauseId),
    );
  }
  private answered(pauseId: number, verdict?: PauseVerdict) {
    this.checking = false;
    if (pauseId !== this.pauseId || verdict === undefined) return;
    this.asked = VAD_ENDPOINT.checks.length;
    this.midThought = !verdict;
  }
  private hasSpeech() {
    return this.shortWord || this.voiced >= this.rate * VAD_TUNING.minUtteranceVoiced;
  }
  /** Ends the turn at the pause `pauseId` if the speaker has not continued since. */
  commit(pauseId: number): boolean {
    if (this.options.manualTurnEnd) return false;
    if (!this.talking || !this.paused || pauseId !== this.pauseId) return false;
    this.reset();
    return true;
  }
  private audio() {
    const result = new Int16Array(this.count);
    let offset = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, offset);
      offset += chunk.length;
    }
    return result;
  }
  /**
   * Audio of the utterance in progress once it holds real speech, for live previews.
   * `minSamples` skips the buffer copy until the utterance is at least that long.
   */
  current(minSamples = 0): Int16Array | undefined {
    if (!this.talking || !this.hasSpeech()) return undefined;
    if (this.count < minSamples) return undefined;
    return this.audio();
  }
  /** Ends the current utterance now, e.g. when dictation stops mid-sentence. */
  flush() {
    if (!this.talking) return this.reset();
    const result = this.hasSpeech() ? this.audio() : undefined;
    const closes = !result && this.split && this.options.closeSplitTurns;
    this.reset();
    if (result) this.end(result);
    else if (closes) this.end(new Int16Array(0));
    else this.discard?.();
  }
  /** Hands over the audio so far as a `continued` chunk and keeps the turn open, so a long
   * monologue stays one turn and its owner joins the chunks until the speaker stops. */
  private splitTurn() {
    const audio = this.audio();
    const voiced = this.hasSpeech();
    this.shortWord = false;
    this.chunks = [];
    this.count = 0;
    this.voiced = 0;
    this.endPause();
    this.pauseId++;
    if (voiced) {
      this.split = true;
      this.end(audio, true);
    } else this.discard?.();
  }
  /** Ends the current turn; the background floor and strictness are kept. */
  reset() {
    this.resetPitch();
    this.shortWord = false;
    this.chunks = [];
    this.preRoll = [];
    this.recent = [];
    this.count = 0;
    this.voiced = 0;
    this.quiet = 0;
    this.sinceVoiced = 0;
    this.talking = false;
    this.endPause();
    this.full = false;
    this.split = false;
    this.pauseId++;
  }
}

export function resamplePcm(input: Int16Array, rate: number): Int16Array {
  if (rate === 16000) return input;
  const result = new Int16Array(Math.floor((input.length * 16000) / rate));
  for (let i = 0; i < result.length; i++) {
    const position = (i * rate) / 16000;
    const low = Math.floor(position),
      high = Math.min(low + 1, input.length - 1);
    result[i] = input[low] + (input[high] - input[low]) * (position - low);
  }
  return result;
}

const LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

/** Reuse PCM storage on little-endian devices; retain explicit wire order elsewhere. */
export function pcmBase64(input: Int16Array) {
  const bytes = LITTLE_ENDIAN
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input.length * 2);
  if (!LITTLE_ENDIAN) {
    const view = new DataView(bytes.buffer);
    input.forEach((sample, index) => view.setInt16(index * 2, sample, true));
  }
  return bytesToBase64(bytes);
}

export function decodePcmBase64(encoded: string): Int16Array {
  const raw = atob(encoded);
  if (!raw.length || raw.length % 2) throw new Error("Invalid speech audio.");
  const bytes = Uint8Array.from(raw, (value) => value.charCodeAt(0));
  if (LITTLE_ENDIAN) return new Int16Array(bytes.buffer);
  const view = new DataView(bytes.buffer);
  return Int16Array.from({ length: bytes.length / 2 }, (_, index) =>
    view.getInt16(index * 2, true),
  );
}
