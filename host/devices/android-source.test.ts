import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { openAndroidSource } from "./android-source";
import type { InputState, SourcePicture } from "./device-source";
import type { ScrcpyMessage, ScrcpySession } from "./pinned-scrcpy";

/** Action, x, y and the screen size a touch message names. */
function touch(packet: Buffer) {
  return [
    packet[1],
    packet.readInt32BE(10),
    packet.readInt32BE(14),
    packet.readUInt16BE(18),
    packet.readUInt16BE(20),
  ];
}

async function open() {
  const writes: Buffer[] = [];
  const socket = Object.assign(new EventEmitter(), {
    writable: true,
    writableLength: 0,
    setNoDelay: vi.fn(),
    write: (bytes: Buffer) => writes.push(bytes),
    destroy: vi.fn(),
  });
  const queue: (ScrcpyMessage | null)[] = [];
  let wake: (() => void) | undefined;
  const session = {
    meta: { width: 576, height: 1280 },
    controlSocket: socket,
    proc: Object.assign(new EventEmitter(), { stderr: new EventEmitter() }),
    readFrame: async () => {
      while (!queue.length) await new Promise<void>((resolve) => (wake = resolve));
      return queue.shift()!;
    },
    close: vi.fn(async () => undefined),
  };
  const send = async (...messages: (ScrcpyMessage | null)[]) => {
    queue.push(...messages);
    wake?.();
    await new Promise((resolve) => setImmediate(resolve));
  };
  const pictures: SourcePicture[] = [];
  const input: InputState[] = [];
  const refusals: Error[] = [];
  let display = { width: 1344, height: 2992 };
  const source = await openAndroidSource(
    {
      adb: "adb",
      packageRoot: "hub",
      openSession: async () => session as unknown as ScrcpySession,
      readDisplay: async () => display,
    },
    "emulator-5554",
    {
      picture: (picture) => pictures.push(picture),
      input: (state) => input.push(state),
      refused: (cause) => refusals.push(cause),
    },
    new AbortController().signal,
  );
  return {
    source,
    session,
    socket,
    writes,
    pictures,
    input,
    refusals,
    send,
    turn: () => (display = { width: 2992, height: 1344 }),
  };
}
const unit = (data: string, kind: { isConfig?: boolean; isKey?: boolean } = {}): ScrcpyMessage => ({
  type: "frame",
  data: Buffer.from(data),
  pts: 7n,
  isConfig: false,
  isKey: false,
  ...kind,
});

it("sends one picture per access unit and joins the parameters to key pictures", async () => {
  const f = await open();
  await f.send(unit("SPSPPS", { isConfig: true }), unit("key", { isKey: true }), unit("delta"));
  expect(f.pictures.map(({ key, data }) => [key, data.toString()])).toEqual([
    [true, "SPSPPSkey"],
    [false, "delta"],
  ]);
  expect(f.pictures[0]).toMatchObject({
    ptsMicros: 7n,
    video: { width: 576, height: 1280 },
    display: { width: 1344, height: 2992 },
  });
  expect(f.input).toEqual([{ ready: true }]);
  f.source.requestKey();
  expect(f.writes).toEqual([Buffer.from([17])]);
  await f.source.close();
});

it("names the current picture size in touches and repeats a release a rotation may have lost", async () => {
  const f = await open();
  f.source.touch({ phase: "down", x: 0.5, y: 0.5 });
  f.source.touch({ phase: "up", x: 0.5, y: 0.25 });
  expect(f.writes.map(touch)).toEqual([
    [0, 288, 640, 576, 1280],
    [1, 288, 320, 576, 1280],
  ]);
  f.turn();
  await f.send({ type: "session", width: 1280, height: 576 });
  expect(touch(f.writes[2])).toEqual([3, 640, 144, 1280, 576]);
  await f.send(unit("wide"));
  expect(f.pictures[0]).toMatchObject({
    video: { width: 1280, height: 576 },
    display: { width: 2992, height: 1344 },
  });
  // The encoder restart of a key picture request keeps the size and repeats nothing.
  await f.send({ type: "session", width: 1280, height: 576 });
  expect(f.writes).toHaveLength(3);
  await f.source.close();
});

it("ends with its sockets, and a device that stopped reading is not queued for", async () => {
  const f = await open();
  f.socket.writableLength = 100_000;
  expect(() => f.source.touch({ phase: "down", x: 0, y: 0 })).toThrow(
    "DEVICE_TOUCH_TRANSPORT_FAILED",
  );
  expect(f.socket.destroy).toHaveBeenCalled();
  f.socket.emit("close");
  expect((await f.source.ended)?.message).toBe("Device control ended.");
  f.socket.writableLength = 0;
  expect(() => f.source.touch({ phase: "down", x: 0, y: 0 })).toThrow(
    "DEVICE_TOUCH_TRANSPORT_FAILED",
  );

  const clean = await open();
  await clean.send(null);
  await clean.source.ended;
  await clean.source.close();
  expect(clean.session.close).toHaveBeenCalledTimes(1);
});

it("hears from the input server that the phone refuses input", async () => {
  const f = await open();
  const { stderr } = f.session.proc;
  stderr.emit("data", Buffer.from("[server] INFO: Device: phone\n"));
  expect(f.refusals).toEqual([]);
  stderr.emit("data", Buffer.from("[server] ERROR: Injecting input events requires the caller to"));
  stderr.emit(
    "data",
    Buffer.from(" have the INJECT_EVENTS permission.\n[server] ERROR: Make sure"),
  );
  expect(f.refusals.map(({ message }) => message.split(":")[0])).toEqual([
    "DEVICE_INPUT_NOT_ALLOWED",
  ]);
  await f.source.close();
});
