import { expect, it, vi } from "vitest";
import { VoiceVad, decodePcmBase64, frameFeatures, pcmBase64, resamplePcm } from "./voiceVad";
it("skips pitch analysis below the gate without changing noise floor evidence", () => {
  const quiet = voicedFrame().map((value) => value / 100);
  const measured = frameFeatures(quiet, 16000);
  expect(measured.periodicity).toBeGreaterThan(0.9);
  expect(frameFeatures(quiet, 16000, undefined, 0.012)).toEqual({
    rms: measured.rms,
    periodicity: 0,
  });
});
it("retains a manual turn across long pauses and never commits until the owner finishes", () => {
  const end = vi.fn(),
    pause = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, vi.fn(), { manualTurnEnd: true, pause });
  for (let n = 0; n < 6; n++) vad.push(voicedFrame());
  for (let n = 0; n < 1000; n++) vad.push(new Int16Array(1024));
  for (let n = 0; n < 6; n++) vad.push(voicedFrame());
  expect(end).not.toHaveBeenCalled();
  expect(pause).not.toHaveBeenCalled();
  expect(vad.commit(1)).toBe(false);
  vad.flush();
  expect(end).toHaveBeenCalledOnce();
  expect(end.mock.calls[0][0].length).toBeLessThan(16000 * 3);
});
it("bounds a long manual capture without automatically answering it", () => {
  const end = vi.fn(),
    limit = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, vi.fn(), { manualTurnEnd: true, limit });
  for (let n = 0; n < 2000; n++) vad.push(voicedFrame());
  expect(end).not.toHaveBeenCalled();
  expect(limit).toHaveBeenCalledOnce();
  vad.flush();
  expect(end).toHaveBeenCalledOnce();
  expect(end.mock.calls[0][0].length).toBeLessThanOrEqual(16000 * 120 + 1024);
});
/** A voiced (150 Hz) speech-like frame: the VAD requires pitch, not just level. */
const voicedFrame = () =>
  Int16Array.from({ length: 1024 }, (_, i) =>
    Math.round(4000 * Math.sin((2 * Math.PI * 150 * i) / 16000)),
  );
it("binds on local speech onset and emits one utterance after silence", () => {
  const start = vi.fn(),
    end = vi.fn();
  const vad = new VoiceVad(16000, start, end);
  const silence = new Int16Array(1024),
    speech = voicedFrame();
  vad.push(silence);
  for (let i = 0; i < 5; i++) vad.push(speech);
  expect(start).toHaveBeenCalledTimes(1);
  expect(end).not.toHaveBeenCalled();
  for (let i = 0; i < 10; i++) vad.push(silence);
  expect(end).toHaveBeenCalledTimes(1);
  expect(end.mock.calls[0][0].length).toBeLessThanOrEqual(16000 * 2);
});
it("discards brief noise and paused partial utterances", () => {
  const end = vi.fn(),
    vad = new VoiceVad(16000, vi.fn(), end);
  vad.push(voicedFrame());
  for (let i = 0; i < 10; i++) vad.push(new Int16Array(1024));
  expect(end).not.toHaveBeenCalled();
  for (let i = 0; i < 5; i++) vad.push(voicedFrame());
  vad.reset();
  for (let i = 0; i < 10; i++) vad.push(new Int16Array(1024));
  expect(end).not.toHaveBeenCalled();
});
it("encodes explicit little-endian PCM and resamples hardware rates", () => {
  expect([...Buffer.from(pcmBase64(new Int16Array([1, -1, 32767, -32768])), "base64")]).toEqual([
    1, 0, 255, 255, 255, 127, 0, 128,
  ]);
  expect(resamplePcm(new Int16Array(48000), 48000)).toHaveLength(16000);
});

it("roundtrips a PCM subarray without exposing adjacent samples", () => {
  const input = new Int16Array([1234, -32768, 32767, -1, 9876]);
  expect([...decodePcmBase64(pcmBase64(input.subarray(1, 4)))]).toEqual([-32768, 32767, -1]);
  expect(() => decodePcmBase64(btoa("x"))).toThrow("Invalid speech audio");
});

it("reuses scratch buffers without carrying prior frame energy into shorter frames", () => {
  const scratch = { signal: new Float32Array(0), squares: new Float64Array(0) };
  for (const frame of [voicedFrame(), new Int16Array(32), voicedFrame().subarray(0, 256)])
    expect(frameFeatures(frame, 16000, scratch)).toEqual(frameFeatures(frame, 16000));
});

