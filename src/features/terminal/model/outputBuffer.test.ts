import { expect, it, vi } from "vitest";
import { terminalOutputBuffer } from "./outputBuffer";
it("defers hidden UTF-8 and ANSI chunks, flushes in order and writes visible output immediately", () => {
  const write = vi.fn();
  const output = terminalOutputBuffer(write);
  output.append(new Uint8Array([0xe2, 0x82]));
  output.append(new Uint8Array([0xac, 0x1b, 0x5b]));
  output.append("0m");
  expect(write).not.toHaveBeenCalled();
  output.setVisible(true);
  expect(write.mock.calls.map(([data]) => data)).toEqual([
    new Uint8Array([0xe2, 0x82, 0xac, 0x1b, 0x5b]),
    "0m",
  ]);
  output.append("visible");
  expect(write).toHaveBeenLastCalledWith("visible");
  output.setVisible(false);
  output.append("discard on disposal");
  output.dispose();
  output.setVisible(true);
  expect(write).toHaveBeenCalledTimes(3);
});
it("bounds hidden retention without discarding bytes", () => {
  const write = vi.fn();
  const output = terminalOutputBuffer(write, 8);
  output.append("ab");
  output.append("cd");
  expect(write).toHaveBeenCalledWith("abcd");
  output.append("ef");
  output.setVisible(true);
  expect(write).toHaveBeenLastCalledWith("ef");
});

it("lets xterm yield during a hidden replay while holding the last native credit", () => {
  const writes: Uint8Array[] = [];
  const callbacks: (() => void)[] = [];
  const credit = vi.fn();
  const output = terminalOutputBuffer(
    (data, done) => {
      writes.push(data as Uint8Array);
      callbacks.push(done!);
    },
    80_000,
    true,
  );
  const first = new Uint8Array(30_000).fill(17);
  const second = new Uint8Array(50_000).fill(42);
  try {
    output.append(first);
    output.append(second, credit);
    expect(writes).toHaveLength(1);
    for (let chunk = 0; chunk < 3; chunk++) {
      expect(writes[chunk].length).toBeLessThanOrEqual(32_768);
      expect(credit).not.toHaveBeenCalled();
      callbacks.shift()!();
    }
    expect(writes).toHaveLength(3);
    const replay = new Uint8Array(first.length + second.length);
    let offset = 0;
    for (const bytes of writes) {
      replay.set(bytes, offset);
      offset += bytes.length;
    }
    expect(replay.subarray(0, first.length)).toEqual(first);
    expect(replay.subarray(first.length)).toEqual(second);
    expect(credit).toHaveBeenCalledOnce();
  } finally {
    output.dispose();
  }
});

it("keeps UTF-16 pairs intact when a large text write is split", () => {
  const chunks: string[] = [];
  const output = terminalOutputBuffer((text) => chunks.push(text as string));
  const text = `${"x".repeat(32_767)}🙂ok`;
  output.setVisible(true);
  output.append(text);
  expect(chunks).toEqual(["x".repeat(32_767), "🙂ok"]);
});

it("admits only one xterm parse and acknowledges complete ordered bytes", () => {
  const writes: (string | Uint8Array)[] = [];
  const completions: (() => void)[] = [];
  const credits = [vi.fn(), vi.fn(), vi.fn()];
  const output = terminalOutputBuffer(
    (data, done) => {
      writes.push(data);
      completions.push(done!);
    },
    8,
    true,
  );
  output.setVisible(true);
  output.append("one", credits[0]);
  output.append("two", credits[1]);
  output.append("three", credits[2]);
  expect(writes).toEqual(["one"]);
  expect(credits[0]).not.toHaveBeenCalled();
  completions.shift()!();
  expect(writes).toEqual(["one", "two"]);
  completions.shift()!();
  completions.shift()!();
  expect(writes).toEqual(["one", "two", "three"]);
  for (const credit of credits) expect(credit).toHaveBeenCalledOnce();
});

it("withholds credits behind a hidden drain and releases all waiters exactly once on dispose", () => {
  const callbacks: (() => void)[] = [];
  const output = terminalOutputBuffer((_data, done) => callbacks.push(done!), 8, true);
  const retained = vi.fn(),
    draining = vi.fn(),
    queued = vi.fn();
  output.append("ab", retained);
  expect(retained).toHaveBeenCalledOnce();
  output.append("cd", draining);
  output.append("next", queued);
  expect(draining).not.toHaveBeenCalled();
  expect(queued).not.toHaveBeenCalled();
  output.dispose();
  callbacks[0]();
  expect(draining).toHaveBeenCalledOnce();
  expect(queued).toHaveBeenCalledOnce();
});

it("resumes ordered output when a parser fence completes after a missing callback", () => {
  vi.useFakeTimers();
  const callbacks: (() => void)[] = [];
  const write = vi.fn((_data: string | Uint8Array, done?: () => void) => callbacks.push(done!));
  const output = terminalOutputBuffer(write, 8, true);
  const first = vi.fn();
  const second = vi.fn();
  try {
    output.setVisible(true);
    output.append("one", first);
    output.append("two", second);
    vi.runOnlyPendingTimers();
    expect(write.mock.calls.map(([data]) => data)).toEqual(["one", ""]);
    expect(first).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(write).toHaveBeenCalledTimes(2);

    callbacks[1]();
    expect(write.mock.calls.map(([data]) => data)).toEqual(["one", "", "two"]);
    callbacks[0]();
    callbacks[2]();
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    output.dispose();
    vi.useRealTimers();
  }
});
