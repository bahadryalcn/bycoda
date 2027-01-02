import { EventEmitter } from "node:events";
import { tracingChannel } from "node:diagnostics_channel";
import { closeSpawnWorker } from "../execution/spawn-worker";
import { PassThrough } from "node:stream";
import { spawn, type ChildProcess } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DevProcess,
  DevProcessIdentity,
  DevServer,
  DevServerEndpoint,
  DevServerScan,
  DevServerStartResult,
  DevServerStop,
} from "../../src/features/host-tools/devServerTypes";
import { validateConversationTool } from "../conversation/conversation-tools";
import { DevServerDiscovery } from "./dev-server-discovery";
import {
  DevServersService,
  devServerDescendants,
  devServerProject,
  type DevServerProcessDiscovery,
  type DevServersOptions,
} from "./dev-servers";
import { RuntimeLogsService } from "../execution/runtime-logs";

const root: DevProcess = {
  pid: 101,
  startedAt: "birth-101",
  parentPid: 90,
  name: "node",
  cwd: process.cwd(),
  command: "node server.js",
};
const endpoint = (port: number): DevServerEndpoint => ({
  address: "127.0.0.1",
  port,
  url: `http://127.0.0.1:${port}`,
});
const projects = [{ id: "project", name: "Project", path: process.cwd() }];

class Discovery implements DevServerProcessDiscovery {
  live = new Map<number, DevProcess>([[root.pid, { ...root }]]);
  ports = new Map<number, DevServerEndpoint[]>([[root.pid, [endpoint(3101), endpoint(3102)]]]);
  stubborn = false;
  listeners = vi.fn(async () =>
    [...this.live.values()]
      .filter((process) => this.ports.has(process.pid))
      .map((process) => ({ process: { ...process }, endpoints: this.ports.get(process.pid)! })),
  );
  processes = vi.fn(async () => [...this.live.values()].map((process) => ({ ...process })));
  identity = vi.fn(async (pid: number) => this.live.get(pid));
  signal = vi.fn(async (identity: DevProcessIdentity, force: boolean) => {
    const live = this.live.get(identity.pid);
    if (live && live.startedAt !== identity.startedAt) throw new Error("PID reused");
    if (force || !this.stubborn) this.live.delete(identity.pid);
  });
  terminateTree?: DevServerProcessDiscovery["terminateTree"];
  consoleMembers?: DevServerProcessDiscovery["consoleMembers"];
}

function fixture(options: Partial<DevServersOptions> = {}) {
  const discovery = new Discovery();
  const children: ChildProcess[] = [];
  const spawnProcess = vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      pid: root.pid,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess;
    children.push(child);
    return child;
  });
  const service = new DevServersService({
    discovery,
    spawnProcess: spawnProcess as unknown as typeof spawn,
    shellProfile: null,
    graceMs: 0,
    startSettleMs: 0,
    cacheMs: 1000,
    ...options,
  });
  const list = async () => (await service.handle("devServers.list", {}, projects)) as DevServerScan;
  const selected = async () => (await list()).servers[0];
  const target = (server: DevServer, tree = false) => ({
    id: server.id,
    identity: server.process,
    tree,
  });
  return { discovery, children, spawnProcess, service, list, selected, target };
}

it("drains only owned exact process identities on close and rejects new starts", async () => {
  const f = fixture();
  const external: DevProcess = { ...root, pid: 202, startedAt: "external-birth", parentPid: 1 };
  f.discovery.live.set(external.pid, external);
  const started = (await f.service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  )) as DevServerStartResult;
  expect(started.server?.process?.pid).toBe(root.pid);
  f.discovery.signal.mockImplementation(async (identity) => {
    f.discovery.live.delete(identity.pid);
    f.children[0].emit("exit", 0, null);
  });
  await f.service.close();
  expect(f.discovery.signal).toHaveBeenCalledWith(
    expect.objectContaining({ pid: root.pid, startedAt: root.startedAt }),
    false,
  );
  expect(f.discovery.live.has(external.pid)).toBe(true);
  await expect(
    f.service.handle(
      "devServers.start",
      { command: "node server.js", projectId: "project" },
      projects,
    ),
  ).rejects.toThrow("closing");
});

it.runIf(process.platform === "win32")(
  "discovers the worker-launched shell by PID without blocking Host",
  async () => {
    const discovery = new Discovery();
    discovery.identity.mockImplementation(async (pid) => ({ ...root, pid }));
    const { service } = fixture({ discovery, spawnProcess: undefined });
    const starts = tracingChannel("child_process.spawn").start;
    const direct = vi.fn();
    starts.subscribe(direct);
    try {
      const result = (await service.handle(
        "devServers.start",
        { command: "Write-Output ready", projectId: "project" },
        projects,
      )) as DevServerStartResult;
      expect(result.server?.process?.pid).toBeGreaterThan(0);
      expect(direct).not.toHaveBeenCalled();
      await vi.waitFor(
        async () => {
          const logs = await service.handle("devServers.logs", { id: result.server!.id }, projects);
          expect(logs).toMatchObject({ output: expect.stringContaining("ready") });
        },
        { timeout: 10_000 },
      );
    } finally {
      starts.unsubscribe(direct);
      await closeSpawnWorker();
    }
  },
);

// `npm run dev` in Git Bash: the process between the shell and the server is gone.
it("counts a server on the shell's console as its own after its parent is gone", async () => {
  const f = fixture();
  const orphan = { pid: 303, parentPid: 302, startedAt: "orphan", name: "node" };
  f.discovery.live.set(orphan.pid, orphan);
  f.discovery.ports = new Map([[orphan.pid, [endpoint(3103)]]]);
  f.discovery.consoleMembers = vi.fn(async () => [
    { pid: orphan.pid, startedAt: orphan.startedAt },
    { pid: 404, startedAt: "not in the scan" },
  ]);
  await f.service.handle(
    "devServers.start",
    { command: "npm run dev", projectId: "project" },
    projects,
  );
  const { servers } = await f.list();
  expect(servers).toHaveLength(1);
  expect(servers[0]).toMatchObject({ managed: true, state: "running" });
  expect(servers[0].endpoints.map(({ port }) => port)).toEqual([3103]);
  expect(f.discovery.consoleMembers).toHaveBeenCalledWith({
    pid: root.pid,
    startedAt: root.startedAt,
  });
  await f.service.handle("devServers.stop", { id: servers[0].id }, projects);
  expect(f.discovery.live.size).toBe(0);

  // No answer from the helper leaves the server to its parent links.
  const g = fixture();
  g.discovery.consoleMembers = vi.fn(async () => Promise.reject(new Error("no helper")));
  await g.service.handle(
    "devServers.start",
    { command: "npm run dev", projectId: "project" },
    projects,
  );
  expect((await g.list()).servers[0]).toMatchObject({ managed: true, state: "running" });
});

it("drains independently owned children across projects", async () => {
  const f = fixture();
  const first = { ...root, pid: 211, startedAt: "one" };
  const second = { ...root, pid: 212, startedAt: "two", cwd: process.cwd() };
  f.discovery.live.clear();
  f.discovery.live.set(first.pid, first);
  f.discovery.live.set(second.pid, second);
  let next = first.pid;
  f.spawnProcess.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), {
      pid: next++,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess;
    f.children.push(child);
    return child;
  });
  const twoProjects = [...projects, { id: "other", name: "Other", path: process.cwd() }];
  await f.service.handle(
    "devServers.start",
    { command: "first", projectId: "project" },
    twoProjects,
  );
  await f.service.handle(
    "devServers.start",
    { command: "second", projectId: "other" },
    twoProjects,
  );
  f.discovery.signal.mockImplementation(async (identity) => {
    f.discovery.live.delete(identity.pid);
    f.children.find((child) => child.pid === identity.pid)?.emit("exit", 0, null);
  });
  await f.service.close();
  expect(f.discovery.signal.mock.calls.map(([identity]) => identity.pid).sort()).toEqual([
    211, 212,
  ]);
});

it("retains unknown shutdown when original child exit is not observed", async () => {
  const f = fixture();
  await f.service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  );
  await expect(f.service.close()).rejects.toThrow("not fully verified");
  const result = await f.list().catch(() => undefined);
  expect(result).toBeUndefined();
});

it("never signals a reused owned PID during shutdown", async () => {
  const f = fixture();
  await f.service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  );
  f.discovery.live.set(root.pid, { ...root, startedAt: "replacement" });
  f.children[0].emit("exit", 0, null);
  await expect(f.service.close()).rejects.toThrow("not fully verified");
  expect(f.discovery.signal).not.toHaveBeenCalled();
  expect(f.discovery.live.get(root.pid)?.startedAt).toBe("replacement");
});

it("bounds a pending admission and refuses a late spawn after shutdown begins", async () => {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const entered = vi.fn();
  const f = fixture({
    closeTimeoutMs: 20,
    startActivity: async () => {
      entered();
      await gate;
      return async () => {};
    },
  });
  const start = f.service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  );
  await vi.waitFor(() => expect(entered).toHaveBeenCalled());
  await expect(f.service.close()).rejects.toThrow("not fully verified");
  resume();
  await expect(start).rejects.toThrow("closing");
  expect(f.spawnProcess).not.toHaveBeenCalled();
});

it("uses the retained guardian retirement proof without signalling discovered PIDs", async () => {
  const f = fixture();
  const child = Object.assign(new EventEmitter(), {
    pid: root.pid,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    retirementVerified: false,
    started: Promise.resolve(),
    stop: vi.fn(async () => {
      child.retirementVerified = true;
      child.emit("close", 0, null);
    }),
  });
  const dispose = vi.fn(async () => {});
  const prepared = { spawn: vi.fn(() => child), dispose };
  const service = new DevServersService({
    discovery: f.discovery,
    spawnProcess: f.spawnProcess as unknown as typeof spawn,
    shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
    graceMs: 0,
    prepareGuardian: async () => prepared as never,
  });
  await service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  );
  await service.close();
  expect(child.stop).toHaveBeenCalledOnce();
  expect(f.discovery.signal).not.toHaveBeenCalled();
  expect(f.spawnProcess).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
});

