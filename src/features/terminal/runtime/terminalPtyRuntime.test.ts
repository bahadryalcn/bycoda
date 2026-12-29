// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../shared/i18n";

const pty = vi.hoisted(() => ({
  spawnPty: vi.fn(async (..._args: unknown[]) => {}),
  readyPtyBridge: vi.fn(async () => {}),
  killPty: vi.fn(async (_id: string) => {}),
  stopPtyCommand: vi.fn(async (_id: string) => {}),
  resizePty: vi.fn(async () => {}),
  writePty: vi.fn(async () => {}),
  subscribePty: vi.fn((..._args: unknown[]) => () => {}),
  setPtyVisible: vi.fn(async () => {}),
}));
const native = vi.hoisted(() => ({ invoke: vi.fn(async () => {}) }));
const hostShell = vi.hoisted(() => ({
  handlers: undefined as
    | undefined
    | { onOutput(data: string): void; onExit(code: number | null): void },
  start: vi.fn(async (_cols: number, _rows: number) => {}),
  write: vi.fn(async (_data: string) => {}),
  resize: vi.fn(async () => {}),
  setVisible: vi.fn(),
  close: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => native);
vi.mock("../../../platform/tauri/pty", () => pty);
vi.mock("./hostShell", () => ({
  createHostShell: (_target: unknown, handlers: typeof hostShell.handlers) => {
    hostShell.handlers = handlers;
    return hostShell;
  },
}));

import {
  createTerminalPtyRuntime,
  terminalPtyLaunch,
  type TerminalPtyLaunch,
} from "./terminalPtyRuntime";
import { queueTerminalRun, takeTerminalRun } from "../model/terminalLaunchCommand";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await new Promise((done) => setTimeout(done, 0));
};

function runtime(
  id: string,
  privateTerminal = true,
  launch: TerminalPtyLaunch = { kind: "local", cwd: "/work", profile: () => "profile" },
) {
  const unsubscribe = vi.fn();
  pty.subscribePty.mockReturnValueOnce(unsubscribe);
  const handlers = {
    lifecycle: vi.fn(),
    onExit: vi.fn(),
    onSpawned: vi.fn(),
    onStartFailed: vi.fn(),
    onInputFailure: vi.fn(),
    writeOutput: vi.fn((_data: string | Uint8Array, consumed?: () => void) => consumed?.()),
  };
  const instance = createTerminalPtyRuntime({
    id,
    privateTerminal,
    launch,
    dimensions: () => ({ cols: 80, rows: 24 }),
    isVisible: () => true,
    canStart: { current: undefined },
    authorizeStart: { current: undefined },
    ...handlers,
  });
  return { instance, unsubscribe, ...handlers };
}

beforeEach(() => {
  vi.clearAllMocks();
  pty.killPty.mockReset().mockResolvedValue(undefined);
  pty.stopPtyCommand.mockReset().mockResolvedValue(undefined);
  pty.subscribePty.mockReset().mockReturnValue(() => {});
});

it("runs a Host shell without the native PTY bridge and closes it on retire", async () => {
  const launch = terminalPtyLaunch({
    cwd: "remote://env/srv/app",
    profile: () => undefined,
    hostShellProject: "remote://env/srv/app",
  });
  expect(launch).toEqual({
    kind: "host",
    projectCwd: "remote://env/srv/app",
    cwd: "remote://env/srv/app",
  });
  const { instance, writeOutput, onExit, onSpawned } = runtime("host-shell", true, launch);
  instance.setOutputVisible(true);
  instance.start();
  await flush();
  expect(hostShell.start).toHaveBeenCalledExactlyOnceWith(80, 24);
  expect(onSpawned).toHaveBeenCalledOnce();
  expect(pty.subscribePty).not.toHaveBeenCalled();
  expect(pty.readyPtyBridge).not.toHaveBeenCalled();
  hostShell.handlers?.onOutput("$ ");
  await instance.enqueueInput("ls\r");
  await instance.resize(100, 30);
  await flush();
  expect(hostShell.write).toHaveBeenCalledWith("ls\r");
  expect(hostShell.resize).toHaveBeenCalledWith(100, 30);
  expect(pty.writePty).not.toHaveBeenCalled();
  expect(pty.resizePty).not.toHaveBeenCalled();
  expect(writeOutput.mock.calls.map(([data]) => data).join("")).toContain("$ ");
  hostShell.handlers?.onExit(0);
  expect(onExit).toHaveBeenCalledWith(0);
  await instance.retire();
  expect(hostShell.close).toHaveBeenCalledOnce();
  expect(pty.killPty).not.toHaveBeenCalled();
  expect(native.invoke).not.toHaveBeenCalled();
});

it("opens a paired project PTY using its saved machine and exact remote checkout", async () => {
  const project = { environmentId: "windows", cwd: "G:/work/my project" };
  const { instance } = runtime(
    "project-ssh",
    true,
    terminalPtyLaunch({
      cwd: "remote://windows/G:/work/my project",
      profile: () => undefined,
      sshConnectionId: "saved-machine",
      sshProject: project,
    }),
  );
  instance.start();
  await flush();
  expect(native.invoke).toHaveBeenCalledExactlyOnceWith("ssh_terminal_spawn", {
    id: "project-ssh",
    connectionId: "saved-machine",
    project,
    cols: 80,
    rows: 24,
  });
  expect(pty.spawnPty).not.toHaveBeenCalled();
  expect(pty.writePty).not.toHaveBeenCalled();
  await instance.retire();
});

it("runs queued code as a one-shot process and decodes split UTF-8 before reporting its exit", async () => {
  const run = {
    command: "Write-Output 'ş'; exit 7",
    shellKind: "powershell" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot", run);
  const { instance, writeOutput } = runtime("one-shot", false);
  instance.setOutputVisible(true);
  instance.start();
  await flush();
  expect(pty.spawnPty).toHaveBeenCalledWith("one-shot", "/work", 80, 24, "profile", run);
  expect(pty.writePty).not.toHaveBeenCalled();
  expect(writeOutput.mock.calls.flat().join("")).toContain("Write-Output 'ş'; exit 7");
  expect(run.onOutput).not.toHaveBeenCalled();
  expect(takeTerminalRun("one-shot")).toBeUndefined();
  const calls = pty.subscribePty.mock.calls.at(-1)!;
  const output = calls[1] as (data: Uint8Array) => void;
  const exit = calls[2] as (code: number | null) => void;
  const bytes = new TextEncoder().encode("ş");
  output(bytes.slice(0, 1));
  output(bytes.slice(1));
  exit(7);
  expect(run.onOutput.mock.calls.map(([text]) => text).join("")).toBe("ş");
  expect(run.onExit).toHaveBeenCalledExactlyOnceWith(7);
  expect(run.onError).not.toHaveBeenCalled();
  await instance.retire();
  expect(run.onError).not.toHaveBeenCalled();
});

it("reports failed spawn once without retaining command replay", async () => {
  const run = {
    command: "echo no",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-failed", run);
  pty.spawnPty.mockRejectedValueOnce(new Error("profile unavailable"));
  const { instance } = runtime("one-shot-failed", false);
  instance.start();
  await flush();
  expect(run.onError).toHaveBeenCalledExactlyOnceWith("profile unavailable");
  expect(run.onExit).not.toHaveBeenCalled();
  expect(takeTerminalRun("one-shot-failed")).toBeUndefined();
  await instance.retire();
  expect(run.onError).toHaveBeenCalledOnce();
});

it("finishes a closed running command once, only after its stop is confirmed", async () => {
  const run = {
    command: "sleep 10",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-detached", run);
  const { instance } = runtime("one-shot-detached", false);
  instance.start();
  await flush();
  const [, output, exit] = pty.subscribePty.mock.calls.at(-1)! as [
    string,
    (data: Uint8Array) => void,
    (code: number | null) => void,
  ];
  output(new TextEncoder().encode("first "));
  const stop = deferred();
  pty.stopPtyCommand.mockReturnValueOnce(stop.promise);
  instance.detach();
  const retired = instance.retire();
  await flush();
  output(new TextEncoder().encode("last"));
  exit(0);
  expect(run.onExit).not.toHaveBeenCalled();
  expect(pty.killPty).not.toHaveBeenCalled();
  stop.resolve();
  await retired;
  await instance.retire();
  expect(pty.stopPtyCommand).toHaveBeenCalledExactlyOnceWith("one-shot-detached");
  expect(run.onOutput.mock.calls.map(([text]) => text).join("")).toBe("first last");
  expect(run.onExit).toHaveBeenCalledExactlyOnceWith(null);
  expect(run.onError).not.toHaveBeenCalled();
  expect(pty.killPty).toHaveBeenCalledOnce();
});

it("never finishes a closed command whose stop was not confirmed", async () => {
  const run = {
    command: "sleep 10",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-unconfirmed", run);
  const { instance } = runtime("one-shot-unconfirmed", false);
  instance.start();
  await flush();
  pty.stopPtyCommand.mockRejectedValueOnce(new Error("not confirmed"));
  instance.detach();
  await instance.retire();
  expect(run.onExit).not.toHaveBeenCalled();
  expect(run.onError).toHaveBeenCalledExactlyOnceWith(
    "Terminal closed before command completion was confirmed.",
  );
  expect(pty.killPty).toHaveBeenCalledOnce();
});

it("localizes unconfirmed close and undrained exit reasons in non-English locales", async () => {
  const previous = getLanguagePreference();
  await setLanguagePreference("tr");
  try {
    const closeRun = {
      command: "sleep 10",
      shellKind: "posix" as const,
      onOutput: vi.fn(),
      onExit: vi.fn(),
      onError: vi.fn(),
    };
    queueTerminalRun("one-shot-tr-close", closeRun);
    const { instance: closeInstance } = runtime("one-shot-tr-close", false);
    closeInstance.start();
    await flush();
    pty.stopPtyCommand.mockRejectedValueOnce(new Error("not confirmed"));
    closeInstance.detach();
    await closeInstance.retire();
    expect(closeRun.onError).toHaveBeenCalledExactlyOnceWith(
      "Komutun tamamlandığı doğrulanmadan terminal kapandı.",
    );

    const exitRun = {
      command: "echo tail",
      shellKind: "posix" as const,
      onOutput: vi.fn(),
      onExit: vi.fn(),
      onError: vi.fn(),
    };
    queueTerminalRun("one-shot-tr-exit", exitRun);
    const { instance: exitInstance } = runtime("one-shot-tr-exit", false);
    exitInstance.start();
    await flush();
    const exit = pty.subscribePty.mock.calls.at(-1)![2] as (
      code: number | null,
      outputComplete: boolean,
    ) => void;
    exit(0, false);
    expect(exitRun.onError).toHaveBeenCalledExactlyOnceWith(
      "Komut sona erdi ancak terminal çıktısının tamamlandığı doğrulanamadı.",
    );
    await exitInstance.retire();
  } finally {
    await setLanguagePreference(previous);
  }
});

it("does not consume a one-shot run in a private terminal", async () => {
  const run = {
    command: "echo private",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-private", run);
  const { instance } = runtime("one-shot-private");
  instance.start();
  await flush();
  expect(pty.spawnPty.mock.calls.at(-1)?.[5]).toBeUndefined();
  expect(takeTerminalRun("one-shot-private")).toBe(run);
  await instance.retire();
});

it("does not report a successful result without native output drain acknowledgement", async () => {
  const run = {
    command: "echo tail",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-undrained", run);
  const { instance } = runtime("one-shot-undrained", false);
  instance.start();
  await flush();
  const exit = pty.subscribePty.mock.calls.at(-1)![2] as (
    code: number | null,
    outputComplete: boolean,
  ) => void;
  exit(0, false);
  expect(run.onExit).not.toHaveBeenCalled();
  expect(run.onError).toHaveBeenCalledExactlyOnceWith(
    "Command exited, but complete terminal output could not be confirmed.",
  );
  await instance.retire();
});

it("settles a queued command when its terminal closes before native start", async () => {
  const run = {
    command: "echo never",
    shellKind: "posix" as const,
    onOutput: vi.fn(),
    onExit: vi.fn(),
    onError: vi.fn(),
  };
  queueTerminalRun("one-shot-before-start", run);
  const { instance } = runtime("one-shot-before-start", false);
  instance.start();
  instance.detach();
  await flush();
  expect(pty.spawnPty).not.toHaveBeenCalled();
  expect(run.onError).toHaveBeenCalledOnce();
  expect(takeTerminalRun("one-shot-before-start")).toBeUndefined();
  await instance.retire();
});

afterEach(async () => {
  await flush();
});

it("retries failed native retirement instead of retaining its rejected attempt", async () => {
  const { instance, lifecycle, unsubscribe } = runtime("retirement-retry");
  instance.start();
  await flush();
  pty.killPty.mockRejectedValueOnce(new Error("kill unavailable"));
  await expect(instance.retire()).rejects.toThrow("kill unavailable");
  expect(lifecycle).not.toHaveBeenCalledWith("closed");
  await expect(instance.retire()).resolves.toBeUndefined();
  expect(pty.killPty).toHaveBeenCalledTimes(2);
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(lifecycle).toHaveBeenLastCalledWith("closed");
});

it("a replacement retries the old failed retirement and waits for its acknowledgment", async () => {
  const first = runtime("retirement-replacement");
  first.instance.start();
  await flush();
  pty.killPty.mockRejectedValueOnce(new Error("kill unavailable"));
  await expect(first.instance.retire()).rejects.toThrow("kill unavailable");
  const kill = deferred();
  pty.killPty.mockReturnValueOnce(kill.promise);
  const second = runtime("retirement-replacement");
  second.instance.start();
  await flush();
  expect(pty.killPty).toHaveBeenCalledTimes(2);
  expect(pty.spawnPty).toHaveBeenCalledTimes(1);
  expect(second.instance.spawned).toBe(false);
  kill.resolve();
  await flush();
  expect(pty.spawnPty).toHaveBeenCalledTimes(2);
  expect(second.instance.spawned).toBe(true);
  await second.instance.retire();
});

it("a replacement that never spawned cannot erase the failed owner's retirement fence", async () => {
  const first = runtime("retirement-fence");
  first.instance.start();
  await flush();
  pty.killPty.mockRejectedValueOnce(new Error("kill unavailable"));
  await expect(first.instance.retire()).rejects.toThrow("kill unavailable");
  pty.killPty.mockRejectedValueOnce(new Error("still unavailable"));
  const second = runtime("retirement-fence");
  second.instance.start();
  await flush();
  expect(second.onStartFailed).toHaveBeenCalled();
  await second.instance.retire();
  const kill = deferred();
  pty.killPty.mockReturnValueOnce(kill.promise);
  const third = runtime("retirement-fence");
  third.instance.start();
  await flush();
  expect(pty.spawnPty).toHaveBeenCalledTimes(1);
  expect(pty.killPty).toHaveBeenCalledTimes(3);
  kill.resolve();
  await flush();
  expect(third.instance.spawned).toBe(true);
  await third.instance.retire();
});

it("retire during a pending start waits for the start, then kills exactly that PTY once", async () => {
  const spawn = deferred();
  pty.spawnPty.mockReturnValueOnce(spawn.promise);
  const { instance, unsubscribe, lifecycle } = runtime("retire-pending");

  instance.start();
  await flush();
  expect(pty.spawnPty).toHaveBeenCalledOnce();

  let settled = false;
  const retired = instance.retire().then(() => {
    settled = true;
  });
  await flush();
  expect(pty.killPty).not.toHaveBeenCalled();
  expect(settled).toBe(false);

  spawn.resolve();
  await retired;
  expect(pty.killPty).toHaveBeenCalledOnce();
  expect(pty.killPty).toHaveBeenCalledWith("retire-pending");
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(lifecycle).toHaveBeenLastCalledWith("closed");
  expect(instance.spawned).toBe(false);
});

it("retire before anything was spawned does not kill a PTY it never started", async () => {
  const ready = deferred();
  pty.readyPtyBridge.mockReturnValueOnce(ready.promise);
  const { instance } = runtime("retire-before-spawn");

  instance.start();
  await flush();
  const retired = instance.retire();
  ready.resolve();
  await retired;

  expect(pty.spawnPty).not.toHaveBeenCalled();
  expect(pty.killPty).not.toHaveBeenCalled();
});

it("detach releases the view but never kills the process", async () => {
  const { instance, unsubscribe, lifecycle } = runtime("detach-only");

  instance.start();
  await flush();
  expect(instance.spawned).toBe(true);

  instance.detach();
  await flush();
  expect(instance.detached).toBe(true);
  expect(instance.live).toBe(false);
  expect(pty.killPty).not.toHaveBeenCalled();
  expect(unsubscribe).not.toHaveBeenCalled();
  expect(lifecycle).not.toHaveBeenCalledWith("closed");
});

it("calling retire twice kills once and returns the same teardown", async () => {
  const { instance } = runtime("retire-twice");

  instance.start();
  await flush();

  const first = instance.retire();
  const second = instance.retire();
  expect(second).toBe(first);
  await Promise.all([first, second]);
  await instance.retire();

  expect(pty.killPty).toHaveBeenCalledOnce();
  expect(pty.killPty).toHaveBeenCalledWith("retire-twice");
});

it("a second runtime for the same id waits for the first one's stop fence before starting", async () => {
  const kill = deferred();
  const order: string[] = [];
  pty.killPty.mockImplementationOnce(async () => {
    order.push("kill:start");
    await kill.promise;
    order.push("kill:end");
  });
  pty.spawnPty.mockImplementation(async () => {
    order.push("spawn");
  });

  const first = runtime("shared-id");
  first.instance.start();
  await flush();
  expect(pty.spawnPty).toHaveBeenCalledOnce();
  order.length = 0;

  const retired = first.instance.retire();
  const second = runtime("shared-id");
  second.instance.start();
  await flush();

  // The kill is in flight; the replacement has neither subscribed nor spawned.
  expect(order).toEqual(["kill:start"]);
  expect(pty.spawnPty).toHaveBeenCalledOnce();
  expect(pty.subscribePty).toHaveBeenCalledOnce();
  expect(second.onSpawned).not.toHaveBeenCalled();

  kill.resolve();
  await retired;
  await flush();

  expect(order).toEqual(["kill:start", "kill:end", "spawn"]);
  expect(pty.spawnPty).toHaveBeenCalledTimes(2);
  expect(pty.killPty).toHaveBeenCalledOnce();
  expect(second.onSpawned).toHaveBeenCalledOnce();
  expect(second.instance.spawned).toBe(true);

  pty.spawnPty.mockImplementation(async () => {});
  await second.instance.retire();
  expect(pty.killPty).toHaveBeenCalledTimes(2);
});

it("does not hold back a runtime with a different id", async () => {
  const kill = deferred();
  pty.killPty.mockImplementationOnce(() => kill.promise);

  const first = runtime("fence-a");
  first.instance.start();
  await flush();
  const retired = first.instance.retire();

  const other = runtime("fence-b");
  other.instance.start();
  await flush();
  expect(other.onSpawned).toHaveBeenCalledOnce();

  kill.resolve();
  await retired;
  await other.instance.retire();
});

it("localizes the early-detach run error in non-English locales", async () => {
  const previousLanguage = getLanguagePreference();
  await setLanguagePreference("tr");
  try {
    const run = {
      command: "echo never",
      shellKind: "posix" as const,
      onOutput: vi.fn(),
      onExit: vi.fn(),
      onError: vi.fn(),
    };
    queueTerminalRun("one-shot-detach-tr", run);
    const { instance } = runtime("one-shot-detach-tr", false);
    instance.start();
    instance.detach();
    await flush();
    expect(run.onError).toHaveBeenCalledExactlyOnceWith(
      "Komutun tamamlandığı doğrulanmadan terminal bağlantısı kesildi.",
    );
    await instance.retire();
  } finally {
    await setLanguagePreference(previousLanguage);
  }
});
