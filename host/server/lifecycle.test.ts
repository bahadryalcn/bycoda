import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as hostLog from "../diagnostics/logger";
import { BOOT_OPTIONAL_READY_MS } from "./boot-phases";
import { StoreDatabase } from "../store-db";
import {
  armShutdownDeadline,
  createLifecycleRuntime,
  readLifecycleActivity,
  REQUEST_DRAIN_MS,
  shutdownExitCode,
} from "./lifecycle";

vi.mock("../assistant/observations/assistant-observation-producers", () => ({
  installAssistantObservationProducers: async () => undefined,
}));

// Every dependency is an inert callable; individual drains are overridden.
const inert = (): any =>
  new Proxy(() => undefined, {
    get: (_target, key) => (key === "then" || typeof key === "symbol" ? undefined : inert()),
    apply: () => undefined,
  });

const dependenciesWith = (overrides: Record<string, unknown>) => {
  const base: Record<string, unknown> = {
    server: new EventEmitter(),
    closing: false,
    requests: new Map(),
    resumeUpdatedTurns: async () => [],
    ...overrides,
    engine: { store: { db: { outsideScope: (action: () => unknown) => action() } } },
  };
  return new Proxy(base, {
    get: (target, key: string) => (key in target ? target[key] : inert()),
    set: (target, key: string, value) => {
      target[key] = value;
      return true;
    },
  });
};

afterEach(() => vi.useRealTimers());