it("retains unknown guardian retirement without falling back to PID signals", async () => {
  const f = fixture();
  const child = Object.assign(new EventEmitter(), {
    pid: root.pid,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    retirementVerified: false,
    started: Promise.resolve(),
    stop: vi.fn(async () => {
      throw new Error("unknown");
    }),
  });
  const service = new DevServersService({
    discovery: f.discovery,
    spawnProcess: f.spawnProcess as unknown as typeof spawn,
    shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
    graceMs: 0,
    prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
  });
  await service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  );
  await expect(service.close()).rejects.toThrow("not fully verified");
  expect(f.discovery.signal).not.toHaveBeenCalled();
});

it("retains workspace port and activity ownership when guardian admission is unknown", async () => {
  const f = fixture();
  const release = vi.fn(async () => {});
  const started = Promise.reject(new Error("unknown admission"));
  void started.catch(() => {});
  const child = Object.assign(new EventEmitter(), {
    pid: undefined,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    retirementVerified: false,
    started,
    stop: vi.fn(async () => {
      throw new Error("unknown retirement");
    }),
  });
  const service = new DevServersService({
    discovery: f.discovery,
    spawnProcess: f.spawnProcess as unknown as typeof spawn,
    shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
    startActivity: async () => release,
    prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
  });
  const result = await service.startWorkspace(
    {
      workspaceId: "workspace",
      runId: "run",
      kinds: ["vite"],
      command: "node server.js",
      cwd: process.cwd(),
      projectId: "project",
    },
    projects,
  );
  expect(result.result.server).toMatchObject({
    state: "error",
    error: expect.stringContaining("outcome is unknown"),
  });
  expect(await service.portLeases.list("workspace")).toHaveLength(1);
  expect(release).not.toHaveBeenCalled();
  await expect(service.close()).rejects.toThrow("not fully verified");
  expect(await service.portLeases.list("workspace")).toHaveLength(1);
});

it("uses guardian retirement for an explicitly stopped managed server", async () => {
  const f = fixture();
  const child = Object.assign(new EventEmitter(), {
    pid: root.pid,
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null,
    signalCode: null,
    retirementVerified: false,
    started: Promise.resolve(),
    stop: vi.fn(async () => {
      child.retirementVerified = true;
      child.emit("close", 0, null);
    }),
  });
  const service = new DevServersService({
    discovery: f.discovery,
    spawnProcess: f.spawnProcess as unknown as typeof spawn,
    shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
    prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
  });
  const started = (await service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project" },
    projects,
  )) as DevServerStartResult;
  expect(
    await service.handle("devServers.stop", { id: started.server!.id }, projects),
  ).toMatchObject({ state: "stopped", requiresForce: false });
  expect(child.stop).toHaveBeenCalledOnce();
  expect(f.discovery.signal).not.toHaveBeenCalled();
});

it("rejects reserved workspace starts before spawning and releases attempted port allocations", async () => {
  const startActivity = vi.fn(async () => {
    throw new Error("Workspace reservation is active");
  });
  const { service, spawnProcess } = fixture({ startActivity });
  await expect(
    service.handle(
      "devServers.start",
      {
        command: "pnpm dev",
        projectId: "project",
      },
      projects,
    ),
  ).rejects.toThrow("Workspace reservation is active");
  await expect(
    service.startWorkspace(
      {
        workspaceId: "reserved",
        runId: "blocked",
        kinds: ["vite", "hmr"],
        command: "pnpm dev",
        cwd: process.cwd(),
      },
      projects,
    ),
  ).rejects.toThrow("Workspace reservation is active");
  expect(startActivity).toHaveBeenCalledTimes(2);
  expect(spawnProcess).not.toHaveBeenCalled();
  expect(await service.portLeases.list("reserved")).toEqual([]);
});

it("releases dev-server admission after a spawn failure", async () => {
  const release = vi.fn(async () => {});
  const { service, spawnProcess } = fixture({ startActivity: async () => release });
  spawnProcess.mockImplementation(() => {
    throw new Error("spawn unavailable");
  });
  await expect(
    service.handle(
      "devServers.start",
      {
        command: "pnpm dev",
        projectId: "project",
      },
      projects,
    ),
  ).rejects.toThrow("spawn unavailable");
  expect(release).toHaveBeenCalledTimes(1);
});

