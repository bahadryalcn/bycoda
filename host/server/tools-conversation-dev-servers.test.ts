import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";
import type { DevServerStartResult } from "../../src/features/host-tools/devServerTypes";
import { DevServersService, type DevServersOptions } from "../dev-servers/dev-servers";
import { dispatchConversationTools } from "./tools-conversation";

const cwd = process.cwd();
const managed = { pid: 101, startedAt: "101", name: "node" };
const external = { pid: 202, startedAt: "202", name: "node" };

async function fixture() {
  const live = new Map([managed, external].map((item) => [item.pid, item]));
  const discovery = {
    listeners: vi.fn(async () =>
      [...live.values()].map((process) => ({
        process,
        endpoints: [{ address: "127.0.0.1", port: 4000 + process.pid, url: "" }],
      })),
    ),
    processes: vi.fn(async () => [...live.values()]),
    identity: vi.fn(async (pid: number) => live.get(pid)),
    signal: vi.fn(async ({ pid }: { pid: number }) => void live.delete(pid)),
    terminateTree: vi.fn(async ({ roots }: { roots: { pid: number; startedAt: string }[] }) => {
      for (const { pid } of roots) live.delete(pid);
      return { ports: [4101], stopped: roots, alive: [] };
    }),
  };
  const devServers = new DevServersService({
    discovery,
    shellProfile: null,
    startSettleMs: 0,
    spawnProcess: (() =>
      Object.assign(new EventEmitter(), {
        pid: managed.pid,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      })) as unknown as DevServersOptions["spawnProcess"],
  });
  const started = (await devServers.handle(
    "devServers.start",
    { command: "node server.js", projectId: "owner" },
    [{ id: "owner", name: "Owner", path: cwd }],
  )) as DevServerStartResult;
  const call = async (projectId: string, action: string, input: Record<string, unknown>) => {
    const principal = { kind: "session", projectId, sessionId: "session", provider: "codex" };
    const request: Record<string, unknown> = {
      conversationPrincipal: principal,
      params: { action, input },
      token: "token",
      tokenHash: "hash",
      endResult: async () => undefined,
    };
    await dispatchConversationTools(
      {
        conversationAccess: { authorization: () => ({}), principalForToken: async () => principal },
        engine: {
          store: {
            db: {
              withAuthorization: async (_scope: unknown, run: () => Promise<unknown>) => run(),
            },
            project: async (id: string) => ({ id, name: id, cwd }),
          },
        },
        inHost: async () => false,
        conversationDelegation: { agentRole: async () => "owner" },
        devServers,
      } as never,
      request as never,
    );
    return request.result;
  };
  discovery.listeners.mockClear();
  discovery.processes.mockClear();
  return { discovery, live, call, id: started.server!.id };
}

it.each(["devServers.stop", "devServers.kill"])(
  "runs %s on this project's managed server without scanning the machine",
  async (action) => {
    const { discovery, call, id } = await fixture();
    expect(await call("owner", action, { id })).toMatchObject({ state: "stopped" });
    expect(discovery.processes).not.toHaveBeenCalled();
    expect(discovery.listeners).not.toHaveBeenCalled();
  },
);

it.each(["devServers.stop", "devServers.kill", "devServers.restart", "devServers.logs"])(
  "refuses %s on a managed server of another project",
  async (action) => {
    const { discovery, live, call, id } = await fixture();
    await expect(call("other", action, { id })).rejects.toThrow("belongs to another project");
    expect(discovery.terminateTree).not.toHaveBeenCalled();
    expect(discovery.signal).not.toHaveBeenCalled();
    expect(live.has(managed.pid)).toBe(true);
  },
);

it("still checks the project of a process the Host did not start", async () => {
  const { discovery, live, call } = await fixture();
  const { pid, startedAt } = external;
  await expect(
    call("owner", "devServers.stop", {
      id: `external:${pid}:${startedAt}`,
      identity: { pid, startedAt },
    }),
  ).rejects.toThrow("no verified project association");
  expect(discovery.processes).toHaveBeenCalled();
  expect(discovery.signal).not.toHaveBeenCalled();
  expect(live.has(pid)).toBe(true);
});