it("asks at a short pause and ends the turn only when the owner commits that pause", () => {
  const end = vi.fn(),
    pause = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, undefined, { pause, endSilence: 1.3 });
  const silence = new Int16Array(1024),
    speech = voicedFrame();
  for (let i = 0; i < 5; i++) vad.push(speech);
  for (let i = 0; i < 4; i++) vad.push(silence); // 0.256 s: one check, no fixed-pause end
  expect(pause).toHaveBeenCalledOnce();
  expect(end).not.toHaveBeenCalled();
  const [audio, firstPause] = pause.mock.calls[0];
  expect(audio.length).toBe(9 * 1024);
  // The speaker continued: that pause can no longer end the turn.
  vad.push(speech);
  expect(vad.commit(firstPause)).toBe(false);
  for (let i = 0; i < 4; i++) vad.push(silence);
  expect(pause).toHaveBeenCalledTimes(2);
  expect(vad.commit(pause.mock.calls[1][1])).toBe(true);
  for (let i = 0; i < 30; i++) vad.push(silence);
  expect(end).not.toHaveBeenCalled(); // Committed turns are not transcribed again.
});

it("falls back to the longer silence when no pause is committed", () => {
  const end = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, undefined, { pause: vi.fn(), endSilence: 1.3 });
  for (let i = 0; i < 5; i++) vad.push(voicedFrame());
  for (let i = 0; i < 15; i++) vad.push(new Int16Array(1024)); // 0.96 s
  expect(end).not.toHaveBeenCalled();
  for (let i = 0; i < 6; i++) vad.push(new Int16Array(1024)); // 1.34 s
  expect(end).toHaveBeenCalledOnce();
});

/** A turn of speech with a pause check; `quiet(n)` pushes 64 ms silent frames and lets it answer. */
function checkedTurn(
  answer: () => Promise<boolean | undefined>,
  options: { endSilence?: number } = { endSilence: 1.3 },
) {
  const end = vi.fn(),
    pause = vi.fn((_audio: Int16Array, _pauseId: number) => answer());
  const vad = new VoiceVad(16000, vi.fn(), end, undefined, { pause, ...options });
  const speak = () => {
    for (let i = 0; i < 5; i++) vad.push(voicedFrame());
  };
  const quiet = async (frames: number) => {
    for (let i = 0; i < frames; i++) {
      vad.push(new Int16Array(1024));
      await Promise.resolve();
    }
  };
  speak();
  return { vad, end, pause, speak, quiet };
}

it("asks again at later points while the check has no answer, so a late yes ends the turn", async () => {
  const { vad, end, pause, quiet } = checkedTurn(async () => undefined);
  await quiet(4); // 0.26 s
  expect(pause).toHaveBeenCalledTimes(1);
  await quiet(3); // 0.45 s
  expect(pause).toHaveBeenCalledTimes(1);
  pause.mockImplementationOnce(async (_audio, pauseId) => vad.commit(pauseId));
  await quiet(1); // 0.51 s: the recognizer is free now and says the sentence is finished
  expect(pause).toHaveBeenCalledTimes(2);
  await quiet(30);
  expect(end).not.toHaveBeenCalled(); // committed by the owner of the check
  expect(pause).toHaveBeenCalledTimes(2);
});

it("stops asking after the last point and keeps the fixed pause when no check ever answers", async () => {
  const { end, pause, quiet } = checkedTurn(async () => {
    throw new Error("detector unavailable");
  });
  await quiet(20); // 1.28 s
  expect(pause).toHaveBeenCalledTimes(3);
  expect(end).not.toHaveBeenCalled();
  await quiet(1); // 1.34 s
  expect(end).toHaveBeenCalledOnce();
});

it("waits about 1.7 s for a speaker who is mid-thought and does not ask again", async () => {
  const { end, pause, quiet } = checkedTurn(async () => false);
  await quiet(26); // 1.66 s: longer than the usual 1.3 s
  expect(end).not.toHaveBeenCalled();
  expect(pause).toHaveBeenCalledOnce(); // more silence would only talk the detector into "finished"
  await quiet(1);
  expect(end).toHaveBeenCalledOnce();
});

it("forgets the mid-thought wait once the speaker goes on", async () => {
  let verdict: boolean | undefined = false;
  const { end, speak, quiet } = checkedTurn(async () => verdict);
  await quiet(10);
  verdict = undefined;
  speak();
  await quiet(21); // 1.34 s
  expect(end).toHaveBeenCalledOnce();
});

it("keeps one check in flight and ignores the answer for a pause that is over", async () => {
  let answer!: (verdict: boolean) => void;
  const { end, pause, speak, quiet } = checkedTurn(
    () => new Promise<boolean>((resolve) => (answer = resolve)),
  );
  await quiet(10);
  expect(pause).toHaveBeenCalledTimes(1); // 0.5 s passed with the first check still running
  speak();
  await quiet(10);
  expect(pause).toHaveBeenCalledTimes(1);
  answer(false); // about the first pause
  await Promise.resolve();
  await quiet(1);
  expect(pause).toHaveBeenCalledTimes(2); // the current pause is asked now
  await quiet(10); // 1.34 s of this pause
  expect(end).toHaveBeenCalledOnce();
});

