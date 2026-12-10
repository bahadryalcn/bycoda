import { PassThrough } from "node:stream";
import { describe, expect, it, vi } from "vitest";
import { HostDomainRefusalError } from "../../domains/context";
import type { DeviceEffectContext } from "../device-authority";
import { serveDeviceRunner, type RunnerHost } from "./device-runner-entry";
import { MAX_FRAME_BYTES, RUNNER_METHODS } from "./ssh-protocol";
import { REMOTE_DEVICE, fakeRunnerHost } from "./ssh-fakes.test-support";

/** The real runner loop over paired streams, with a fake device host behind it. */
function startRunner(host: RunnerHost, idleMs?: number) {
  const input = new PassThrough();
  const output = new PassThrough();
  const frames: Record<string, unknown>[] = [];
  let pending = "";
  output.on("data", (chunk: Buffer) => {
    pending += chunk.toString("utf8");
    let end = pending.indexOf("\n");
    while (end !== -1) {
      frames.push(JSON.parse(pending.slice(0, end)) as Record<string, unknown>);
      pending = pending.slice(end + 1);
      end = pending.indexOf("\n");
    }
  });
  const done = serveDeviceRunner({
    input,
    output,
    host,
    platform: "darwin",
    node: "v22.12.0",
    idleMs,
  });
  const send = (frame: unknown) => input.write(`${JSON.stringify(frame)}\n`);
  const reply = (id: number) =>
    vi.waitFor(() => {
      const found = frames.find((frame) => frame.id === id && frame.t !== "event");
      expect(found).toBeDefined();
      return found!;
    });
  return { input, frames, done, send, reply };
}

