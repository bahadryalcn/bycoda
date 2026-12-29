import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostDomainRefusalError } from "../domains/context";
import {
  DeviceSources,
  type DevicePicture,
  type InputState,
  type SourceConnection,
  type SourceEvents,
} from "./device-source";

const ID = "emulator-5554";
const SIZE = { width: 576, height: 1280 };
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms);

class FakeConnection implements SourceConnection {
  end!: (cause?: Error) => void;
  readonly ended = new Promise<Error | undefined>((resolve) => {
    this.end = resolve;
  });
  readonly requestKey = vi.fn();
  readonly touches: string[] = [];
  broken = false;
  closed = false;
  constructor(
    readonly events: SourceEvents,
    readonly keepsPointer = true,
  ) {}
  touch({ phase, x, y }: { phase: string; x: number; y: number }) {
    if (this.broken) throw new Error("DEVICE_TOUCH_TRANSPORT_FAILED");
    this.touches.push(`${phase} ${x} ${y}`);
  }
  async close() {
    this.closed = true;
  }
  picture(name: string, key = false, parameters = "sps", bytes = 0) {
    this.events.picture({
      key,
      data: Buffer.concat([Buffer.from(name), Buffer.alloc(bytes)]),
      parameters: Buffer.from(parameters),
      ptsMicros: 1n,
      video: SIZE,
      display: SIZE,
    });
  }
}

function fixture(options: { keepsPointer?: boolean } = {}) {
  const connections: FakeConnection[] = [];
  const state = { closed: false, fail: undefined as Error | undefined };
  const device = vi.fn(async () => "android" as const);
  const sources = new DeviceSources({
    device,
    open: async (_id, _platform, events) => {
      if (state.fail) throw state.fail;
      const connection = new FakeConnection(events, options.keepsPointer ?? true);
      connections.push(connection);
      events.input({ ready: true });
      return connection;
    },
    closed: () => state.closed,
  });
  const watch = async () => {
    const seen: string[] = [];
    const input: InputState[] = [];
    const ended = vi.fn<(cause: Error) => void>();
    const subscription = await sources.watch(ID, {
      picture: (picture: DevicePicture) =>
        seen.push(`${picture.restart ? "*" : ""}${picture.data.toString()}`),
      input: (state) => input.push(state),
      ended,
    });
    await settle();
    return { seen, input, ended, ...subscription };
  };
  return { sources, connections, state, device, watch };
}

describe("DeviceSources", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("shares one session and starts a later viewer of a still screen at once", async () => {
    const f = fixture();
    const first = await f.watch();
    const [connection] = f.connections;
    connection.picture("early"); // Nothing can decode this one.
    connection.picture("key", true);
    connection.picture("a");
    const second = await f.watch();
    expect(f.connections).toHaveLength(1);
    expect(first.seen).toEqual(["*key", "a"]);
    expect(second.seen).toEqual(["*key", "a"]);
    // The kept pictures were enough: nobody else's stream is interrupted for a key picture.
    expect(connection.requestKey).not.toHaveBeenCalled();
    connection.picture("b");
    expect(second.seen.at(-1)).toBe("b");
    await f.sources.stopAll();
    expect(first.ended).toHaveBeenCalledTimes(1);
  });

  it("asks for a key picture when the group outgrew what a new viewer can catch up on", async () => {
    const f = fixture();
    const first = await f.watch();
    const [connection] = f.connections;
    connection.picture("key", true);
    connection.picture("big", false, "sps", 2 * 1024 * 1024);
    const second = await f.watch();
    expect(second.seen).toEqual([]);
    expect(connection.requestKey).toHaveBeenCalledTimes(1);
    // More viewers share that request; an unanswered one is sent again.
    first.requestKey();
    second.requestKey();
    expect(connection.requestKey).toHaveBeenCalledTimes(1);
    await settle(2000);
    expect(connection.requestKey).toHaveBeenCalledTimes(2);
    connection.picture("key2", true);
    await settle(5000);
    expect(connection.requestKey).toHaveBeenCalledTimes(2);
    // The same parameters: a viewer that is up to date keeps its decoder.
    expect(first.seen.at(-1)).toBe("key2");
    connection.picture("turned", true, "other sps");
    expect(first.seen.at(-1)).toBe("*turned");
    await f.sources.stopAll();
  });

  it("keeps an unwatched session for a moment, then closes it", async () => {
    const f = fixture();
    (await f.watch()).close();
    await settle(4000);
    expect(f.sources.live(ID)).toBe(true);
    const again = await f.watch();
    await settle(6000);
    expect(f.connections).toHaveLength(1);
    again.close();
    await settle(5000);
    expect(f.connections[0].closed).toBe(true);
    expect(f.sources.live(ID)).toBe(false);
  });

  it("reconnects after a lost session and cancels the pointer the device still holds", async () => {
    const f = fixture();
    const viewer = await f.watch();
    const [connection] = f.connections;
    connection.picture("key", true);
    const holder = {};
    f.sources.touch(ID, holder, { phase: "down", x: 0.1, y: 0.2 });
    f.sources.touch(ID, holder, { phase: "move", x: 0.3, y: 0.4 });
    connection.broken = true;
    connection.end(new Error("adb went away"));
    await settle();
    expect(viewer.input.at(-1)).toMatchObject({ ready: false });
    await settle(250);
    expect(f.connections[1].touches).toEqual(["cancel 0.3 0.4"]);
    // The lost drag is not continued on the new session.
    expect(() => f.sources.touch(ID, holder, { phase: "move", x: 0.5, y: 0.5 })).toThrow(
      "DEVICE_TOUCH_ORDER",
    );
    f.connections[1].picture("key", true);
    expect(viewer.seen).toEqual(["*key", "*key"]);
    expect(viewer.ended).not.toHaveBeenCalled();
    await f.sources.stopAll();
  });

  it("gives the pointer to one viewer until its release", async () => {
    const f = fixture();
    await f.watch();
    const [one, two] = [{}, {}];
    const at = { x: 0.5, y: 0.5 };
    f.sources.touch(ID, one, { phase: "down", ...at });
    expect(() => f.sources.touch(ID, two, { phase: "down", ...at })).toThrow("DEVICE_CONTROL_BUSY");
    f.sources.cancel(ID, two);
    f.sources.cancel(ID, one);
    f.sources.touch(ID, two, { phase: "down", ...at });
    expect(f.connections[0].touches).toEqual(["down 0.5 0.5", "cancel 0.5 0.5", "down 0.5 0.5"]);
    await f.sources.stopAll();
  });

  it("ends viewers of a device that never shows a picture, or that was switched off", async () => {
    const f = fixture();
    f.state.fail = new Error("no encoder");
    const viewer = await f.watch();
    await settle(3000);
    expect(viewer.ended.mock.calls[0][0].message).toBe("DEVICE_STREAM_UNSUPPORTED: no encoder");

    f.state.fail = undefined;
    const next = await f.watch();
    f.connections[0].picture("key", true);
    f.device.mockRejectedValue(
      new HostDomainRefusalError("DEVICE_OFF", "conflict", false, "Boot the device"),
    );
    f.connections[0].end();
    await settle(1000);
    expect(next.ended.mock.calls[0][0]).toBeInstanceOf(HostDomainRefusalError);
    expect(f.connections).toHaveLength(1);
  });

  it("gives up on sessions that open but send no key picture", async () => {
    const f = fixture();
    const viewer = await f.watch();
    await settle(40_000);
    expect(f.connections).toHaveLength(3);
    expect(viewer.ended.mock.calls[0][0].message).toContain("DEVICE_STREAM_UNSUPPORTED");
  });
});
