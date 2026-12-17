import { tracingChannel } from "node:diagnostics_channel";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { ChildProcess } from "node:child_process";
import { expect, it, vi } from "vitest";
import { setProcessExecutionBackend } from "../../src/shared/lib/processExecution.node";
import {
  DesktopPresenceWorker,
  readDesktopPresence,
  readMacDesktopPresence,
} from "./desktop-presence";

it("logs why a failed desktop read counts this computer as away", async () => {
  const warn = vi.fn();
  const failed = await readDesktopPresence({
    platform: "win32",
    read: async () => {
      throw new Error("timed out");
    },
    warn,
  });
  expect(failed).toEqual({ supported: false, locked: true });
  expect(warn).toHaveBeenCalledWith(
    "Desktop presence could not be read; availability counts this computer as away.",
    "(timed out)",
  );
  const read = await readDesktopPresence({
    platform: "win32",
    read: async () => JSON.stringify({ locked: false, supported: true, idleMs: 42 }),
    warn,
  });
  expect(read).toEqual({ locked: false, supported: true, idleMs: 42 });
  expect(warn).toHaveBeenCalledTimes(1);
});

/** A fake resident helper: each stdin newline is one request, answered by `reply`. */
function fakeHelpers(reply: (count: number) => string | undefined) {
  const spawned: { args: string[]; child: ChildProcess; requests: number }[] = [];
  const spawn = (_binary: string, args: string[]) => {
    const child = new EventEmitter() as ChildProcess & EventEmitter;
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const entry = { args, child, requests: 0 };
    Object.assign(child, {
      stdin,
      stdout,
      exitCode: null,
      kill: () => {
        Object.assign(child, { exitCode: 1 });
        child.emit("exit", 1);
        return true;
      },
    });
    stdin.on("data", (chunk: Buffer) => {
      for (const _ of chunk.toString().split("\n").slice(1)) {
        entry.requests++;
        const line = reply(entry.requests);
        if (line !== undefined) stdout.write(`${line}\r\n`);
      }
    });
    spawned.push(entry);
    return child;
  };
  return { spawned, spawn };
}

it("keeps one hidden helper for repeated reads and shares a reading between concurrent callers", async () => {
  const helpers = fakeHelpers((count) =>
    JSON.stringify({ locked: false, supported: true, idleMs: count }),
  );
  const worker = new DesktopPresenceWorker(helpers.spawn);
  const [a, b] = await Promise.all([worker.read(1000), worker.read(1000)]);
  expect(a).toBe(b);
  expect(JSON.parse(await worker.read(1000)).idleMs).toBe(2);
  expect(helpers.spawned).toHaveLength(1);
  expect(helpers.spawned[0].args).toContain("Hidden");
  expect(helpers.spawned[0].requests).toBe(2);
  worker.stop();
});

it("keeps window inventories separate from concurrent presence reads", async () => {
  const helpers = fakeHelpers((count) =>
    count === 2 ? '{"windows":[]}' : '{"locked":false,"supported":true}',
  );
  const worker = new DesktopPresenceWorker(helpers.spawn);
  try {
    const [before, windows, after] = await Promise.all([
      worker.read(1000),
      worker.windows("Editor"),
      worker.read(1000),
    ]);
    expect(JSON.parse(before)).toEqual({ locked: false, supported: true });
    expect(windows).toEqual([]);
    expect(after).toBe(before);
    expect(helpers.spawned[0].requests).toBe(3);
  } finally {
    worker.stop();
  }
});

it.each(['{"locked":true,"windows":[]}', '{"supported":false}', '{"windows":[{"pid":-1}]}'])(
  "rejects unavailable or invalid scoped inventories: %s",
  async (reply) => {
    const worker = new DesktopPresenceWorker(fakeHelpers(() => reply).spawn);
    try {
      await expect(worker.windows("Editor")).rejects.toThrow();
    } finally {
      worker.stop();
    }
  },
);

it("kills a helper that does not answer in time and starts a fresh one on the next read", async () => {
  let answer = false;
  const helpers = fakeHelpers(() =>
    answer ? '{"locked":true,"supported":true,"idleMs":0}' : undefined,
  );
  const worker = new DesktopPresenceWorker(helpers.spawn);
  await expect(worker.read(20)).rejects.toThrow("timed out");
  expect(helpers.spawned[0].child.exitCode).toBe(1);
  answer = true;
  expect(JSON.parse(await worker.read(1000)).locked).toBe(true);
  expect(helpers.spawned).toHaveLength(2);
  worker.stop();
});

it("fails a pending read when the helper exits and stops an idle helper", async () => {
  let requests = 0;
  const helpers = fakeHelpers(() => (++requests === 1 ? undefined : '{"supported":false}'));
  const worker = new DesktopPresenceWorker(helpers.spawn, 30);
  const pending = worker.read(10_000);
  helpers.spawned[0].child.kill();
  await expect(pending).rejects.toThrow("exited");
  await worker.read(1000);
  expect(helpers.spawned).toHaveLength(2);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(helpers.spawned[1].child.exitCode).toBe(1);
});

it.runIf(process.platform === "win32")(
  "answers repeated reads from one real helper well inside the deadline without spawning on the main loop",
  async () => {
    const spawns = tracingChannel("child_process.spawn");
    let mainThreadSpawns = 0;
    const onStart = () => {
      mainThreadSpawns++;
    };
    spawns.start.subscribe(onStart);
    const worker = new DesktopPresenceWorker();
    try {
      for (let i = 0; i < 3; i++) {
        const value = JSON.parse(await worker.read(15_000));
        expect(typeof value.locked).toBe("boolean");
        expect(Number.isSafeInteger(value.idleMs)).toBe(true);
      }
      const started = performance.now();
      await worker.read(15_000);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(mainThreadSpawns).toBe(0);
    } finally {
      spawns.start.unsubscribe(onStart);
      worker.stop();
    }
  },
  30_000,
);

