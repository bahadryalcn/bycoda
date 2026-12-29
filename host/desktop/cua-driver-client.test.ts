import { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { CuaDriverClient } from "./cua-driver-client";

/** A fake driver: answers `initialize` itself and hands the test the stdout to write frames to. */
function fakeDriver() {
  const stdout = new PassThrough();
  const stdin = new PassThrough();
  const proc = Object.assign(new EventEmitter(), {
    stdout,
    stdin,
    exitCode: null as number | null,
    kill() {
      proc.exitCode = 1;
      return true;
    },
  });
  let requests = "";
  stdin.on("data", (data: Buffer) => {
    requests += data.toString("utf8");
    let newline: number;
    while ((newline = requests.indexOf("\n")) >= 0) {
      const message = JSON.parse(requests.slice(0, newline)) as { id?: number; method?: string };
      requests = requests.slice(newline + 1);
      if (message.method === "initialize")
        stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: message.id, result: {} })}\n`);
    }
  });
  const client = new CuaDriverClient(() => proc as unknown as ChildProcess);
  return { client, proc, stdout };
}

/** Lets the handshake finish and the `tools/call` request register before frames are written. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 25));

it("reassembles one large response split into many small chunks", async () => {
  const { client, stdout } = fakeDriver();
  const call = client.call("driver", "screenshot", {}, { signal: new AbortController().signal });
  await tick();
  const data = "x".repeat(3 * 1024 * 1024);
  const frame = Buffer.from(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "image", data }] } })}\n`,
  );
  for (let offset = 0; offset < frame.length; offset += 16 * 1024)
    stdout.write(frame.subarray(offset, offset + 16 * 1024));
  const result = await call;
  expect(result.content?.[0]?.data).toBe(data);
  client.close();
});

it("handles several frames in one chunk and a multi-byte character split across chunks", async () => {
  const { client, stdout } = fakeDriver();
  const first = client.call("driver", "a", {}, { signal: new AbortController().signal });
  await tick();
  const second = client.call("driver", "b", {}, { signal: new AbortController().signal });
  await tick();
  const one = Buffer.from(
    `${JSON.stringify({ jsonrpc: "2.0", id: 2, result: { structuredContent: { text: "€uro" } } })}\n`,
  );
  const two = Buffer.from(
    `${JSON.stringify({ jsonrpc: "2.0", id: 3, result: { isError: true } })}\n`,
  );
  const euro = one.indexOf(0xe2) + 1;
  stdout.write(one.subarray(0, euro));
  stdout.write(Buffer.concat([one.subarray(euro), two]));
  expect((await first).structuredContent).toEqual({ text: "€uro" });
  expect((await second).isError).toBe(true);
  client.close();
});

it("stops the driver when an unfinished line exceeds the limit", async () => {
  const { client, proc, stdout } = fakeDriver();
  const call = client.call("driver", "screenshot", {}, { signal: new AbortController().signal });
  await tick();
  const rejected = expect(call).rejects.toThrow("delivery is unknown");
  const chunk = Buffer.alloc(8 * 1024 * 1024, 0x61);
  for (let i = 0; i < 4; i++) stdout.write(chunk);
  await rejected;
  expect(proc.exitCode).toBe(1);
});

function createMultiGenDriver(
  failMethodOnFirst: "initialize" | "notifications/initialized" | "tools/call",
  asyncError: boolean,
) {
  type FakeProc = EventEmitter & {
    stdout: PassThrough;
    stdin: PassThrough;
    exitCode: number | null;
    kill: () => boolean;
  };
  const procs: FakeProc[] = [];
  const client = new CuaDriverClient(() => {
    const stdout = new PassThrough();
    const stdin = new PassThrough();
    const gen = procs.length;
    const proc: FakeProc = Object.assign(new EventEmitter(), {
      stdout,
      stdin,
      exitCode: null as number | null,
      kill() {
        proc.exitCode = 1;
        return true;
      },
    });
    const origWrite = stdin.write.bind(stdin);
    let broken = false;
    stdin.write = ((chunk: unknown, ...rest: unknown[]) => {
      const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
      const parsed = JSON.parse(text.trim()) as { id?: number; method?: string };
      if (broken) return false;
      if (gen === 0 && parsed.method === failMethodOnFirst) {
        broken = true;
        const err = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
        if (asyncError) process.nextTick(() => stdin.emit("error", err));
        else stdin.emit("error", err);
        return false;
      }
      if (parsed.method === "initialize") {
        queueMicrotask(() => {
          stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: {} })}\n`);
        });
      } else if (parsed.method === "tools/call") {
        queueMicrotask(() => {
          stdout.write(
            `${JSON.stringify({ jsonrpc: "2.0", id: parsed.id, result: { structuredContent: { gen } } })}\n`,
          );
        });
      }
      return (origWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof stdin.write;
    procs.push(proc);
    return proc as unknown as ChildProcess;
  });
  return { client, procs };
}

for (const failMethod of ["initialize", "notifications/initialized", "tools/call"] as const) {
  for (const asyncError of [false, true]) {
    it(`handles ${asyncError ? "async" : "sync"} stdin EPIPE during ${failMethod}, recovers on next generation, and ignores stale errors`, async () => {
      const { client, procs } = createMultiGenDriver(failMethod, asyncError);
      await expect(
        client.call("driver", "screenshot", {}, { signal: new AbortController().signal }),
      ).rejects.toThrow();
      expect(procs).toHaveLength(1);
      expect(procs[0].exitCode).toBe(1);

      const next = await client.call(
        "driver",
        "screenshot",
        {},
        { signal: new AbortController().signal },
      );
      expect(next.structuredContent).toEqual({ gen: 1 });
      expect(procs).toHaveLength(2);
      expect(client.generation).toBe(2);

      // Late error on the retired generation's stdin must not throw or close the active generation.
      const staleErr = Object.assign(new Error("late EPIPE"), { code: "EPIPE" });
      procs[0].stdin.emit("error", staleErr);
      expect(procs[1].exitCode).toBeNull();

      const followUp = await client.call(
        "driver",
        "screenshot",
        {},
        { signal: new AbortController().signal },
      );
      expect(followUp.structuredContent).toEqual({ gen: 1 });
      expect(client.generation).toBe(2);
      client.close();
    });
  }
}