it("passes workspace port identities to its owned command, retains leases until verified stop, and reacquires on restart", async () => {
  const { service, discovery, spawnProcess } = fixture();
  let nextPid = 201;
  spawnProcess.mockImplementation((...arguments_: unknown[]) => {
    const options = arguments_[2] as { env: NodeJS.ProcessEnv };
    const pid = nextPid++;
    discovery.live.set(pid, { ...root, pid, startedAt: `lease-${pid}` });
    discovery.ports.set(pid, [endpoint(Number(options.env.BYCODA_VITE_PORT))]);
    return Object.assign(new EventEmitter(), {
      pid,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess;
  });
  const first = await service.startWorkspace(
    {
      workspaceId: "workspace",
      runId: "one",
      kinds: ["vite", "hmr", "host", "cdp"],
      command: "pnpm dev",
      cwd: process.cwd(),
    },
    projects,
  );
  expect(first.result.server).toMatchObject({ state: "running", process: { pid: 201 } });
  const invocation = (spawnProcess.mock.calls as unknown as unknown[][])[0];
  expect(invocation[2]).toMatchObject({
    env: {
      BYCODA_VITE_PORT: String(first.lease.ports.vite),
      BYCODA_HMR_PORT: String(first.lease.ports.hmr),
      BYCODA_DEV_HOST_PORT: String(first.lease.ports.host),
      BYCODA_WEBVIEW_DEBUG_PORT: String(first.lease.ports.cdp),
    },
  });
  expect(await service.portLeases.list("workspace")).toHaveLength(1);
  const restarted = (await service.handle(
    "devServers.restart",
    { id: first.result.server!.id },
    projects,
  )) as DevServerStartResult;
  expect(restarted.server).toMatchObject({ state: "running", process: { pid: 202 } });
  const active = await service.portLeases.list("workspace");
  expect(active).toHaveLength(1);
  expect(active[0].id).not.toBe(first.lease.id);
  await service.handle("devServers.stop", { id: restarted.server!.id }, projects);
  expect(await service.portLeases.list("workspace")).toEqual([]);
  expect(discovery.live.has(root.pid)).toBe(true);
});

it("rejects a changed reviewed process tree or port set before signalling", async () => {
  const test = fixture();
  const server = await test.selected();
  const target = test.target(server, true);
  const review = (await test.service.handle("devServers.details", target, projects)) as {
    expectedImpact: string;
  };
  test.discovery.ports.set(root.pid, [endpoint(3999)]);
  await expect(
    test.service.handle(
      "devServers.kill",
      { ...target, expectedImpact: review.expectedImpact },
      projects,
    ),
  ).rejects.toThrow("reviewed process tree or ports changed");
  expect(test.discovery.signal).not.toHaveBeenCalled();
  const fresh = (await test.service.handle("devServers.details", target, projects)) as {
    expectedImpact: string;
  };
  await test.service.handle(
    "devServers.kill",
    { ...target, expectedImpact: fresh.expectedImpact },
    projects,
  );
  expect(test.discovery.signal).toHaveBeenCalledOnce();
});

it("rejects an unreviewed child process before force signalling", async () => {
  const test = fixture();
  const server = await test.selected();
  const target = test.target(server, true);
  const review = (await test.service.handle("devServers.details", target, projects)) as {
    expectedImpact: string;
  };
  test.discovery.live.set(202, {
    pid: 202,
    parentPid: root.pid,
    startedAt: "new-child",
    name: "worker",
  });
  await expect(
    test.service.handle(
      "devServers.kill",
      { ...target, expectedImpact: review.expectedImpact },
      projects,
    ),
  ).rejects.toThrow("reviewed process tree or ports changed");
  expect(test.discovery.signal).not.toHaveBeenCalled();
});

describe("host dev server management", () => {
  it("associates dot-prefixed children without accepting parent or sibling paths", () => {
    for (const [base, child, sibling] of [
      ["C:\\work\\app", "C:\\work\\app\\..preview", "C:\\work\\app-other"],
      ["/work/app", "/work/app/..preview", "/work/app-other"],
    ]) {
      const project = { id: "p", path: base };
      expect(devServerProject(child, [project])).toBe(project);
      expect(devServerProject(sibling, [project])).toBeUndefined();
      expect(devServerProject(`${base}/..`, [project])).toBeUndefined();
    }
  });
  it("groups ports by process birth, associates only cwd, and marks uncertain projects", async () => {
    const { discovery, list } = fixture();
    discovery.live.set(102, {
      pid: 102,
      startedAt: "birth-102",
      name: "node",
      command: `node ${process.cwd()}/other.js`,
    });
    discovery.ports.set(102, [endpoint(3200)]);
    const scan = await list();
    expect(scan.status).toBe("ok");
    expect(scan.servers).toHaveLength(2);
    expect(scan.servers[0]).toMatchObject({
      association: "cwd",
      projectId: "project",
      logsAvailable: false,
      managed: false,
    });
    expect(scan.servers[0].endpoints.map((entry) => entry.port)).toEqual([3101, 3102]);
    expect(scan.servers[1]).toMatchObject({ association: "uncertain" });
    expect(scan.servers[1].projectId).toBeUndefined();
    expect(
      devServerProject("C:\\work\\application", [
        { id: "wrong", name: "Wrong", path: "C:\\work\\app" },
      ]),
    ).toBeUndefined();
    expect(
      devServerProject("C:\\WORK\\app\\nested", [
        { id: "right", name: "Right", path: "c:\\work\\app" },
      ])?.id,
    ).toBe("right");
  });

  it("attributes external listeners spawned under a Host provider child to its session and project, guarding against PID reuse", async () => {
    const { discovery } = fixture();
    discovery.live.clear();
    discovery.ports.clear();
    discovery.live.set(500, {
      pid: 500,
      startedAt: "1000",
      name: "claude.exe",
      command: "claude",
    });
    discovery.live.set(501, {
      pid: 501,
      parentPid: 500,
      startedAt: "1010",
      name: "bash.exe",
      command: "bash -c next dev -p 3017",
    });
    discovery.live.set(502, {
      pid: 502,
      parentPid: 501,
      startedAt: "1020",
      name: "node.exe",
      command: "node start-server.js",
    });
    discovery.ports.set(502, [endpoint(3017)]);
    // Reused PID: older child pointing to a younger parent must not be attributed to the session.
    discovery.live.set(600, {
      pid: 600,
      parentPid: 500,
      startedAt: "900",
      name: "node.exe",
      command: "node unrelated.js",
    });
    discovery.ports.set(600, [endpoint(3099)]);
    const service = new DevServersService({
      discovery,
      sessionOwners: async () =>
        new Map([
          [
            500,
            {
              sessionId: "sess-clinic",
              sessionTitle: "HealthSurveyEntryCard",
              projectId: "project",
              projectName: "Demo",
              cwd: process.cwd(),
            },
          ],
        ]),
    });
    const scan = await service.list(projects, true);
    expect(scan.status).toBe("ok");
    const owned = scan.servers.find((item) => item.process?.pid === 502);
    const spoofed = scan.servers.find((item) => item.process?.pid === 600);
    expect(owned).toMatchObject({
      association: "session",
      sessionId: "sess-clinic",
      sessionTitle: "HealthSurveyEntryCard",
      projectId: "project",
      projectName: "Project",
      cwd: process.cwd(),
    });
    expect(spoofed).toMatchObject({ association: "uncertain" });
    expect(spoofed?.sessionId).toBeUndefined();
    expect(spoofed?.projectId).toBeUndefined();
  });

  it("distinguishes an empty scan from a failed scan and bounds/cache-coalesces discovery", async () => {
    const { discovery, service } = fixture();
    discovery.live.clear();
    const [first, second] = await Promise.all([service.list(projects), service.list(projects)]);
    expect(first).toMatchObject({ status: "ok", servers: [] });
    expect(second).toEqual(first);
    await service.list(projects);
    expect(discovery.listeners).toHaveBeenCalledTimes(1);
    discovery.listeners.mockRejectedValueOnce(new Error("Access denied"));
    expect(await service.list(projects, true)).toMatchObject({
      status: "error",
      error: "Access denied",
      servers: [],
    });
    const hanging = new DevServersService({
      discovery: {
        ...discovery,
        listeners: () => new Promise(() => {}),
        processes: discovery.processes,
        identity: discovery.identity,
        signal: discovery.signal,
      },
      scanTimeoutMs: 5,
    });
    expect(await hanging.list(projects)).toMatchObject({
      status: "error",
      error: "Dev server discovery timed out.",
    });
  });

  it("requires the observed external identity and refuses a reused PID", async () => {
    const { discovery, selected, target, service } = fixture();
    const server = await selected();
    await expect(service.handle("devServers.stop", { id: server.id }, projects)).rejects.toThrow(
      "identity",
    );
    discovery.live.set(root.pid, { ...root, startedAt: "new-owner" });
    await expect(service.handle("devServers.kill", target(server), projects)).rejects.toThrow(
      "different process",
    );
    expect(discovery.signal).not.toHaveBeenCalled();
  });

  it("times out queued operations and releases the slot without corrupting concurrency", async () => {
    const discovery = new Discovery();
    let finish!: (value: { process: DevProcess; endpoints: DevServerEndpoint[] }[]) => void;
    discovery.listeners.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const service = new DevServersService({ discovery, maxConcurrent: 1, queueTimeoutMs: 5 });
    const first = service.handle("devServers.list", {}, projects);
    await expect(service.handle("devServers.logs", { id: "none" }, projects)).rejects.toThrow(
      "operation slot",
    );
    finish([]);
    await first;
    expect(await service.handle("devServers.logs", { id: "none" }, projects)).toEqual({
      available: false,
      output: "",
    });
  });

  it("revalidates each identity immediately before signalling it", async () => {
    const { discovery, selected, target, service } = fixture();
    const server = await selected();
    discovery.identity.mockResolvedValueOnce({ ...root, startedAt: "reused-after-snapshot" });
    await expect(service.handle("devServers.kill", target(server), projects)).rejects.toThrow(
      "not signalled",
    );
    expect(discovery.signal).not.toHaveBeenCalled();
  });

  it("tries graceful shutdown first, keeps surviving processes, and forces only on an explicit request", async () => {
    const { discovery, selected, target, service } = fixture();
    discovery.stubborn = true;
    const server = await selected();
    expect(await service.handle("devServers.stop", target(server), projects)).toMatchObject({
      state: "running",
      requiresForce: true,
      affectedPorts: [3101, 3102],
    });
    expect(discovery.signal.mock.calls.map((call) => call[1])).toEqual([false]);
    expect(await service.handle("devServers.kill", target(server), projects)).toMatchObject({
      state: "stopped",
      requiresForce: false,
    });
    expect(discovery.signal.mock.calls.map((call) => call[1])).toEqual([false, true]);
    expect(await service.list(projects)).toMatchObject({ status: "ok", servers: [] });
  });

  it("shows descendant ports and stops only the selected tree without closing its shared terminal or siblings", async () => {
    const { discovery, selected, target, service } = fixture();
    discovery.live.set(90, { pid: 90, startedAt: "terminal", name: "pwsh" });
    discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
    discovery.live.set(103, { pid: 103, startedAt: "grandchild", parentPid: 102, name: "node" });
    discovery.live.set(104, { pid: 104, startedAt: "sibling", parentPid: 90, name: "node" });
    discovery.ports.set(102, [endpoint(3201)]);
    discovery.ports.set(103, [endpoint(3202)]);
    discovery.ports.set(104, [endpoint(3300)]);
    const server = await selected();
    expect(
      await service.handle("devServers.details", target(server, true), projects),
    ).toMatchObject({ affectedPorts: [3101, 3102, 3201, 3202] });
    expect(await service.handle("devServers.kill", target(server, true), projects)).toMatchObject({
      affectedPorts: [3101, 3102, 3201, 3202],
      state: "stopped",
    });
    expect(discovery.signal.mock.calls.map((call) => call[0].pid)).toEqual([103, 102, 101]);
    expect([...discovery.live.keys()]).toEqual([90, 104]);
  });

  it("keeps descendants when the external user selects a single process", async () => {
    const { discovery, selected, target, service } = fixture();
    discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
    discovery.ports.set(102, [endpoint(3201)]);
    const server = await selected();
    await service.handle("devServers.kill", target(server), projects);
    expect([...discovery.live.keys()]).toEqual([102]);
  });

  it("excludes stale Windows parent PIDs referring to a younger reused parent", () => {
    const parent = { ...root, startedAt: "2000000000000000" };
    const older = {
      pid: 102,
      parentPid: parent.pid,
      startedAt: "1000000000000000",
      name: "unrelated-old-child",
    };
    const younger = {
      pid: 103,
      parentPid: parent.pid,
      startedAt: "3000000000000000",
      name: "actual-child",
    };
    expect(devServerDescendants(parent, [older, younger])).toEqual([younger]);
  });

  it("returns fresh listening endpoints from details instead of old observed URLs", async () => {
    const { discovery, selected, target, service } = fixture();
    const server = await selected();
    discovery.ports.delete(root.pid);
    expect(await service.handle("devServers.details", target(server), projects)).toMatchObject({
      server: { endpoints: [] },
      affectedPorts: [],
    });
  });

  it("protects the host and its terminal ancestors", async () => {
    const { discovery, service } = fixture();
    const host = { ...root, pid: process.pid, startedAt: "host" };
    discovery.live.set(process.pid, host);
    discovery.ports.set(process.pid, [endpoint(3400)]);
    const server = (await service.list(projects)).servers.find(
      (entry) => entry.process?.pid === process.pid,
    )!;
    await expect(
      service.handle("devServers.kill", { id: server.id, identity: host }, projects),
    ).rejects.toThrow("host process");
    expect(discovery.signal).not.toHaveBeenCalled();
  });

  it("refuses an unverified tree member before signalling any of its siblings", async () => {
    const { discovery, selected, target, service } = fixture();
    discovery.live.set(102, {
      pid: 102,
      parentPid: root.pid,
      startedAt: "",
      name: "unverified-child",
    });
    discovery.live.set(103, {
      pid: 103,
      parentPid: root.pid,
      startedAt: "verified-child",
      name: "node",
    });
    const server = await selected();
    await expect(service.handle("devServers.kill", target(server, true), projects)).rejects.toThrow(
      "no process was signalled",
    );
    expect(discovery.signal).not.toHaveBeenCalled();
  });

  it("never guesses an external restart command or working directory", async () => {
    const { discovery, selected, target, service, spawnProcess } = fixture();
    const server = await selected();
    await expect(service.handle("devServers.restart", target(server), projects)).rejects.toThrow(
      "explicit command and working directory",
    );
    await expect(
      service.handle("devServers.restart", { ...target(server), command: "npm run dev" }, projects),
    ).rejects.toThrow("explicit command and working directory");
    expect(discovery.signal).not.toHaveBeenCalled();
    expect(spawnProcess).not.toHaveBeenCalled();
    expect(await service.handle("devServers.logs", target(server), projects)).toEqual({
      available: false,
      output: "",
    });
  });

  it("validates an external replacement directory before stopping its process", async () => {
    const { discovery, selected, target, service, spawnProcess } = fixture();
    const server = await selected();
    await expect(
      service.handle(
        "devServers.restart",
        {
          ...target(server),
          command: "npm run dev",
          cwd: `${process.cwd()}/missing-dev-server-test-directory`,
        },
        projects,
      ),
    ).rejects.toThrow("does not exist");
    expect(discovery.signal).not.toHaveBeenCalled();
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("shows the current process on expected-port collisions and rejects invalid ports before spawning", async () => {
    const { service, spawnProcess } = fixture();
    for (const expectedPort of [0, 65536, 1.5, "3000", null]) {
      await expect(
        service.handle(
          "devServers.start",
          { command: "npm run dev", projectId: "project", expectedPort },
          projects,
        ),
      ).rejects.toThrow("Expected port");
    }
    expect(
      await service.handle(
        "devServers.start",
        { command: "npm run dev", projectId: "project", expectedPort: 3101 },
        projects,
      ),
    ).toMatchObject({ conflict: { port: 3101, servers: [{ process: { pid: 101 } }] } });
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("starts on a free port while the full process scan hangs", async () => {
    const { service, discovery, spawnProcess } = fixture({ startScanMs: 20 });
    Object.assign(discovery, { listeningPorts: async () => new Set([3101]) });
    discovery.processes.mockImplementation(() => new Promise(() => {}));
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project", expectedPort: 4173 },
      projects,
    )) as DevServerStartResult;
    expect(started).toMatchObject({ server: { state: "starting", process: { pid: 101 } } });
    expect(started.conflict).toBeUndefined();
    expect(spawnProcess).toHaveBeenCalledOnce();
  });

  it("answers with the address once the free port opens, before the slow scan ends", async () => {
    const { service, discovery, spawnProcess } = fixture({
      startScanMs: 60_000,
      startSettleMs: 5_000,
    });
    Object.assign(discovery, {
      listeningPorts: async () => new Set(spawnProcess.mock.calls.length ? [4173] : []),
    });
    discovery.processes.mockImplementation(() => new Promise(() => {}));
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project", expectedPort: 4173 },
      projects,
    )) as DevServerStartResult;
    expect(started.server).toMatchObject({
      state: "running",
      endpoints: [{ port: 4173, url: "http://localhost:4173" }],
    });
  });

  it("does not start on a taken port when the scan cannot name its owner", async () => {
    const { service, discovery, spawnProcess } = fixture();
    Object.assign(discovery, { listeningPorts: async () => new Set([3101]) });
    discovery.processes.mockRejectedValue(new Error("Process discovery timed out"));
    await expect(
      service.handle(
        "devServers.start",
        { command: "npm run dev", projectId: "project", expectedPort: 3101 },
        projects,
      ),
    ).rejects.toThrow("Port 3101 is already in use. Process discovery timed out");
    expect(spawnProcess).not.toHaveBeenCalled();
  });

  it("surfaces a port conflict that appears between preflight discovery and spawning", async () => {
    const { service, discovery, spawnProcess } = fixture();
    discovery.listeners.mockResolvedValueOnce([]);
    spawnProcess.mockImplementation(() => {
      discovery.live.set(105, { ...root, pid: 105, startedAt: "new-managed" });
      return Object.assign(new EventEmitter(), {
        pid: 105,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      }) as unknown as ChildProcess;
    });
    expect(
      await service.handle(
        "devServers.start",
        { command: "npm run dev", projectId: "project", expectedPort: 3101 },
        projects,
      ),
    ).toMatchObject({ conflict: { port: 3101, servers: [{ process: { pid: 101 } }] } });
  });

  it("owns a hidden dedicated command, bounded logs, lifecycle, and a safe managed restart", async () => {
    const { service, discovery, children, spawnProcess } = fixture();
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", name: "Dev", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    expect(started.server).toMatchObject({
      state: "running",
      managed: true,
      logsAvailable: true,
      projectId: "project",
    });
    expect(spawnProcess.mock.calls[0]).toBeDefined();
    const options = (spawnProcess.mock.calls as unknown as unknown[][])[0][2];
    expect(options).toMatchObject({
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    children[0].stdout!.emit("data", Buffer.from("x".repeat(300_000)));
    children[0].stderr!.emit("data", Buffer.from("tail-error"));
    const logs = (await service.handle(
      "devServers.logs",
      { id: started.server!.id },
      projects,
    )) as { available: boolean; output: string };
    expect(logs.available).toBe(true);
    expect(logs.output.length).toBe(256 * 1024);
    expect(logs.output.endsWith("tail-error")).toBe(true);
    expect((await service.list(projects, true)).servers).toMatchObject([
      { managed: true, state: "running", endpoints: [endpoint(3101), endpoint(3102)] },
    ]);
    // The Host owns this process, so a restart ends it by force when it ignores the request.
    discovery.stubborn = true;
    await service.handle("devServers.restart", { id: started.server!.id }, projects);
    expect(discovery.signal.mock.calls.map((call) => call[1])).toEqual([false, true]);
    expect(spawnProcess).toHaveBeenCalledTimes(2);
  });

  it("uses an explicit managed restart command while retaining the original project directory", async () => {
    const { service, discovery, spawnProcess } = fixture();
    const started = (await service.handle(
      "devServers.start",
      { command: "pnpm dev --old-option", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    spawnProcess.mockImplementation(() => {
      discovery.live.set(105, { ...root, pid: 105, startedAt: "replacement" });
      return Object.assign(new EventEmitter(), {
        pid: 105,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      }) as unknown as ChildProcess;
    });
    const restarted = (await service.handle(
      "devServers.restart",
      { id: started.server!.id, command: "  pnpm dev --new-option  ", cwd: "/other-project" },
      projects,
    )) as DevServerStartResult;
    expect(restarted.server).toMatchObject({
      command: "pnpm dev --new-option",
      cwd: process.cwd(),
      projectId: "project",
    });
    const invocation = (spawnProcess.mock.calls as unknown as unknown[][])[1];
    expect(invocation[1]).toContain("pnpm dev --new-option");
    expect(invocation[2]).toMatchObject({ cwd: process.cwd(), windowsHide: true });
  });

  it.each(["", "   ", null, 42])(
    "rejects an invalid explicit restart command %j before stopping the running server",
    async (command) => {
      const { service, discovery, spawnProcess } = fixture();
      const started = (await service.handle(
        "devServers.start",
        { command: "pnpm dev", projectId: "project" },
        projects,
      )) as DevServerStartResult;
      await expect(
        service.handle("devServers.restart", { id: started.server!.id, command }, projects),
      ).rejects.toThrow("A dev server command is required.");
      expect(discovery.signal).not.toHaveBeenCalled();
      expect(spawnProcess).toHaveBeenCalledTimes(1);
    },
  );

  it("restarts an exited managed server after PID reuse without touching the new owner", async () => {
    const { service, discovery, children, spawnProcess } = fixture();
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    children[0].emit("close", 0);
    discovery.live.set(root.pid, { ...root, startedAt: "unrelated-new-owner" });
    spawnProcess.mockImplementation(() => {
      discovery.live.set(105, { ...root, pid: 105, startedAt: "new-managed" });
      return Object.assign(new EventEmitter(), {
        pid: 105,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      }) as unknown as ChildProcess;
    });
    expect(
      await service.handle("devServers.restart", { id: started.server!.id }, projects),
    ).toMatchObject({ server: { process: { pid: 105 }, managed: true } });
    expect(discovery.signal).not.toHaveBeenCalled();
    expect(discovery.live.get(root.pid)?.startedAt).toBe("unrelated-new-owner");
  });

  it("reads a started server as running in its details once it listens, without a list scan", async () => {
    const { service, discovery } = fixture();
    discovery.ports.clear();
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    expect(started.server).toMatchObject({ state: "starting", endpoints: [] });
    discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
    discovery.ports.set(102, [endpoint(3201)]);
    expect(
      await service.handle("devServers.details", { id: started.server!.id }, projects),
    ).toMatchObject({ server: { state: "running", endpoints: [endpoint(3201)] } });
  });

  it("keeps managed descendants and their ports when the dedicated shell exits", async () => {
    const release = vi.fn(async () => {});
    const { service, discovery, children } = fixture({ startActivity: async () => release });
    const started = (await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
    discovery.ports.set(102, [endpoint(3201)]);
    await service.list(projects, true);
    discovery.live.delete(root.pid);
    children[0].emit("close", 0);
    expect((await service.list(projects, true)).servers).toMatchObject([
      { managed: true, state: "running", endpoints: [endpoint(3201)] },
    ]);
    expect(release).not.toHaveBeenCalled();
    discovery.stubborn = true;
    expect(
      await service.handle("devServers.stop", { id: started.server!.id }, projects),
    ).toMatchObject({ state: "stopped", requiresForce: false, affectedPorts: [3201] });
    expect(discovery.signal).toHaveBeenCalledWith(expect.objectContaining({ pid: 102 }), true);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it("uses only an explicit bind-error port to report a conflict without configured expectedPort", async () => {
  // The bind error arrives after the spawn, so this start needs the production settle window.
  const { service, discovery, spawnProcess } = fixture({ startSettleMs: undefined });
  spawnProcess.mockImplementation(() => {
    discovery.live.set(105, { ...root, pid: 105, startedAt: "new-managed" });
    const child = Object.assign(new EventEmitter(), {
      pid: 105,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    }) as unknown as ChildProcess;
    setTimeout(
      () =>
        child.stderr!.emit(
          "data",
          Buffer.from("Error: listen EADDRINUSE: address already in use 127.0.0.1:3101\n"),
        ),
      0,
    );
    return child;
  });
  expect(
    await service.handle(
      "devServers.start",
      { command: "npm run dev", projectId: "project" },
      projects,
    ),
  ).toMatchObject({
    server: { state: "error" },
    conflict: { port: 3101, servers: [{ process: { pid: 101 } }] },
  });
});

it("names the port that really collided, the shell and the last output", async () => {
  const { service, children } = fixture({
    shellProfile: { id: "git-bash", name: "Git Bash", kind: "bash", path: "bash.exe" },
  });
  const command = "$env:PORT=4187; node server.js";
  const started = (await service.handle(
    "devServers.start",
    { command, projectId: "project", expectedPort: 4187 },
    projects,
  )) as DevServerStartResult;
  const error = async () =>
    (await service.list(projects, true)).servers.find((s) => s.id === started.server!.id)?.error;
  // The address can arrive in two pieces.
  children[0].stderr!.emit("data", Buffer.from("Error: listen EADDRINUSE: address already in use"));
  children[0].stderr!.emit("data", Buffer.from(" 127.0.0.1:41"));
  children[0].stderr!.emit("data", Buffer.from("73\n    at Server.listen (node:net:1)\n"));
  const text = (await error())!;
  expect(text).toContain("Port 4173 is already in use.");
  expect(text).toContain("did not use the expected port 4187");
  expect(text).toContain("Git Bash");
  expect(text).toContain("use: PORT=4187 node server.js");
  expect(text).toContain("address already in use 127.0.0.1:4173");
  expect(text).not.toContain("at Server.listen");
});

it("offers a free port and a command for the running shell when the expected port is taken", async () => {
  const { service, discovery, spawnProcess } = fixture({
    shellProfile: { id: "git-bash", name: "Git Bash", kind: "bash", path: "bash.exe" },
  });
  discovery.live.set(102, { ...root, pid: 102, startedAt: "neighbour" });
  discovery.ports.set(102, [endpoint(3103)]);
  const { conflict, server } = (await service.handle(
    "devServers.start",
    { command: "PORT=3102 node server.js", projectId: "project", expectedPort: 3102 },
    projects,
  )) as DevServerStartResult;
  expect(server).toBeUndefined();
  expect(conflict!.port).toBe(3102);
  const next = JSON.parse(/devServers\.start (\{.*?\})/.exec(conflict!.servers[0].error!)![1]);
  expect(next.expectedPort).toBeGreaterThan(3103);
  expect(next.command).toBe(`PORT=${next.expectedPort} node server.js`);
  expect(conflict!.servers[0].error).toContain("Git Bash");
  // The hint belongs to this answer; the owner keeps running and stays error-free in the list.
  expect(discovery.signal).not.toHaveBeenCalled();
  expect(spawnProcess).not.toHaveBeenCalled();
  expect((await service.list(projects)).servers.every((entry) => !entry.error)).toBe(true);
});

it("writes the exact next call when an external process needs force", async () => {
  const { service, discovery, selected, target } = fixture();
  discovery.stubborn = true;
  discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
  const stopped = (await service.handle(
    "devServers.stop",
    target(await selected(), true),
    projects,
  )) as DevServerStop;
  expect(stopped).toMatchObject({ state: "running", requiresForce: true });
  const [, method, input] = /Next call: (\S+) (\{.*\})/.exec(stopped.message!)!;
  expect(method).toBe("devServers.kill");
  expect(() => validateConversationTool(method, JSON.parse(input))).not.toThrow();
  expect(await service.handle(method, JSON.parse(input), projects)).toMatchObject({
    state: "stopped",
  });
  expect([...discovery.live.keys()]).toEqual([]);
});

it("does not point at a root that already exited when only its child survives", async () => {
  const { service, discovery, selected, target } = fixture();
  discovery.live.set(102, { pid: 102, startedAt: "child", parentPid: root.pid, name: "node" });
  discovery.signal.mockImplementation(async (identity) => {
    if (identity.pid === root.pid) discovery.live.delete(root.pid);
  });
  const stopped = (await service.handle(
    "devServers.stop",
    target(await selected(), true),
    projects,
  )) as DevServerStop;
  expect(stopped).toMatchObject({ state: "running", requiresForce: true });
  expect(stopped.message).toContain("102");
  expect(stopped.message).toContain('devServers.list {"refresh":true}');
  expect(stopped.message).not.toContain("devServers.kill");
});

it("clears only the exact port conflict after an owned listener recovers", async () => {
  const { service, discovery, children } = fixture();
  const started = (await service.handle(
    "devServers.start",
    { command: "node server.js", projectId: "project", port: 3101 },
    projects,
  )) as DevServerStartResult;
  const id = started.server!.id;
  discovery.ports.delete(root.pid);
  children[0].stderr!.emit("data", Buffer.from("EADDRINUSE 127.0.0.1:3101\n"));
  expect((await service.list(projects, true)).servers.find((s) => s.id === id)?.state).toBe(
    "error",
  );
  discovery.ports.set(root.pid, [endpoint(3102)]);
  expect((await service.list(projects, true)).servers.find((s) => s.id === id)?.state).toBe(
    "error",
  );
  discovery.live.set(root.pid, { ...root, startedAt: "replacement" });
  discovery.ports.set(root.pid, [endpoint(3101)]);
  expect((await service.list(projects, true)).servers.find((s) => s.id === id)?.state).toBe(
    "error",
  );
  discovery.live.set(root.pid, { ...root });
  discovery.ports.set(root.pid, [endpoint(3101)]);
  expect((await service.list(projects, true)).servers.find((s) => s.id === id)).toMatchObject({
    state: "running",
    error: undefined,
  });
  children[0].stdout!.emit("data", Buffer.from("ordinary output\n"));
  expect((await service.list(projects, true)).servers.find((s) => s.id === id)?.state).toBe(
    "running",
  );
});

it("keeps split long credentials and PEM out of bounded retained output", async () => {
  const { service, children } = fixture();
  const started = (await service.handle(
    "devServers.start",
    { command: "server", projectId: "project" },
    projects,
  )) as DevServerStartResult;
  const stream = children[0].stdout!;
  stream.emit("data", Buffer.from("token="));
  for (let i = 0; i < 100; i++) stream.emit("data", Buffer.from("sensitive-".repeat(100)));
  stream.emit("data", Buffer.from("\n-----BEGIN PRIVATE "));
  stream.emit("data", Buffer.from("KEY-----\nPEMSECRET\n-----END PRIVATE KEY-----\n"));
  stream.emit("data", Buffer.from("sk-"));
  stream.emit("data", Buffer.from("standalonesecret".repeat(100)));
  stream.emit("data", Buffer.from("\n"));
  const logs = (await service.handle("devServers.logs", { id: started.server!.id }, projects)) as {
    output: string;
  };
  expect(logs.output.length).toBeLessThanOrEqual(256 * 1024);
  expect(logs.output).not.toContain("sensitive-");
  expect(logs.output).not.toContain("PEMSECRET");
  expect(logs.output).not.toContain("standalonesecret");
});

it("releases retired oversized output fragments and keeps the exact output cap", async () => {
  const { service, children } = fixture();
  const started = (await service.handle(
    "devServers.start",
    {
      command: "server",
      projectId: "project",
    },
    projects,
  )) as DevServerStartResult;
  for (let i = 0; i < 40; i++) {
    children[0].stdout!.emit("data", Buffer.from("a".repeat(300_000) + String(i).padStart(2, "0")));
  }
  const output = (
    service as unknown as {
      managed: Map<string, { output: { parts: string[]; head: number; tail: string } }>;
    }
  ).managed.get(started.server!.id)!.output;
  expect(output.parts.slice(0, output.head).every((part) => part === "")).toBe(true);
  expect(
    output.parts.reduce((sum, part) => sum + part.length, 0) + output.tail.length,
  ).toBeLessThanOrEqual(256 * 1024);
  const logs = (await service.handle("devServers.logs", { id: started.server!.id }, projects)) as {
    output: string;
  };
  expect(logs.output).toBe(("a".repeat(300_000) + "39").slice(-256 * 1024));
});

it("does not replace an unrelated process error with a port conflict", async () => {
  const { service, children } = fixture();
  const started = (await service.handle(
    "devServers.start",
    { command: "server", projectId: "project" },
    projects,
  )) as DevServerStartResult;
  children[0].emit("error", new Error("identity check failed"));
  children[0].stderr!.emit("data", Buffer.from("EADDRINUSE 127.0.0.1:3101\n"));
  expect(
    (await service.list(projects, true)).servers.find((s) => s.id === started.server!.id),
  ).toMatchObject({ state: "error", error: "identity check failed" });
});

const realChildren: ChildProcess[] = [];
const realManaged: { service: DevServersService; id: string }[] = [];
afterEach(async () => {
  for (const { service, id } of realManaged.splice(0)) {
    await service.handle("devServers.kill", { id, tree: true }, projects);
  }
  // These handles are exclusively children created by this suite; never touch discovered user processes.
  for (const child of realChildren.splice(0)) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    await new Promise<void>((resolve) => {
      child.once("exit", () => resolve());
      child.kill("SIGKILL");
    });
  }
});

it("drains a real owned command on Host close without signalling an unrelated child", async () => {
  const windows = process.platform === "win32";
  const quote = (value: string) =>
    windows ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`;
  const script = `setInterval(()=>{},1000)`;
  // bash (macOS /bin/sh) execs a lone `-c` command in place of the shell, which
  // would leave the owned root without descendants; a trailing command keeps it forked.
  const command = windows
    ? `& ${quote(process.execPath)} -e ${quote(script)}`
    : `${quote(process.execPath)} -e ${quote(script)}; exit $?`;
  const unrelated = spawn(process.execPath, ["-e", script], { windowsHide: true, stdio: "ignore" });
  realChildren.push(unrelated);
  const discovery = new DevServerDiscovery({ commandTimeoutMs: 30_000 });
  const service = new DevServersService({
    discovery,
    graceMs: 200,
    shellProfile: {
      id: "test-shell",
      name: "Test shell",
      kind: windows ? "powershell" : "sh",
      path: windows
        ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
        : "/bin/sh",
    },
    spawnProcess: ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      realChildren.push(child);
      return child;
    }) as typeof spawn,
  });
  const result = (await service.handle(
    "devServers.start",
    { command, projectId: "project" },
    projects,
  )) as DevServerStartResult;
  expect(result.server?.process?.startedAt).toBeTruthy();
  // The shell forks the command after start returns, and the discovery's
  // process snapshot is cached briefly, so poll with a deadline.
  const details = await vi.waitFor(
    async () => {
      const current = (await service.handle(
        "devServers.details",
        { id: result.server!.id },
        projects,
      )) as { descendants: DevProcess[] };
      expect(current.descendants.length).toBeGreaterThan(0);
      return current;
    },
    { timeout: 20_000, interval: 100 },
  );
  await service.close();
  for (const child of details.descendants) {
    const current = await discovery.identity(child.pid);
    expect(current?.startedAt).not.toBe(child.startedAt);
  }
  expect(realChildren.at(-1)!.exitCode !== null || realChildren.at(-1)!.signalCode !== null).toBe(
    true,
  );
  expect(unrelated.exitCode).toBeNull();
  expect(unrelated.signalCode).toBeNull();
}, 60_000);

it("discovers and manages only a real test-owned server listening on two random ports", async () => {
  const child = spawn(
    process.execPath,
    [
      "-e",
      `const http=require('node:http');let n=0;for(let i=0;i<2;i++){const s=http.createServer((q,r)=>r.end('test-owned'));s.listen(0,'127.0.0.1',()=>{console.log(s.address().port);if(++n===2)console.log('READY')})}process.on('SIGTERM',()=>process.exit(0));`,
    ],
    { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  realChildren.push(child);
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    let output = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("READY")) resolve();
    });
  });

  const discovery = new DevServerDiscovery({ commandTimeoutMs: 30_000 });
  const service = new DevServersService({ discovery, graceMs: 100, pollMs: 20 });
  // A cold Windows CIM provider can exceed one bounded discovery attempt.
  // Wait for a real successful snapshot, without treating an error as empty
  // discovery or changing the production command timeout.
  const scan = await vi.waitFor(
    async () => {
      const result = await service.list([]);
      expect(result.status, result.error).toBe("ok");
      return result;
    },
    { timeout: 30_000, interval: 200 },
  );
  const server = scan.servers.find((entry) => entry.process?.pid === child.pid)!;
  expect(server).toBeDefined();
  expect(server.endpoints).toHaveLength(2);
  expect(server.process?.startedAt).toBeTruthy();
  const target = { id: server.id, identity: server.process };
  const stopped = (await service.handle("devServers.stop", target, [])) as {
    requiresForce: boolean;
  };
  if (stopped.requiresForce)
    expect(await service.handle("devServers.kill", target, [])).toMatchObject({
      state: "stopped",
      requiresForce: false,
    });
  expect(await discovery.identity(child.pid!)).toBeUndefined();
}, 60_000);

describe("unified managed-server log capture", () => {
  it("masks multiline PEM independently per process stream before log retention and output", async () => {
    const runtimeLogs = new RuntimeLogsService();
    const { service, children } = fixture({ runtimeLogs });
    await service.handle(
      "devServers.start",
      { projectId: "project", command: "node server.js", name: "Web" },
      projects,
    );
    const child = children[0];
    for (const text of [
      "-----BEGIN PRI",
      "VATE KEY-----\n",
      "SYNTHETIC_PEM_A\n",
      "SYNTHETIC_PEM_B\n",
      "-----END PRIVATE KEY-----\n",
      "healthy\n",
    ]) {
      child.stdout!.emit("data", Buffer.from(text));
    }
    child.stderr!.emit(
      "data",
      Buffer.from("stderr diagnostic\n-----BEGIN PRIVATE KEY-----\nSYNTHETIC_UNCLOSED"),
    );
    child.emit("close", 0);
    const snapshot = runtimeLogs.read();
    expect(JSON.stringify(snapshot)).not.toContain("SYNTHETIC");
    expect(snapshot.entries.map((entry) => entry.message)).toContain("healthy");
    expect(snapshot.entries.map((entry) => entry.message)).toContain("stderr diagnostic");
    const legacy = (await service.handle(
      "devServers.logs",
      { id: (await service.list(projects)).servers[0].id },
      projects,
    )) as { output: string };
    expect(legacy.output).not.toContain("SYNTHETIC");
  });
  it("logs only the final state of carriage-return redrawn lines and keeps replaced warnings", async () => {
    const runtimeLogs = new RuntimeLogsService();
    const { service, children } = fixture({ runtimeLogs });
    await service.handle(
      "devServers.start",
      { projectId: "project", command: "node server.js", name: "Web" },
      projects,
    );
    children[0].stdout!.emit("data", Buffer.from("progress 10%\rprogress 100%\n"));
    children[0].stderr!.emit("data", Buffer.from("fetching 1%\rnpm WARN deprecated x\rdone\n"));
    const entries = runtimeLogs.read().entries;
    const messages = entries.map((entry) => entry.message);
    expect(messages.filter((message) => /^progress|^fetching/.test(message))).toEqual([
      "progress 100%",
    ]);
    expect(messages).toContain("npm WARN deprecated x");
    expect(messages).toContain("done");
    expect(entries.find((entry) => entry.message === "npm WARN deprecated x")?.level).toBe("warn");
  });
  it("decodes split UTF-8, keeps streams line-safe, redacts secrets and infers stderr severity conservatively", async () => {
    const runtimeLogs = new RuntimeLogsService();
    const { service, children } = fixture({ runtimeLogs });
    const started = (await service.handle(
      "devServers.start",
      { projectId: "project", command: "node server.js", name: "Web" },
      projects,
    )) as DevServerStartResult;
    const child = children[0];
    const bytes = Buffer.from("Türkçe\r\n");
    child.stdout!.emit("data", bytes.subarray(0, 2));
    expect(runtimeLogs.read().entries).toEqual([]);
    child.stdout!.emit("data", bytes.subarray(2));
    child.stdout!.emit("data", Buffer.from("token=split-"));
    child.stdout!.emit("data", Buffer.from("secret\npartial final"));
    child.stderr!.emit(
      "data",
      Buffer.from(
        "compiled successfully\nwarning: deprecated API\nError: request failed\n    at render (/app/view.ts:12:7)\n",
      ),
    );
    child.emit("close", 0);
    child.stdout!.emit("data", Buffer.from("late output\n"));
    child.emit("error", new Error("late process event"));
    const snapshot = runtimeLogs.read({ projectId: "project", sessionId: "session" });
    expect(snapshot.entries.map((entry) => entry.message)).toEqual([
      "Türkçe",
      "token=[REDACTED]",
      "compiled successfully",
      "warning: deprecated API",
      "Error: request failed",
      "    at render (/app/view.ts:12:7)",
      "partial final",
    ]);
    expect(snapshot.entries.map((entry) => entry.level)).toEqual([
      "info",
      "info",
      "info",
      "warn",
      "error",
      "info",
      "info",
    ]);
    expect(snapshot.entries[5]).toMatchObject({
      stack: "    at render (/app/view.ts:12:7)",
      location: { file: "/app/view.ts", line: 12, column: 7 },
    });
    expect(
      snapshot.sources.find((item) => item.id === `server:${started.server!.id}`)?.available,
    ).toBe(false);
    expect(JSON.stringify(snapshot)).not.toContain("split-secret");
    const legacy = (await service.handle(
      "devServers.logs",
      { id: started.server!.id },
      projects,
    )) as { available: boolean; output: string };
    expect(legacy.available).toBe(true);
    expect(legacy.output).not.toContain("split-");
    expect(legacy.output).not.toContain("secret");
  });

  it("bounds unfinished lines and marks external sources unavailable without inventing entries", async () => {
    const runtimeLogs = new RuntimeLogsService();
    const { service, children, discovery } = fixture({ runtimeLogs });
    await Promise.all([service.refreshLogSources(projects), service.refreshLogSources(projects)]);
    await service.refreshLogSources(projects);
    expect(discovery.listeners).toHaveBeenCalledTimes(1);
    expect(runtimeLogs.read({ projectId: "project" })).toMatchObject({
      entries: [],
      sources: [
        { kind: "server", available: false, reason: expect.stringContaining("outside bycoda") },
      ],
    });
    await service.handle(
      "devServers.start",
      { projectId: "project", command: "node server.js" },
      projects,
    );
    const child = children[0];
    child.stdout!.emit("data", Buffer.from("x".repeat(300_000)));
    expect(runtimeLogs.read().entries).toEqual([]);
    child.stdout!.emit("data", Buffer.from("discarded\nnext\n"));
    const entries = runtimeLogs.read({ source: "server" }).entries;
    expect(entries).toHaveLength(2);
    expect(entries[0].message.length).toBeLessThan(8300);
    expect(entries[0].message).toContain("[truncated]");
    expect(entries[1].message).toBe("next");
    child.stderr!.emit("data", Buffer.from(`api_key=${"sensitive-".repeat(40_000)}\n`));
    const legacy = (await service.handle(
      "devServers.logs",
      { id: (await service.list(projects)).servers[0].id },
      projects,
    )) as { output: string };
    expect(legacy.output).not.toContain("sensitive-");
    child.emit("close", 0);
  });
});

it("starts, logs, stops, and restarts a real dedicated test-owned command", async () => {
  const windows = process.platform === "win32";
  const script = `const http=require("node:http");const s=http.createServer((q,r)=>r.end("owned"));s.listen(0,"127.0.0.1",()=>console.log("MANAGED_READY"));process.on("SIGTERM",()=>s.close(()=>process.exit(0)));`;
  const quote = (value: string) =>
    windows ? `'${value.replaceAll("'", "''")}'` : `'${value.replaceAll("'", "'\\''")}'`;
  // Windows PowerShell 5's native argument marshaller strips embedded double
  // quotes; encode the test program so this verifies lifecycle independently.
  const program = `eval(Buffer.from('${Buffer.from(script).toString("base64")}','base64').toString())`;
  const command = `${windows ? "& " : ""}${quote(process.execPath)} -e ${quote(program)}`;
  const service = new DevServersService({
    discovery: new DevServerDiscovery({ commandTimeoutMs: 30_000 }),
    graceMs: 100,
    shellProfile: {
      id: "test-shell",
      name: "Test shell",
      kind: windows ? "powershell" : "sh",
      path: windows
        ? `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`
        : "/bin/sh",
    },
    spawnProcess: ((...args: Parameters<typeof spawn>) => {
      const child = spawn(...args);
      realChildren.push(child);
      return child;
    }) as typeof spawn,
  });
  const started = (await service.handle(
    "devServers.start",
    { name: "Owned test", command, projectId: "project" },
    projects,
  )) as DevServerStartResult;
  realManaged.push({ service, id: started.server!.id });
  const until = Date.now() + 10_000;
  let server: DevServer | undefined;
  do {
    server = (await service.list(projects, true)).servers.find(
      (entry) => entry.id === started.server!.id,
    );
    if (server?.state === "running") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < until);
  const startupLogs = (await service.handle(
    "devServers.logs",
    { id: started.server!.id },
    projects,
  )) as { output: string };
  expect(server, startupLogs.output).toMatchObject({ managed: true, state: "running" });
  expect(server!.endpoints.length).toBeGreaterThan(0);
  expect(await service.handle("devServers.logs", { id: server!.id }, projects)).toMatchObject({
    available: true,
    output: expect.stringContaining("MANAGED_READY"),
  });
  const stopped = (await service.handle("devServers.stop", { id: server!.id }, projects)) as {
    requiresForce: boolean;
  };
  if (stopped.requiresForce) await service.handle("devServers.kill", { id: server!.id }, projects);
  const restarted = (await service.handle(
    "devServers.restart",
    { id: server!.id },
    projects,
  )) as DevServerStartResult;
  realManaged.push({ service, id: restarted.server!.id });
  expect(restarted.server).toMatchObject({ managed: true, command, cwd: process.cwd() });
  expect(restarted.server!.id).not.toBe(server!.id);
  const restartUntil = Date.now() + 10_000;
  do {
    const current = (await service.list(projects, true)).servers.find(
      (entry) => entry.id === restarted.server!.id,
    );
    if (current?.state === "running") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  } while (Date.now() < restartUntil);
}, 60_000);

it("evicts only verified retired metadata and preserves held lease ownership", async () => {
  const f = fixture();
  const maps = f.service as unknown as {
    managed: Map<string, unknown>;
    workspaceLaunches: Map<string, unknown>;
    serverLeases: Map<string, string>;
  };
  for (let index = 0; index < 100; index++) {
    const id = `retired-${index}`;
    maps.managed.set(id, {
      exitCode: 0,
      server: { id, state: "stopped" },
      guardian: { retirementVerified: true },
    });
    maps.workspaceLaunches.set(id, { workspaceId: id });
  }
  maps.serverLeases.set("retired-0", "held-exact-lease");
  await f.service.handle("devServers.start", { command: "server", projectId: "project" }, projects);
  expect(maps.managed.has("retired-0")).toBe(true);
  expect(maps.workspaceLaunches.has("retired-0")).toBe(true);
  expect(maps.serverLeases.get("retired-0")).toBe("held-exact-lease");
  expect(maps.managed.has("retired-1")).toBe(false);
  expect(maps.workspaceLaunches.has("retired-1")).toBe(false);
});

describe("natural close resource cleanup (#2227)", () => {
  const guardedChild = (pid: number) =>
    Object.assign(new EventEmitter(), {
      pid,
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      exitCode: null as number | null,
      signalCode: null as NodeJS.Signals | null,
      retirementVerified: false,
      started: Promise.resolve(),
      stop: vi.fn(async function (this: { retirementVerified: boolean }) {
        this.retirementVerified = true;
      }),
    });

  it("releases workspace lease and activity once on verified guardian close without list, keeps restart metadata, and allows eviction", async () => {
    const f = fixture();
    const release = vi.fn(async () => {});
    const child = guardedChild(301);
    f.discovery.live.set(301, { ...root, pid: 301, startedAt: "guarded-301" });
    const service = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => release,
      prepareGuardian: async () =>
        ({
          spawn: (_file: string, _args: string[], options: { env?: NodeJS.ProcessEnv }) => {
            f.discovery.ports.set(301, [endpoint(Number(options.env?.BYCODA_VITE_PORT))]);
            return child;
          },
          dispose: async () => {},
        }) as never,
    });

    const started = await service.startWorkspace(
      {
        workspaceId: "workspace",
        runId: "r1",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    const id = started.result.server!.id;
    expect(await service.portLeases.list("workspace")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();

    // Verified natural close with NO list() call.
    f.discovery.live.delete(301);
    f.discovery.ports.delete(301);
    child.retirementVerified = true;
    child.exitCode = 0;
    child.emit("exit", 0, null);
    child.emit("close", 0, null);

    await vi.waitFor(async () => {
      expect(await service.portLeases.list("workspace")).toEqual([]);
      expect(release).toHaveBeenCalledTimes(1);
    });

    // Restart metadata is preserved until capacity eviction.
    const maps = service as unknown as {
      managed: Map<string, unknown>;
      workspaceLaunches: Map<string, unknown>;
      serverLeases: Map<string, string>;
      activityReleases: Map<string, () => Promise<void>>;
    };
    expect(maps.workspaceLaunches.has(id)).toBe(true);
    expect(maps.serverLeases.has(id)).toBe(false);
    expect(maps.activityReleases.has(id)).toBe(false);

    // Fill managed to capacity with active entries so only this verified-closed record is evictable.
    for (let i = 0; i < 99; i++) {
      maps.managed.set(`active-${i}`, {
        exitCode: undefined,
        server: { id: `active-${i}`, state: "running" },
        guardian: { retirementVerified: false },
      });
    }
    const replacement = guardedChild(302);
    f.discovery.live.set(302, { ...root, pid: 302, startedAt: "guarded-302" });
    await service.handle(
      "devServers.start",
      { command: "node two.js", projectId: "project" },
      projects,
    );
    expect(maps.managed.has(id)).toBe(false);
    expect(maps.workspaceLaunches.has(id)).toBe(false);
    expect(replacement.exitCode).toBeNull();
  });

  it("releases activity exactly once when stop races verified natural close, and retries failed releases", async () => {
    const f = fixture();
    let releaseAttempt = 0;
    const gate = Promise.withResolvers<void>();
    const release = vi.fn(async () => {
      releaseAttempt++;
      if (releaseAttempt === 1) await gate.promise;
    });
    const child = guardedChild(311);
    f.discovery.live.set(311, { ...root, pid: 311, startedAt: "guarded-311" });
    const service = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => release,
      prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
    });
    const started = await service.startWorkspace(
      {
        workspaceId: "workspace",
        runId: "r-race",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    const id = started.result.server!.id;

    // Emit verified close and concurrently invoke stop.
    f.discovery.live.delete(311);
    child.retirementVerified = true;
    child.exitCode = 0;
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    const stopPromise = service.handle("devServers.stop", { id }, projects);
    gate.resolve();
    await stopPromise;
    await service.close();
    expect(release).toHaveBeenCalledTimes(1);
    expect(await service.portLeases.list("workspace")).toEqual([]);

    // Failed release is retained and retried on a subsequent scan.
    let failOnce = true;
    const flakyRelease = vi.fn(async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error("transient release error");
      }
    });
    const child2 = guardedChild(312);
    f.discovery.live.set(312, { ...root, pid: 312, startedAt: "guarded-312" });
    const service2 = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => flakyRelease,
      prepareGuardian: async () => ({ spawn: () => child2, dispose: async () => {} }) as never,
    });
    await service2.startWorkspace(
      {
        workspaceId: "workspace-retry",
        runId: "r-retry",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    f.discovery.live.delete(312);
    child2.retirementVerified = true;
    child2.exitCode = 0;
    child2.emit("exit", 0, null);
    child2.emit("close", 0, null);
    await vi.waitFor(() => expect(flakyRelease).toHaveBeenCalledTimes(1));
    await service2.list(projects, true);
    expect(flakyRelease).toHaveBeenCalledTimes(2);
    expect(await service2.portLeases.list("workspace-retry")).toEqual([]);
  });

  it("cleans up resources registered after verified close (late registration)", async () => {
    const f = fixture();
    const release = vi.fn(async () => {});
    const child = guardedChild(321);
    f.discovery.live.set(321, { ...root, pid: 321, startedAt: "guarded-321" });
    const service = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => release,
      prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
    });
    const internal = service as unknown as {
      start: (...args: unknown[]) => Promise<DevServerStartResult>;
    };
    const origStart = internal.start.bind(service);
    internal.start = async (...args: unknown[]) => {
      const result = await origStart(...args);
      // Child closes with verified retirement after start() returned running, before startWorkspace sets serverLeases.
      f.discovery.live.delete(321);
      child.retirementVerified = true;
      child.exitCode = 0;
      child.emit("exit", 0, null);
      child.emit("close", 0, null);
      return result;
    };

    await service.startWorkspace(
      {
        workspaceId: "workspace-late",
        runId: "r-late",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    await vi.waitFor(async () => {
      expect(await service.portLeases.list("workspace-late")).toEqual([]);
      expect(release).toHaveBeenCalledTimes(1);
    });
  });

  it("keeps unverified guardian fenced across close and scans", async () => {
    const f = fixture();
    const release = vi.fn(async () => {});
    const child = guardedChild(331);
    f.discovery.live.set(331, { ...root, pid: 331, startedAt: "guarded-331" });
    const service = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => release,
      prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
    });
    await service.startWorkspace(
      {
        workspaceId: "workspace-unverified",
        runId: "r-unv",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );

    f.discovery.live.delete(331);
    child.retirementVerified = false;
    child.exitCode = 0;
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await service.list(projects, true);

    expect(await service.portLeases.list("workspace-unverified")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();
  });

  it("verifies unguarded close automatically, releasing when dead and staying fenced when a descendant survives", async () => {
    // Subcase A: unguarded process exits with no surviving descendants -> auto-verified without list().
    const releaseA = vi.fn(async () => {});
    const a = fixture({ startActivity: async () => releaseA });
    let nextPid = 341;
    a.spawnProcess.mockImplementation(() => {
      const pid = nextPid++;
      a.discovery.live.set(pid, { ...root, pid, startedAt: `unguarded-${pid}` });
      const child = Object.assign(new EventEmitter(), {
        pid,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
      });
      a.children.push(child as unknown as ChildProcess);
      return child as unknown as ChildProcess;
    });
    await a.service.startWorkspace(
      {
        workspaceId: "workspace-unguarded-dead",
        runId: "r-u1",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    a.discovery.live.delete(341);
    a.children[0].emit("exit", 0, null);
    a.children[0].emit("close", 0, null);
    await vi.waitFor(async () => {
      expect(await a.service.portLeases.list("workspace-unguarded-dead")).toEqual([]);
      expect(releaseA).toHaveBeenCalledTimes(1);
    });

    // Subcase B: unguarded process exits while a descendant survives -> stays fenced.
    const releaseB = vi.fn(async () => {});
    const b = fixture({ startActivity: async () => releaseB });
    b.spawnProcess.mockImplementation(() => {
      b.discovery.live.set(351, { ...root, pid: 351, startedAt: "unguarded-351" });
      b.discovery.live.set(352, {
        pid: 352,
        startedAt: "child-352",
        parentPid: 351,
        name: "node",
      });
      const child = Object.assign(new EventEmitter(), {
        pid: 351,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
      });
      b.children.push(child as unknown as ChildProcess);
      return child as unknown as ChildProcess;
    });
    await b.service.startWorkspace(
      {
        workspaceId: "workspace-unguarded-child",
        runId: "r-u2",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    b.discovery.live.delete(351);
    b.children[0].emit("exit", 0, null);
    b.children[0].emit("close", 0, null);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await b.service.portLeases.list("workspace-unguarded-child")).toHaveLength(1);
    expect(releaseB).not.toHaveBeenCalled();
  });

  it("never adopts children of a reused root PID during unguarded close verification", async () => {
    const release = vi.fn(async () => {});
    const terminateTree = vi.fn(async () => ({ alive: [], stopped: [] }));
    const f = fixture({ startActivity: async () => release });
    f.discovery.terminateTree = terminateTree;
    f.spawnProcess.mockImplementation(() => {
      f.discovery.live.set(361, { ...root, pid: 361, startedAt: "old-root-361" });
      const child = Object.assign(new EventEmitter(), {
        pid: 361,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
      });
      f.children.push(child as unknown as ChildProcess);
      return child as unknown as ChildProcess;
    });
    const started = await f.service.startWorkspace(
      {
        workspaceId: "workspace-reused-root",
        runId: "r-reused",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    const id = started.result.server!.id;
    // Root exits and PID 361 is immediately reused by an unrelated process with its own child 362.
    f.discovery.live.set(361, { pid: 361, startedAt: "unrelated-new-361", name: "other" });
    f.discovery.live.set(362, {
      pid: 362,
      startedAt: "unrelated-child-362",
      parentPid: 361,
      name: "other-child",
    });
    f.children[0].emit("exit", 0, null);
    f.children[0].emit("close", 0, null);

    await vi.waitFor(async () => {
      expect(await f.service.portLeases.list("workspace-reused-root")).toEqual([]);
      expect(release).toHaveBeenCalledTimes(1);
    });
    const record = (
      f.service as unknown as { managed: Map<string, { identities: Map<number, unknown> }> }
    ).managed.get(id)!;
    expect(record.identities.has(362)).toBe(false);
    expect(terminateTree).not.toHaveBeenCalled();
  });

  it("keeps a running tree uncertain when a known child arrives with unreadable startedAt", async () => {
    const release = vi.fn(async () => {});
    const f = fixture({ startActivity: async () => release });
    f.spawnProcess.mockImplementation(() => {
      f.discovery.live.set(371, { ...root, pid: 371, startedAt: "root-371" });
      f.discovery.live.set(372, {
        pid: 372,
        startedAt: "child-372",
        parentPid: 371,
        name: "node",
      });
      const child = Object.assign(new EventEmitter(), {
        pid: 371,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
      });
      f.children.push(child as unknown as ChildProcess);
      return child as unknown as ChildProcess;
    });
    await f.service.startWorkspace(
      {
        workspaceId: "workspace-unreadable-child",
        runId: "r-unreadable",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    await f.service.list(projects, true);
    // Root exits while known child 372 is still alive, but its birth identity cannot be read.
    f.discovery.live.delete(371);
    f.discovery.live.set(372, { pid: 372, startedAt: "", parentPid: 371, name: "node" });
    f.children[0].emit("exit", 0, null);
    f.children[0].emit("close", 0, null);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await f.service.list(projects, true);
    expect(await f.service.portLeases.list("workspace-unreadable-child")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();
  });

  it("bounds close() behind a hanging natural cleanup and observes cleanup rejections without unhandledRejection", async () => {
    // Subcase C: hanging natural cleanup must be bounded by closeTimeoutMs.
    const f = fixture();
    const releaseStarted = Promise.withResolvers<void>();
    const hangingRelease = vi.fn(async () => {
      releaseStarted.resolve();
      await new Promise<void>(() => {});
    });
    const child = guardedChild(381);
    f.discovery.live.set(381, { ...root, pid: 381, startedAt: "guarded-381" });
    const service = new DevServersService({
      discovery: f.discovery,
      spawnProcess: f.spawnProcess as unknown as typeof spawn,
      shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
      startActivity: async () => hangingRelease,
      prepareGuardian: async () => ({ spawn: () => child, dispose: async () => {} }) as never,
      closeTimeoutMs: 60,
    });
    await service.startWorkspace(
      {
        workspaceId: "workspace-hang",
        runId: "r-hang",
        kinds: ["vite"],
        command: "node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    f.discovery.live.delete(381);
    child.retirementVerified = true;
    child.exitCode = 0;
    child.emit("exit", 0, null);
    child.emit("close", 0, null);
    await releaseStarted.promise;
    await expect(service.close()).rejects.toThrow("not fully verified");

    // Subcase D: rejecting releaseRetiredResources must not leave run.finally() unhandled.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const f2 = fixture();
      const child2 = guardedChild(382);
      f2.discovery.live.set(382, { ...root, pid: 382, startedAt: "guarded-382" });
      const service2 = new DevServersService({
        discovery: f2.discovery,
        spawnProcess: f2.spawnProcess as unknown as typeof spawn,
        shellProfile: { id: "test", name: "Test", kind: "powershell", path: process.execPath },
        startActivity: async () => async () => {
          throw new Error("activity release exploded");
        },
        prepareGuardian: async () => ({ spawn: () => child2, dispose: async () => {} }) as never,
      });
      const started = await service2.startWorkspace(
        {
          workspaceId: "workspace-reject",
          runId: "r-reject",
          kinds: ["vite"],
          command: "node server.js",
          cwd: process.cwd(),
          projectId: "project",
        },
        projects,
      );
      await expect(
        service2.handle("devServers.stop", { id: started.result.server!.id }, projects),
      ).rejects.toThrow("activity release exploded");
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("records surviving children born after the last scan during close check and keeps lease across list(..., true)", async () => {
    const release = vi.fn(async () => {});
    const f = fixture({ startActivity: async () => release });
    f.spawnProcess.mockImplementation(() => {
      f.discovery.live.set(391, { ...root, pid: 391, startedAt: "cmd-root-391" });
      const child = Object.assign(new EventEmitter(), {
        pid: 391,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null as number | null,
        signalCode: null as NodeJS.Signals | null,
      });
      f.children.push(child as unknown as ChildProcess);
      return child as unknown as ChildProcess;
    });
    await f.service.startWorkspace(
      {
        workspaceId: "workspace-late-child",
        runId: "r-late-child",
        kinds: ["vite"],
        command: "cmd /c node server.js",
        cwd: process.cwd(),
        projectId: "project",
      },
      projects,
    );
    // First scan sees only the root cmd process.
    await f.service.list(projects, true);
    expect(await f.service.portLeases.list("workspace-late-child")).toHaveLength(1);

    // Child is born after the last scan and outlives the root cmd process.
    f.discovery.live.set(392, {
      ...root,
      pid: 392,
      parentPid: 391,
      startedAt: "late-child-392",
      name: "node",
    });
    f.discovery.live.delete(391);
    f.children[0].emit("exit", 0, null);
    f.children[0].emit("close", 0, null);
    await new Promise((resolve) => setTimeout(resolve, 50));

    // Close check must have recorded the surviving child and kept the lease and activity.
    expect(await f.service.portLeases.list("workspace-late-child")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();

    // Subsequent forced list() scan must also keep the lease until the child is gone.
    await f.service.list(projects, true);
    expect(await f.service.portLeases.list("workspace-late-child")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();

    // Even if root PID 391 is later reused by an unrelated process, recorded child 392 keeps ownership.
    f.discovery.live.set(391, { pid: 391, startedAt: "unrelated-reused-391", name: "other" });
    await f.service.list(projects, true);
    expect(await f.service.portLeases.list("workspace-late-child")).toHaveLength(1);
    expect(release).not.toHaveBeenCalled();

    // Once the surviving child exits, forced list() retires the tree and releases resources.
    f.discovery.live.delete(392);
    await f.service.list(projects, true);
    expect(await f.service.portLeases.list("workspace-late-child")).toHaveLength(0);
    expect(release).toHaveBeenCalledTimes(1);
  });
});

it("answers a plain list from the last good scan while a fresh scan runs", async () => {
  const f = fixture({ cacheMs: 0 });
  const first = await f.list();
  expect(first.servers.map((server) => server.process?.pid)).toContain(root.pid);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  f.discovery.listeners.mockImplementationOnce(async () => {
    await gate;
    return [];
  });
  const stale = await f.list();
  expect(stale).toBe(first);
  release();
  await vi.waitFor(async () => expect((await f.list()).servers).not.toBe(first.servers));
  const refreshed = (await f.service.handle(
    "devServers.list",
    { refresh: true },
    projects,
  )) as DevServerScan;
  expect(refreshed.scannedAt).toBeGreaterThanOrEqual(first.scannedAt);
});