it("routes default POSIX presence probes through the Host process backend", async () => {
  const seen: { file: string; lane?: string; encoding?: unknown }[] = [];
  setProcessExecutionBackend(async (file, args, options) => {
    seen.push({ file, lane: options.lane, encoding: options.encoding });
    const text = args.includes("IOHIDSystem")
      ? '"HIDIdleTime" = 250000000'
      : '"IOConsoleLocked" = No\n"IOConsoleUsers" = ({"kCGSSessionUserIDKey"=501,"kCGSSessionOnConsoleKey"=Yes})';
    return { stdout: Buffer.from(text, "utf8"), stderr: Buffer.alloc(0) };
  });
  try {
    expect(await readDesktopPresence({ platform: "darwin", uid: 501, warn: vi.fn() })).toEqual({
      supported: true,
      locked: false,
      idleMs: 250,
    });
    expect(seen).toHaveLength(2);
    expect(seen.every((call) => call.lane === "background" && call.encoding === "buffer")).toBe(
      true,
    );
  } finally {
    setProcessExecutionBackend(undefined);
  }
});

it("checks the active Mac console user before allowing local control", async () => {
  const read = (users: string, lock = "No") =>
    readDesktopPresence({
      platform: "darwin",
      uid: 501,
      warn: vi.fn(),
      run: async (_file, args) =>
        args.includes("IOHIDSystem")
          ? '"HIDIdleTime" = 456000000'
          : '"IOConsoleLocked" = ' + lock + '\n"IOConsoleUsers" = (' + users + ")",
    });
  const active = '{"kCGSSessionUserIDKey"=501,"kCGSSessionOnConsoleKey"=Yes}';
  expect(await read(active)).toEqual({ supported: true, locked: false, idleMs: 456 });
  expect((await read(active, "Yes")).locked).toBe(true);
  expect((await read(active.replace("501", "502"))).locked).toBe(true);
  expect((await read(active.replace("Yes", "No"))).locked).toBe(true);
  expect((await read(active.replace("}", ',"CGSSessionScreenIsLocked"=Yes}'))).locked).toBe(true);
  expect((await read(active + "," + active)).locked).toBe(true);
  expect((await read('{"kCGSSessionOnConsoleKey"=Yes}')).locked).toBe(true);
});

it("accepts active Linux X11 and Wayland sessions only with independent unlock evidence", async () => {
  const session =
    "User=1000\nType=x11\nDisplay=:0\nState=active\nActive=yes\nRemote=no\nLockedHint=no";
  const read = (report: string, lock = "(false,)", idle = "(uint64 321,)") =>
    readDesktopPresence({
      platform: "linux",
      uid: 1000,
      warn: vi.fn(),
      env: { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: "/run/user/1000" },
      run: async (file, args) => {
        if (file === "/usr/bin/loginctl") {
          // loginctl treats each --property as one literal field (including commas).
          const fields = args
            .filter((arg) => arg.startsWith("--property="))
            .map((arg) => arg.slice("--property=".length));
          return report
            .split("\n")
            .filter((line) => fields.includes(line.split("=")[0]))
            .join("\n");
        }
        if (args.some((arg) => arg.endsWith(".GetActive"))) return lock;
        if (args.includes("org.gnome.Mutter.IdleMonitor.GetIdletime")) return idle;
        throw new Error("unavailable");
      },
    });
  expect(await read(session)).toEqual({ supported: true, locked: false, idleMs: 321 });
  expect((await read(session.replace("x11", "wayland"))).locked).toBe(false);
  for (const changed of [
    "Type=tty",
    "Display=:1",
    "State=closing",
    "Active=no",
    "User=1001",
    "Remote=yes",
    "LockedHint=yes",
    "LockedHint=",
  ]) {
    expect(
      (await read(session.replace(new RegExp(changed.split("=")[0] + "=[^\\n]+"), changed))).locked,
      changed,
    ).toBe(true);
  }
  expect((await read(session, "(true,)")).locked).toBe(true);
  expect((await read(session, "unknown")).locked).toBe(true);
  expect((await read(session, "(false,)", "unknown")).idleMs).toBeUndefined();
});

it("reads macOS idle time and the console lock flag for owner availability", async () => {
  const hid = '    | |     "HIDIdleTime" = 149833583\n';
  const users = (extra: string) =>
    `      "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=Yes,"kCGSSessionUserNameKey"="owner"${extra}})\n`;
  const run = (root: string) => async (args: string[]) =>
    args.includes("IOHIDSystem") ? hid : root;
  expect(await readMacDesktopPresence(run(users("")), vi.fn())).toEqual({
    supported: true,
    locked: false,
    idleMs: 149,
  });
  expect(
    await readMacDesktopPresence(run(users(',"CGSSessionScreenIsLocked"=Yes')), vi.fn()),
  ).toMatchObject({ supported: true, locked: true });
  expect(
    await readMacDesktopPresence(
      run('      "IOConsoleUsers" = ({"kCGSSessionOnConsoleKey"=No})\n'),
      vi.fn(),
    ),
  ).toMatchObject({ locked: true });
  const warn = vi.fn();
  expect(await readMacDesktopPresence(async () => "", warn)).toEqual({
    supported: false,
    locked: true,
  });
  expect(warn).toHaveBeenCalledOnce();
});
