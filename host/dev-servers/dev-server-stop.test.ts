import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  DevServerStartResult,
  DevServerStop,
} from "../../src/features/host-tools/devServerTypes";
import { closeSpawnWorker } from "../execution/spawn-worker";
import { powershellArgs, powershellEnvironment } from "../windows";
import { DevServerDiscovery } from "./dev-server-discovery";
import { DevServersService } from "./dev-servers";
import { parseTreeTermination, windowsTreeTerminationScript } from "./windows-tree-termination";

const windows = process.platform === "win32";
const children: ChildProcess[] = [];
const directories: string[] = [];
const ownedPids = new Set<number>();
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const idle = (script = "setInterval(()=>{},1000)") => {
  const child = spawn(process.execPath, ["-e", script], { windowsHide: true, stdio: "ignore" });
  children.push(child);
  return child;
};
afterEach(async () => {
  // Only processes this suite started, never discovered ones.
  for (const child of children.splice(0)) child.kill("SIGKILL");
  for (const pid of ownedPids) if (alive(pid)) process.kill(pid, "SIGKILL");
  ownedPids.clear();
  await closeSpawnWorker();
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("stopping a server the Host started", () => {
  it("ends the real shell, server and grandchild with one stop call", async () => {
    const cwd = mkdtempSync(join(tmpdir(), "bycoda-stop-"));
    directories.push(cwd);
    // The grandchild ignores a polite request, as a console process on Windows always does.
    writeFileSync(
      join(cwd, "worker.cjs"),
      `process.on("SIGTERM",()=>{});console.log("PID "+process.pid);setInterval(()=>{},1000);`,
    );
    writeFileSync(
      join(cwd, "server.cjs"),
      `const {spawn}=require("node:child_process");console.log("PID "+process.pid);
spawn(process.execPath,["worker.cjs"],{stdio:"inherit",windowsHide:true});
require("node:http").createServer((q,r)=>r.end("ok")).listen(0,"127.0.0.1",function(){console.log("PORT "+this.address().port)});`,
    );
    const unrelated = idle();
    const projects = [{ id: "project", name: "Project", path: cwd }];
    const service = new DevServersService({
      discovery: new DevServerDiscovery({ commandTimeoutMs: 30_000 }),
      startScanMs: 20_000,
      ...(windows ? {} : { shellProfile: { id: "sh", name: "sh", kind: "sh", path: "/bin/sh" } }),
    });
    const started = (await service.handle(
      "devServers.start",
      { command: "node server.cjs", projectId: "project" },
      projects,
    )) as DevServerStartResult;
    const id = started.server!.id;
    const output = await vi.waitFor(
      async () => {
        const logs = (await service.handle("devServers.logs", { id }, projects)) as {
          output: string;
        };
        expect(logs.output.match(/PID \d+/g)).toHaveLength(2);
        expect(logs.output).toMatch(/PORT \d+/);
        return logs.output;
      },
      { timeout: 20_000, interval: 50 },
    );
    const pids = [...output.matchAll(/PID (\d+)/g)].map((match) => Number(match[1]));
    for (const pid of [...pids, started.server!.process!.pid]) ownedPids.add(pid);

    const stopped = (await service.handle("devServers.stop", { id }, projects)) as DevServerStop;

    expect(stopped).toMatchObject({ state: "stopped", requiresForce: false });
    expect(stopped.affectedPorts).toEqual([Number(/PORT (\d+)/.exec(output)![1])]);
    await vi.waitFor(() => expect([...ownedPids].filter(alive)).toEqual([]), { timeout: 5_000 });
    ownedPids.clear();
    expect(alive(unrelated.pid!)).toBe(true);
  }, 90_000);
});

describe.runIf(windows)("Windows tree termination", () => {
  const birthOf = async (pid: number) =>
    (await new DevServerDiscovery({ commandTimeoutMs: 30_000 }).identity(pid))!.startedAt;
  const run = (script: string) =>
    new Promise<string>((resolve, reject) =>
      execFile(
        "powershell.exe",
        powershellArgs(`$ProgressPreference='SilentlyContinue'\n${script}`),
        { windowsHide: true, timeout: 30_000, env: powershellEnvironment() },
        (error, stdout, stderr) => (error ? reject(new Error(stderr)) : resolve(stdout)),
      ),
    );
  const request = (pid: number, startedAt: string) => ({
    roots: [{ pid, startedAt }],
    tree: true,
    force: false,
    graceMs: 0,
  });

  it("leaves a process alone when its PID now has another start time", async () => {
    const child = idle();
    const birth = await birthOf(child.pid!);
    const stale = `${BigInt(birth) - 1n}`;
    const result = parseTreeTermination(
      await run(windowsTreeTerminationScript(request(child.pid!, stale), process.pid)),
    );
    expect(result).toMatchObject({ stopped: [], alive: [] });
    expect(alive(child.pid!)).toBe(true);
  }, 60_000);

  it("spares an orphan whose dead parent's PID was reused by the server", async () => {
    // The process table names the older process as a child of the younger server.
    const orphan = idle();
    const orphanBirth = await birthOf(orphan.pid!);
    const server = idle();
    const serverBirth = await birthOf(server.pid!);
    const table = `function Get-CimInstance { @([pscustomobject]@{ProcessId=${orphan.pid};ParentProcessId=${server.pid};CreationDate=[DateTime]::new(${orphanBirth},'Utc')}) }`;
    const result = parseTreeTermination(
      await run(
        `${table}\n${windowsTreeTerminationScript(request(server.pid!, serverBirth), process.pid)}`,
      ),
    );
    expect(result.stopped).toEqual([{ pid: server.pid, startedAt: serverBirth }]);
    expect(alive(orphan.pid!)).toBe(true);
  }, 60_000);

  it("signals nothing when a tree member cannot be verified", async () => {
    const server = idle();
    const birth = await birthOf(server.pid!);
    const table = `function Get-CimInstance { @([pscustomobject]@{ProcessId=${process.ppid};ParentProcessId=${server.pid};CreationDate=$null}) }`;
    await expect(
      run(`${table}\n${windowsTreeTerminationScript(request(server.pid!, birth), process.pid)}`),
    ).rejects.toThrow("no process was signalled");
    expect(alive(server.pid!)).toBe(true);
  }, 60_000);

  it("reads the process table again when Windows cancels the query, and only then", async () => {
    // Windows cancels a query while others run; one busy moment must not fail the stop.
    const table = (error: string, failures: number) =>
      `$script:queries=0;function Get-CimInstance { $script:queries++;if($script:queries -le ${failures}){Write-Error -ErrorId '${error}' -Message "refused $script:queries"} }`;
    const server = idle();
    const birth = await birthOf(server.pid!);
    const script = windowsTreeTerminationScript(request(server.pid!, birth), process.pid);
    await expect(run(`${table("HRESULT 0x80041003,Denied", 1)}\n${script}`)).rejects.toThrow(
      "refused 1",
    );
    expect(alive(server.pid!)).toBe(true);
    const result = parseTreeTermination(
      await run(`${table("HRESULT 0x80041032,Cancelled", 2)}\n${script}`),
    );
    expect(result.stopped).toEqual([{ pid: server.pid, startedAt: birth }]);
  }, 60_000);

  it("refuses the Host itself and malformed identities before running anything", () => {
    expect(() => windowsTreeTerminationScript(request(process.pid, "1"), process.pid)).toThrow(
      "host process",
    );
    expect(() => windowsTreeTerminationScript(request(5, "1';kill"), process.pid)).toThrow(
      "identity",
    );
  });
});
