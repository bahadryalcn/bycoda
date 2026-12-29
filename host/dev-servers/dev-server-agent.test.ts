import { mkdtempSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { DevServerStartResult } from "../../src/features/host-tools/devServerTypes";
import { closeSpawnWorker } from "../execution/spawn-worker";
import { DevServerDiscovery } from "./dev-server-discovery";
import { DevServersService } from "./dev-servers";

const agent = { owner: "project\0mine" };
const other = { owner: "project\0theirs" };
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const undo of cleanup.splice(0).reverse()) await undo();
  await closeSpawnWorker();
});

/** A server of someone else that must keep answering, whatever the agent does. */
async function holdPort() {
  const server: Server = createServer((_request, response) => response.end("theirs"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  cleanup.push(() => new Promise((done) => server.close(done)));
  return (server.address() as AddressInfo).port;
}
const read = async (port: number) => {
  const response = await fetch(`http://127.0.0.1:${port}`, { headers: { connection: "close" } });
  return await response.text();
};
const answers = (port: number, text: string) =>
  vi.waitFor(async () => expect(await read(port)).toBe(text), { timeout: 15_000, interval: 50 });

function fixture() {
  const cwd = mkdtempSync(join(tmpdir(), "bycoda-agent-server-"));
  writeFileSync(
    join(cwd, "server.cjs"),
    `const port=Number(process.argv[2]||process.env.PORT);
require("node:http").createServer((q,r)=>r.end("agent")).listen(port,"127.0.0.1",()=>console.log("up "+port));`,
  );
  const projects = [{ id: "project", name: "Project", path: cwd }];
  const service = new DevServersService({
    discovery: new DevServerDiscovery({ commandTimeoutMs: 30_000 }),
    startScanMs: 20_000,
    // Returns at the first endpoint or port error; a slow machine only needs longer.
    startSettleMs: 15_000,
    scanTimeoutMs: 60_000,
    ...(process.platform === "win32"
      ? {}
      : { shellProfile: { id: "sh", name: "sh", kind: "sh", path: "/bin/sh" } }),
  });
  cleanup.push(
    () => rm(cwd, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
    // It reports a server that crashed by itself as unverified; the cases assert what they stop.
    () => service.close().catch(() => undefined),
  );
  const start = async (command: string, expectedPort?: number, by?: typeof agent) =>
    (await service.handle(
      "devServers.start",
      { projectId: "project", command, ...(expectedPort === undefined ? {} : { expectedPort }) },
      projects,
      undefined,
      by,
    )) as DevServerStartResult;
  return { service, projects, start };
}

const portOf = (result: DevServerStartResult) =>
  Number(/PORT\D+(\d+)|server\.cjs (\d+)/.exec(result.server!.command!)!.slice(1).find(Boolean));

it("starts on a free port in the same call and leaves the taken port's owner running", async () => {
  const taken = await holdPort();
  const { start } = fixture();
  const result = await start(`node server.cjs ${taken}`, taken, agent);
  expect(result.conflict).toBeUndefined();
  expect(result.note).toContain(`Port ${taken} was in use`);
  expect(portOf(result)).toBeGreaterThan(taken);
  await answers(portOf(result), "agent");
  expect(await read(taken)).toBe("theirs");
  // Asking again answers with the same server instead of a second copy.
  const again = await start(`node server.cjs ${taken}`, taken, agent);
  expect(again.server!.id).toBe(result.server!.id);
}, 90_000);

it("moves a command whose own output reports the taken port", async () => {
  const taken = await holdPort();
  const { service, projects, start } = fixture();
  const result = await start(`node server.cjs ${taken}`, undefined, agent);
  expect(result.server!.state).not.toBe("error");
  await answers(portOf(result), "agent");
  // The failed first process leaves no dead entry in the owner's Servers list.
  const { servers } = await service.list(projects, true);
  expect(servers.filter((server) => server.managed).map((server) => server.id)).toEqual([
    result.server!.id,
  ]);
}, 90_000);

it("reports the conflict when the command cannot be moved, and to the owner's own start", async () => {
  const taken = await holdPort();
  const { start } = fixture();
  const fixed = `node -e "require('net').createServer().listen(+'${String(taken).split("").join("'+'")}','127.0.0.1')"`;
  const stuck = await start(fixed, undefined, agent);
  expect(stuck.server!.state).toBe("error");
  expect(stuck.note).toBeUndefined();

  const owner = await start(`node server.cjs ${taken}`, taken);
  expect(owner).toMatchObject({ conflict: { port: taken } });
  expect(owner.server).toBeUndefined();
  expect(await read(taken)).toBe("theirs");
}, 90_000);

it("stops only the servers this conversation started", async () => {
  const { service, projects, start } = fixture();
  // Ports nobody holds: each is taken once and given back.
  const free = async () => {
    const port = await holdPort();
    await cleanup.pop()!();
    return port;
  };
  const [first, second, owner, theirs] = [await free(), await free(), await free(), await free()];
  await start(`node server.cjs ${first}`, first, agent);
  await start(`node server.cjs ${second}`, second, agent);
  const users = await start(`node server.cjs ${owner}`, owner);
  await start(`node server.cjs ${theirs}`, theirs, other);
  // Restarting the owner's server must not make it the agent's.
  const restarted = (await service.handle(
    "devServers.restart",
    { id: users.server!.id },
    projects,
    undefined,
    agent,
  )) as DevServerStartResult;
  expect(restarted.server!.state).not.toBe("error");
  for (const port of [first, second, owner, theirs]) await answers(port, "agent");
  const stopped = await service.stopStartedBy(agent, projects);
  expect(stopped.map((server) => server.state)).toEqual(["stopped", "stopped"]);
  await expect(read(first)).rejects.toThrow();
  await expect(read(second)).rejects.toThrow();
  expect(await read(owner)).toBe("agent");
  expect(await read(theirs)).toBe("agent");
  expect(await service.stopStartedBy(agent, projects)).toEqual([]);
}, 120_000);