describe("device runner", () => {
  it("greets with its protocol, platform and Node version", async () => {
    const runner = startRunner(fakeRunnerHost());
    await vi.waitFor(() => expect(runner.frames).toHaveLength(1));
    expect(runner.frames[0]).toEqual({
      t: "hello",
      v: 1,
      platform: "darwin",
      node: "v22.12.0",
    });
    runner.input.end();
    await runner.done;
  });

  it("serves only the closed method map", async () => {
    const host = fakeRunnerHost();
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "dispose", a: [] });
    runner.send({ t: "call", id: 2, m: "constructor", a: [] });
    runner.send({ t: "call", id: 3, m: "sh -c id", a: [] });
    runner.send({ t: "exec", id: 4, command: "id" });
    runner.send({ t: "ping", n: 7 });
    await vi.waitFor(() => expect(runner.frames).toContainEqual({ t: "pong", n: 7 }));
    expect(runner.frames.filter((frame) => frame.t === "error" || frame.t === "result")).toEqual(
      [],
    );
    expect(host.dispose).not.toHaveBeenCalled();
    expect([...RUNNER_METHODS]).not.toContain("dispose");
    runner.input.end();
    await runner.done;
  });

  it("calls the host with a per-call effect and returns the result", async () => {
    const host = fakeRunnerHost();
    const runner = startRunner(host);
    runner.send({ t: "call", id: 5, m: "boot", a: ["emulator-5554"] });
    expect(await runner.reply(5)).toEqual({ t: "result", id: 5, v: REMOTE_DEVICE });
    const [id, effect] = host.boot.mock.calls[0] as unknown as [string, DeviceEffectContext];
    expect(id).toBe("emulator-5554");
    expect(await effect.authorized()).toBe(true);
    runner.input.end();
    await runner.done;
  });

  it.each([
    ["boot without an id", "boot", []],
    ["boot with an oversized id", "boot", ["x".repeat(201)]],
    ["setup without a boolean", "setup", ["yes"]],
    ["an unknown action type", "action", ["d", { type: "format" }, null]],
    ["a touch outside the unit square", "sendTouch", ["d", "l", { phase: "down", x: 2, y: 0 }]],
    ["an expo install flag that is not boolean", "prepareExpo", ["d", "52", "yes"]],
  ])("refuses %s before touching the host", async (_name, method, args) => {
    const host = fakeRunnerHost();
    const runner = startRunner(host);
    runner.send({ t: "call", id: 9, m: method, a: args });
    expect(await runner.reply(9)).toMatchObject({
      t: "error",
      message: expect.stringContaining("Invalid device request"),
    });
    for (const fn of [host.boot, host.setup, host.action, host.sendTouch, host.prepareExpo])
      expect(fn).not.toHaveBeenCalled();
    runner.input.end();
    await runner.done;
  });

  it("cancel flips the call's authority", async () => {
    let seen: DeviceEffectContext | undefined;
    const host = fakeRunnerHost({
      action: vi.fn(
        (_id: string, _action: unknown, effect?: DeviceEffectContext) =>
          new Promise<string>(() => {
            seen = effect;
          }),
      ),
    });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 3, m: "action", a: ["d", { type: "home" }, "scope"] });
    await vi.waitFor(() => expect(seen).toBeDefined());
    expect(await seen!.authorized()).toBe(true);
    runner.send({ t: "cancel", id: 3 });
    await vi.waitFor(async () => expect(await seen!.authorized()).toBe(false));
    expect(host.action).toHaveBeenCalledWith("d", { type: "home" }, expect.anything(), "scope");
    runner.input.end();
    await runner.done;
  });

  it("encodes refusals and plain errors", async () => {
    const host = fakeRunnerHost({
      boot: vi.fn(async () => {
        throw new HostDomainRefusalError("DEVICE_CAPTURE_BUSY", "conflict", true, "busy");
      }),
      capture: vi.fn(async () => {
        throw Object.assign(new Error("boom"), { code: "DEVICE_OFF" });
      }),
    });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "boot", a: ["d"] });
    runner.send({ t: "call", id: 2, m: "capture", a: ["d", {}] });
    expect(await runner.reply(1)).toMatchObject({
      t: "error",
      message: "busy",
      refusal: { code: "DEVICE_CAPTURE_BUSY", category: "conflict", retryable: true },
    });
    expect(await runner.reply(2)).toMatchObject({
      t: "error",
      message: "boom",
      code: "DEVICE_OFF",
    });
    runner.input.end();
    await runner.done;
  });

  it("answers an oversized result with an error instead of a giant line", async () => {
    const host = fakeRunnerHost({
      capture: vi.fn(async () => ({ base64: "A".repeat(MAX_FRAME_BYTES) })),
    });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "capture", a: ["d"] });
    expect(await runner.reply(1)).toMatchObject({
      t: "error",
      message: expect.stringContaining("too large"),
    });
    runner.input.end();
    await runner.done;
  });

  it("measures the frame limit in UTF-8 bytes, not UTF-16 units", async () => {
    const text = "é".repeat(Math.ceil(MAX_FRAME_BYTES * 0.6));
    expect(text.length).toBeLessThan(MAX_FRAME_BYTES);
    const host = fakeRunnerHost({ capture: vi.fn(async () => ({ base64: text })) });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "capture", a: ["d"] });
    expect(await runner.reply(1)).toMatchObject({
      t: "error",
      message: expect.stringContaining("too large"),
    });
    runner.input.end();
    await runner.done;
  });

  it("writes nothing after the farewell when a call settles late", async () => {
    let finish: () => void = () => {};
    const host = fakeRunnerHost({
      list: vi.fn(
        () =>
          new Promise((resolve) => {
            finish = () => resolve([]);
          }) as never,
      ),
    });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "list", a: [] });
    await vi.waitFor(() => expect(host.list).toHaveBeenCalled());
    runner.input.end();
    await runner.done;
    const count = runner.frames.length;
    finish();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(runner.frames).toHaveLength(count);
    expect(runner.frames.at(-1)).toEqual({ t: "bye" });
  });

  it("survives an error on the output pipe", async () => {
    const host = fakeRunnerHost();
    const input = new PassThrough();
    const output = new PassThrough();
    const done = serveDeviceRunner({ input, output, host });
    expect(() => output.emit("error", new Error("EPIPE"))).not.toThrow();
    await done;
  });

  it("forwards the admitted event and a stream abort signal", async () => {
    let signal: AbortSignal | undefined;
    const host = fakeRunnerHost({
      sendTouch: vi.fn(
        async (_i: unknown, _l: unknown, _t: unknown, _e: unknown, admitted?: () => void) =>
          admitted?.(),
      ),
      streams: {
        read: vi.fn(
          (_id: string, _cursor: unknown, _effect: unknown, push?: { signal: AbortSignal }) =>
            new Promise(() => {
              signal = push?.signal;
            }),
        ),
      },
    });
    const runner = startRunner(host);
    runner.send({ t: "call", id: 1, m: "sendTouch", a: ["d", "l", { phase: "up", x: 0, y: 1 }] });
    await vi.waitFor(() =>
      expect(runner.frames).toContainEqual({ t: "event", id: 1, e: "admitted" }),
    );
    runner.send({ t: "call", id: 2, m: "streams.read", a: ["d", null, true] });
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect(signal!.aborted).toBe(false);
    runner.send({ t: "cancel", id: 2 });
    await vi.waitFor(() => expect(signal!.aborted).toBe(true));
    runner.input.end();
    await runner.done;
  });

  it("disposes the devices when stdin ends", async () => {
    const host = fakeRunnerHost();
    const runner = startRunner(host);
    runner.input.end();
    await runner.done;
    expect(host.dispose).toHaveBeenCalledTimes(1);
    expect(runner.frames.at(-1)).toEqual({ t: "bye" });
  });

  it("disposes on a dispose frame and ignores later calls", async () => {
    const host = fakeRunnerHost();
    const runner = startRunner(host);
    runner.send({ t: "dispose" });
    runner.send({ t: "call", id: 1, m: "list", a: [] });
    await runner.done;
    expect(host.dispose).toHaveBeenCalledTimes(1);
    expect(host.list).not.toHaveBeenCalled();
  });

  it("stops itself after silence from the Host", async () => {
    const host = fakeRunnerHost();
    const runner = startRunner(host, 30);
    await runner.done;
    expect(host.dispose).toHaveBeenCalledTimes(1);
    expect(runner.frames.at(-1)).toEqual({ t: "bye" });
  });

  it("keeps running while pings arrive", async () => {
    vi.useFakeTimers();
    try {
      const host = fakeRunnerHost();
      const runner = startRunner(host, 60);
      for (let index = 0; index < 4; index++) {
        runner.send({ t: "ping", n: index });
        await vi.advanceTimersByTimeAsync(25);
      }
      expect(host.dispose).not.toHaveBeenCalled();
      runner.input.end();
      await runner.done;
    } finally {
      vi.useRealTimers();
    }
  });
});