describe("host shutdown drains", () => {
  it("reports a drain that never settles by name", async () => {
    const stalled = new Promise<void>(() => undefined);
    const runtime = await createLifecycleRuntime(
      dependenciesWith({
        websocket: { close: () => undefined },
        tunnels: { close: () => stalled },
      }) as never,
      () => undefined,
    );
    const closing = runtime.closeResources();
    const outcome = await Promise.race([
      closing.then(() => "closed"),
      new Promise((resolve) => setTimeout(() => resolve("pending"), 50)),
    ]);
    expect(outcome).toBe("pending");
    expect(closing.pendingDrains()).toEqual(["tunnels"]);
  });

  it("stops the decision-model servers on shutdown and names a stalled stop", async () => {
    const stopped = vi.fn(async () => undefined);
    const runtime = await createLifecycleRuntime(
      dependenciesWith({ decisionModels: { close: stopped } }) as never,
      () => undefined,
    );
    await runtime.closeResources();
    expect(stopped).toHaveBeenCalledTimes(1);

    const stalled = await createLifecycleRuntime(
      dependenciesWith({
        decisionModels: { close: () => new Promise<void>(() => undefined) },
      }) as never,
      () => undefined,
    );
    const closing = stalled.closeResources();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closing.pendingDrains()).toEqual(["decisionModels"]);
  });

  it("stops side questions before anything else closes", async () => {
    const order: string[] = [];
    const runtime = await createLifecycleRuntime(
      dependenciesWith({
        sideThreads: { close: () => void order.push("sideThreads") },
        projectsService: { closeCloneJobs: () => void order.push("projectClones") },
        websocket: { close: () => void order.push("websocket") },
        queueDrainer: { close: () => void order.push("queueDrainer") },
      }) as never,
      () => undefined,
    );
    const closing = runtime.closeResources();
    expect(order[0]).toBe("sideThreads");
    await closing;
    expect(order).toHaveLength(4);
    expect(order).toContain("projectClones");
  });

  it("settles with no pending drains when everything closes", async () => {
    const runtime = await createLifecycleRuntime(dependenciesWith({}) as never, () => undefined);
    const closing = runtime.closeResources();
    await closing;
    expect(closing.pendingDrains()).toEqual([]);
  });

  it("waits for Assistant room commands to close on shutdown (#1099)", async () => {
    let finish!: () => void;
    const commandsClosed = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const close = vi.fn(() => commandsClosed);
    const runtime = await createLifecycleRuntime(
      dependenciesWith({ roomFiles: { folders: { close } } }) as never,
      () => undefined,
    );
    const closing = runtime.closeResources();
    try {
      await vi.waitFor(() => expect(closing.pendingDrains()).toEqual(["assistantCommands"]));
      expect(close).toHaveBeenCalledOnce();
    } finally {
      finish();
      await closing;
    }
  });

  it("closes the Tailscale phone listener on shutdown and names a stalled drain (#1511)", async () => {
    const close = vi.fn(async () => undefined);
    const runtime = await createLifecycleRuntime(
      dependenciesWith({ mobileTailnet: { close } }) as never,
      () => undefined,
    );
    await runtime.closeResources();
    expect(close).toHaveBeenCalledTimes(1);

    let finish!: () => void;
    const stalledClose = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const stalled = await createLifecycleRuntime(
      dependenciesWith({ mobileTailnet: { close: () => stalledClose } }) as never,
      () => undefined,
    );
    const closing = stalled.closeResources();
    try {
      await vi.waitFor(() => expect(closing.pendingDrains()).toEqual(["mobileTailnet"]));
    } finally {
      finish();
      await closing;
    }
  });

  it("names failing resource drains in the closeResources rejection", async () => {
    const runtime = await createLifecycleRuntime(
      dependenciesWith({
        devServers: { close: async () => Promise.reject(new Error("dev server timeout")) },
        tunnels: { close: async () => Promise.reject(new Error("tunnel stop failed")) },
      }) as never,
      () => undefined,
    );
    await expect(runtime.closeResources()).rejects.toThrow(
      /Host resources did not all close cleanly \(devServers, tunnels\)/,
    );
  });

  it("stops waiting for a request that ignores the stop, and names it", async () => {
    // The 0.7.100 update on a Mac waited the full 45 s for one unnamed request.
    vi.useFakeTimers();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const runtime = await createLifecycleRuntime(
        dependenciesWith({
          requests: new Map([
            [new Promise<void>(() => undefined), { label: "POST /mcp", startedAt: 0 }],
          ]),
        }) as never,
        () => undefined,
      );
      const closing = runtime.closeResources();
      const outcome = closing.then(
        () => "closed",
        (error: Error) => error.message,
      );
      await vi.advanceTimersByTimeAsync(REQUEST_DRAIN_MS - 1);
      expect(closing.pendingDrains()).toEqual([expect.stringMatching(/^requests \(POST \/mcp /)]);
      await vi.advanceTimersByTimeAsync(1);
      expect(await outcome).toBe("Host resources did not all close cleanly (requests).");
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("POST /mcp"));
      expect(closing.pendingDrains()).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("armShutdownDeadline", () => {
  it("logs the pending steps and exits 1 when the drain never finishes", () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const log = vi.fn();
    armShutdownDeadline(() => ["server resources", "tunnels"], { ms: 45_000, exit, log });
    vi.advanceTimersByTime(44_999);
    expect(exit).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(log).toHaveBeenCalledWith(
      "Host shutdown exceeded 45s; forcing exit. Pending: server resources, tunnels.",
    );
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("honors a caller-supplied exit code so a lifecycle stop does not trigger supervisor restart", () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const log = vi.fn();
    armShutdownDeadline(() => ["server resources", "requests"], {
      ms: 45_000,
      exitCode: shutdownExitCode("lifecycle", true),
      exit,
      log,
    });
    vi.advanceTimersByTime(45_000);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("does nothing once disarmed", () => {
    vi.useFakeTimers();
    const exit = vi.fn();
    const disarm = armShutdownDeadline(() => [], { ms: 10, exit, log: vi.fn() });
    disarm();
    vi.advanceTimersByTime(100);
    expect(exit).not.toHaveBeenCalled();
  });
});

describe("shutdownExitCode", () => {
  it("keeps a requested stop from being restarted by the service supervisor", () => {
    expect(shutdownExitCode("lifecycle", false)).toBe(0);
    // A supervisor restarts any non-zero exit; a failed drain must not undo the stop.
    expect(shutdownExitCode("lifecycle", true)).toBe(0);
  });

  it("exits non-zero after a database worker failure so the supervisor restarts the Host", () => {
    expect(shutdownExitCode("database-failed", false)).toBe(1);
  });

  it("reports a failed drain after a signal", () => {
    expect(shutdownExitCode("SIGTERM", true)).toBe(1);
    expect(shutdownExitCode("SIGINT", true)).toBe(1);
    expect(shutdownExitCode("SIGTERM", false)).toBe(0);
  });
});

describe("host boot recovery", () => {
  it("logs bounded background startup failure fields without the raw message (#424)", async () => {
    const warn = vi.fn();
    const logger = hostLog.createLogger("host.startup");
    const logging = vi.spyOn(hostLog, "createLogger").mockReturnValue({ ...logger, warn });
    const error = Object.assign(new Error("private startup path"), {
      code: "E".repeat(100),
      syscall: "open",
    });
    const server = new EventEmitter();
    const cancelBrowserPrewarm = vi.fn();
    const runtime = await createLifecycleRuntime(
      dependenciesWith({
        server,
        browserRuntime: { schedulePrewarm: () => cancelBrowserPrewarm },
        tunnels: {
          boot: async () => {
            throw error;
          },
          close: async () => undefined,
        },
      }) as never,
      () => undefined,
    );
    try {
      server.emit("listening");
      await runtime.startup;
      server.emit("close");
      expect(cancelBrowserPrewarm).toHaveBeenCalledOnce();
      expect(warn).toHaveBeenCalledWith('Host background startup step "automatic-tunnel" failed.', {
        step: "automatic-tunnel",
        error: "Error",
        code: "E".repeat(64),
        syscall: "open",
        fingerprint: expect.stringMatching(/^[a-f\d]{12}$/),
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain(error.message);
    } finally {
      logging.mockRestore();
      await runtime.closeResources();
    }
  });

  it("does not hold start-up behind a wedged optional service", async () => {
    vi.useFakeTimers();
    const wedged = new Promise<void>(() => undefined);
    const runtime = createLifecycleRuntime(
      dependenciesWith({
        social: { ready: wedged, dispose: () => undefined, stop: () => undefined },
        socialPeers: { ready: Promise.resolve() },
        providerInbox: { ready: wedged },
      }) as never,
      () => undefined,
    );
    let booted = false;
    void runtime.then(() => {
      booted = true;
    });
    await vi.advanceTimersByTimeAsync(BOOT_OPTIONAL_READY_MS - 1);
    expect(booted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(booted).toBe(true);
  });

  it("restores both LAN and Tailscale phone listeners when the server starts listening (#1511)", async () => {
    const server = new EventEmitter();
    const startLan = vi.fn(async () => undefined);
    const startTailnet = vi.fn(async () => undefined);
    const runtime = await createLifecycleRuntime(
      dependenciesWith({
        server,
        browserRuntime: { schedulePrewarm: () => () => undefined },
        mobileLan: { start: startLan, close: async () => undefined },
        mobileTailnet: { start: startTailnet, close: async () => undefined },
      }) as never,
      () => undefined,
    );
    try {
      server.emit("listening");
      await runtime.startup;
      expect(startLan).toHaveBeenCalledTimes(1);
      expect(startTailnet).toHaveBeenCalledTimes(1);
    } finally {
      await runtime.closeResources();
    }
  });
});

describe("lifecycle activity", () => {
  it("answers while a writer scope holds the database queue", async () => {
    // The update dialog said "Machine activity could not be checked" while the queue was busy.
    const directory = mkdtempSync(join(tmpdir(), "bycoda-lifecycle-activity-"));
    const database = new StoreDatabase(
      join(directory, "host.db"),
      new URL("../store-worker.mjs", import.meta.url),
    );
    try {
      await database.scope(async () => {
        await database.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000");
        // Checkpoint writes update `session_state` only, so `sessions` can still say idle.
        // Reading `sessions` also walked every snapshot's overflow pages on each probe.
        await database.exec(
          `CREATE TABLE sessions (id TEXT, snapshot TEXT, status TEXT, shell_running INTEGER, summary TEXT, updated_at INTEGER);
           CREATE TABLE session_state (id TEXT, status TEXT, shell_running INTEGER, summary TEXT, updated_at INTEGER);
           CREATE TABLE automation_runs (value TEXT);
           INSERT INTO sessions VALUES ('s1', 'x', 'idle', 0, '{"title":"Build"}', 1), ('s2', 'x', 'idle', 0, NULL, 1);
           INSERT INTO session_state VALUES ('s1', 'running', 0, '{"title":"Build"}', 2), ('s2', 'idle', 1, NULL, 1);`,
        );
      });
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const writer = database.scope(async () => {
        entered.resolve();
        await release.promise;
      });
      await entered.promise;
      const read = await readLifecycleActivity(database, true);
      expect(read?.activity).toEqual({ sessions: 1, shells: 1, automations: 0 });
      expect(read?.runningSessions).toEqual([{ id: "s1", title: "Build" }]);
      release.resolve();
      await writer;
    } finally {
      await database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports an unreadable database as unknown, never idle", async () => {
    const database = {
      outsideScope: (work: () => unknown) => work(),
      readScope: async () => {
        throw new Error("database unavailable");
      },
    };
    expect(await readLifecycleActivity(database as never, false)).toBeUndefined();
  });
});