it("never extends an owner's saved pause length or a manual turn with a mid-thought answer", async () => {
  const { vad, end, quiet } = checkedTurn(async () => false);
  await quiet(5);
  vad.setEndSilence(0.6, undefined); // the owner saved a pause length
  await quiet(5);
  expect(end).toHaveBeenCalledOnce();
  const manual = checkedTurn(async () => false);
  await manual.quiet(5);
  manual.vad.setManualTurnEnd(true);
  await manual.quiet(60);
  expect(manual.end).not.toHaveBeenCalled();
});

/** Breath-like frame: loud band-limited noise without pitch. */
function breathFrame(seed: number, level = 6000) {
  let state = seed;
  let low = 0;
  return Int16Array.from({ length: 1024 }, () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    low = 0.6 * low + 0.4 * (state / 1073741824 - 1);
    return Math.round(level * low);
  });
}

it("rejects breath and other loud unvoiced noise, however long", () => {
  const start = vi.fn();
  const vad = new VoiceVad(16000, start, vi.fn());
  for (let i = 0; i < 40; i++) vad.push(breathFrame(i + 1)); // 2.5 s of breathing
  expect(start).not.toHaveBeenCalled();
});

it("starts on sustained voiced speech and keeps the audio from before the onset", () => {
  const start = vi.fn(),
    end = vi.fn();
  const vad = new VoiceVad(16000, start, end);
  for (let i = 0; i < 6; i++) vad.push(new Int16Array(1024));
  vad.push(voicedFrame());
  expect(start).not.toHaveBeenCalled(); // one voiced frame is not yet a turn
  vad.push(voicedFrame());
  expect(start).toHaveBeenCalledOnce(); // ~0.13 s of voiced speech
  vad.push(voicedFrame());
  vad.push(voicedFrame());
  for (let i = 0; i < 10; i++) vad.push(new Int16Array(1024));
  // The utterance includes ~0.5 s of pre-roll before the onset, so no word is cut.
  expect(end.mock.calls[0][0].length).toBeGreaterThanOrEqual(8 * 1024);
});

it("adapts to background noise: speech must clear the room's level", () => {
  const start = vi.fn();
  const vad = new VoiceVad(16000, start, vi.fn());
  const voiced = (amplitude: number) =>
    Int16Array.from({ length: 1024 }, (_, i) =>
      Math.round(amplitude * Math.sin((2 * Math.PI * 150 * i) / 16000)),
    );
  // Soft speech (RMS ~0.017) starts a turn in a quiet room...
  vad.push(voiced(800));
  vad.push(voiced(800));
  expect(start).toHaveBeenCalledOnce();
  // ...but not over a steady fan (RMS ~0.02): the floor has risen with the noise.
  const noisy = new VoiceVad(16000, start, vi.fn());
  for (let i = 0; i < 60; i++) noisy.push(breathFrame(i + 7, 3500));
  const mixed = () => {
    const fan = breathFrame(99, 3500);
    return voiced(800).map((v, i) => v + fan[i]);
  };
  for (let i = 0; i < 4; i++) noisy.push(mixed());
  expect(start).toHaveBeenCalledOnce();
  // Clearly louder speech over the same fan does.
  for (let i = 0; i < 2; i++) noisy.push(voiced(8000));
  expect(start).toHaveBeenCalledTimes(2);
});

it.each([16000, 24000])("yields to a short clear interruption at %i Hz", (rate) => {
  const start = vi.fn(),
    end = vi.fn();
  const vad = new VoiceVad(rate, start, end, undefined, { responsiveBargeIn: true });
  vad.setStrict(true);
  const pitch = (volume: number) =>
    Int16Array.from({ length: 1024 }, (_, i) =>
      Math.round(volume * Math.sin((2 * Math.PI * 150 * i) / rate)),
    );
  const quiet = new Int16Array(1024);
  // A pitched syllable straddles capture frames, leaving a softer edge.
  vad.push(pitch(440));
  expect(start).not.toHaveBeenCalled();
  vad.push(pitch(3200));
  expect(start).toHaveBeenCalledOnce();
  for (let i = 0; i < 16; i++) vad.push(quiet);
  expect(end).toHaveBeenCalledOnce();
});

