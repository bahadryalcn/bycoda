import { channel } from "node:diagnostics_channel";
import { afterAll, expect, it, vi } from "vitest";
import * as spawnWorker from "../execution/spawn-worker";
import { fetchCodexLimits } from "./limits-fetch";

// Exercise the real pipes and Host process worker without reading a local Codex profile.
vi.mock("../providers/provider-accounts", () => ({
  providerAccountEnvironment: ({ id }: { id: string }) => ({
    set: { BYCODA_TEST_PROFILE: id },
    remove: [],
  }),
}));
vi.mock("../process", () => ({
  providerLaunch: () => ({
    command: process.execPath,
    args: [
      "-e",
      `
      const mode = process.env.BYCODA_TEST_PROFILE;
      const lines = require("node:readline").createInterface({ input: process.stdin });
      let ready = false;
      lines.on("line", (line) => {
        const { method, id, params } = JSON.parse(line);
        if (method === "initialize") {
          if (mode === "stall") return;
          if (mode === "exit") return process.exit(1);
          process.stdout.write("unrelated output\\nnull\\n");
          console.log(JSON.stringify({ id, result: {} }));
        } else if (method === "initialized") ready = true;
        else if (method === "account/rateLimits/read" && ready) {
          if (mode === "signedOut") console.log(JSON.stringify({ id, error: { message: "private" } }));
          else if (mode === "quota") console.log(JSON.stringify({ id, result: { primary: { usedPercent: 42 } } }));
          else process.exit(2);
        } else if (method === "account/read" && params.refreshToken === false) {
          console.log(JSON.stringify({ id, result: { requiresOpenaiAuth: true } }));
        } else process.exit(3);
      });
    `,
    ],
  }),
}));

afterAll(() => spawnWorker.closeSpawnWorker());

const probe = (id: string) => fetchCodexLimits(id, async () => ({ path: process.execPath }));

it("runs the interactive quota handshake without spawning on the Host event loop", async () => {
  const starts = channel("tracing:child_process.spawn:start");
  let spawns = 0;
  const count = () => spawns++;
  starts.subscribe(count);
  try {
    expect(await probe("quota")).toMatchObject({
      status: "ok",
      limits: { windows: [{ window: { usedPercent: 42 } }] },
    });
    expect(spawns).toBe(0);
  } finally {
    starts.unsubscribe(count);
  }
});

it("checks sign-in only after a failed quota read and preserves the signed-out reason", async () => {
  expect(await probe("signedOut")).toEqual({
    status: "unavailable",
    error: "Codex not signed in",
    reason: "signedOut",
  });
});

it("handles an app server exiting before its first reply", async () => {
  expect(await probe("exit")).toEqual({ status: "error", error: "Codex usage probe exited" });
});

it("cancels a stalled app server even when its launch is still queued", async () => {
  vi.useFakeTimers();
  const spawn = vi.spyOn(spawnWorker, "spawnOffMainThread");
  try {
    const read = probe("stall");
    await vi.advanceTimersByTimeAsync(0);
    const child = spawn.mock.results[0].value;
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const kill = vi.spyOn(child, "kill");
    await vi.advanceTimersByTimeAsync(15_000);
    expect(kill).toHaveBeenCalledOnce();
    expect(await read).toEqual({ status: "error", error: "Codex usage probe timed out" });
    await closed;
  } finally {
    spawn.mockRestore();
    vi.useRealTimers();
  }
});