it("ignores single peaks, quiet echo, clicks and breath during responsive playback", () => {
  const start = vi.fn();
  const vad = new VoiceVad(16000, start, vi.fn(), undefined, { responsiveBargeIn: true });
  vad.setStrict(true);
  const quiet = new Int16Array(1024);
  vad.push(voicedFrame());
  vad.push(quiet);
  for (let i = 0; i < 3; i++) vad.push(voicedFrame().map((value) => value / 6));
  for (let i = 0; i < 40; i++) {
    const click = quiet.slice();
    click[34] = 31000;
    vad.push(click);
    vad.push(breathFrame(i + 7));
  }
  expect(start).not.toHaveBeenCalled();
});

it("needs longer speech to interrupt while the assistant is speaking", () => {
  const start = vi.fn();
  const vad = new VoiceVad(16000, start, vi.fn());
  vad.setStrict(true);
  for (let i = 0; i < 3; i++) vad.push(voicedFrame());
  expect(start).not.toHaveBeenCalled(); // ~0.19 s is not enough to barge in
  vad.push(voicedFrame());
  expect(start).toHaveBeenCalledOnce(); // ~0.26 s is
  vad.reset();
  vad.setStrict(false);
  vad.push(voicedFrame());
  vad.push(voicedFrame());
  expect(start).toHaveBeenCalledTimes(2);
});

it("measures pitch periodicity: voiced speech high, breath noise low", () => {
  expect(frameFeatures(voicedFrame(), 16000).periodicity).toBeGreaterThan(0.9);
  expect(frameFeatures(breathFrame(3), 16000).periodicity).toBeLessThan(0.35);
});

it("retains a short voiced word once sustained onset passed", () => {
  const end = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end);
  vad.push(voicedFrame());
  vad.push(voicedFrame()); // 128 ms: previously onset passed but final text was discarded.
  for (let i = 0; i < 10; i++) vad.push(new Int16Array(1024));
  expect(end).toHaveBeenCalledOnce();
});

it("does not mistake silence or impulsive keyboard clicks for voiced onset", () => {
  const start = vi.fn(),
    end = vi.fn();
  const vad = new VoiceVad(16000, start, end);
  for (let i = 0; i < 60; i++) {
    const frame = new Int16Array(1024);
    if (i % 8 === 0) frame[100] = 28000;
    vad.push(frame);
  }
  expect(start).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();
});

it("ends the turn when steady unvoiced room noise follows speech", () => {
  const end = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end);
  for (let i = 0; i < 6; i++) vad.push(voicedFrame());
  // A fan louder than the onset threshold, but without pitch.
  for (let i = 0; i < 400; i++) vad.push(breathFrame(i + 1)); // 25 s
  expect(end).toHaveBeenCalledTimes(1);
  // The turn ended near the speech, not at the 20 s cap.
  expect(end.mock.calls[0][0].length).toBeLessThan(16000 * 3);
});

it("keeps a 45 s monologue as one utterance when the turn cap is 60 s", () => {
  const end = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, vi.fn(), { maxTurnSeconds: 60 });
  for (let i = 0; i < 703; i++) vad.push(voicedFrame());
  expect(end).not.toHaveBeenCalled();
  for (let i = 0; i < 12; i++) vad.push(new Int16Array(1024));
  expect(end).toHaveBeenCalledTimes(1);
  expect(end.mock.calls[0][0].length).toBeGreaterThan(16000 * 44);
  expect(end.mock.calls[0][1]).toBeFalsy();
});

it("marks forced cap flushes as continued and keeps listening until the speaker stops", () => {
  const start = vi.fn(),
    end = vi.fn();
  const vad = new VoiceVad(16000, start, end, vi.fn(), { maxTurnSeconds: 60 });
  for (let i = 0; i < 1900; i++) vad.push(voicedFrame()); // about 121 s
  for (let i = 0; i < 12; i++) vad.push(new Int16Array(1024));
  expect(start).toHaveBeenCalledTimes(1);
  expect(end.mock.calls.length).toBeGreaterThan(2);
  expect(end.mock.calls.slice(0, -1).every(([, continued]) => continued === true)).toBe(true);
  expect(end.mock.calls.at(-1)![1]).toBeFalsy();
});

it("hands the quiet tail of a split turn to an owner that joins the chunks", () => {
  const end = vi.fn(),
    discard = vi.fn();
  const vad = new VoiceVad(16000, vi.fn(), end, discard, { closeSplitTurns: true });
  // The 20 s cap splits the turn; the speaker stops right after, so only silence is left in it.
  for (let i = 0; i < 400 && !end.mock.calls.length; i++) vad.push(voicedFrame());
  for (let i = 0; i < 6; i++) vad.push(new Int16Array(1024));
  vad.flush();
  expect(end.mock.calls.map(([, continued]) => continued === true)).toEqual([true, false]);
  expect(end.mock.calls[1][0].length).toBe(0); // nothing was said after the split
  expect(discard).not.toHaveBeenCalled();
});
