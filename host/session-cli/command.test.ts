import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SendTurnInput } from "../../src/integrations/harness/core/types";
import { HostEngine } from "../engine";
import { createHostServer } from "../server";
import { SessionQueues } from "../sessions/session-queue";
import { HostStore } from "../store";
import { runSessionCommand } from "./command";

const modelProbe = vi.hoisted(() => vi.fn());
// Model discovery never inspects the developer's real provider installation or accounts.
vi.mock("../providers/provider-accounts", async (original) => {
  const module = await original<typeof import("../providers/provider-accounts")>();
  return { ...module, hostProviderAccounts: () => module.hostProviderAccounts([]) };
});
vi.mock("../../src/integrations/harness/providers/codex/codexCatalog", async (original) => ({
  ...(await original<
    typeof import("../../src/integrations/harness/providers/codex/codexCatalog")
  >()),
  discoverCodexModels: modelProbe,
  refreshCodexCatalog: async () => {},
}));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Turn = { input: SendTurnInput; finish: () => void };

async function fixture() {
  modelProbe.mockResolvedValue([{ id: "codex:test", name: "Fixture model" }]);
  const directory = mkdtempSync(join(tmpdir(), "bycoda-session-cli-"));
  const folder = join(directory, "project");
  mkdirSync(folder);
  const store = new HostStore(join(directory, "host.db"));
  const turns: Turn[] = [];
  /** What the provider does as soon as a turn starts; unset leaves it running. */
  const behavior: { onTurn?: (turn: Turn) => void } = {};
  const stop = async () => turns.at(-1)?.finish();
  const engine = new HostEngine(store, {
    codex: {
      send: (input: SendTurnInput) =>
        new Promise<void>((finish) => {
          const turn = { input, finish };
          turns.push(turn);
          behavior.onTurn?.(turn);
        }),
      stop,
      cancel: stop,
      retireOriginal: stop,
      bind() {},
      approve() {},
      answer() {},
    },
  });
  const project = await engine.openProject(folder);
  const server = await createHostServer(engine, ["codex"]);
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  writeFileSync(
    join(directory, "running.json"),
    JSON.stringify({
      pid: process.pid,
      port: (server.address() as AddressInfo).port,
      secret: "fixture",
    }),
  );
  cleanups.push(async () => {
    for (const turn of turns) turn.finish();
    server.closeAllConnections();
    await new Promise<void>((done) => server.close(() => done()));
    await server.closeResources();
    await engine.close();
    await store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 5 });
  });
  const run = async (args: string[], cwd = folder) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runSessionCommand({
      args,
      directory,
      cwd,
      readStdin: async () => "from stdin",
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
    });
    return { code, out, err: err.join("\n") };
  };
  const credentials = async () =>
    (await store.db.prepare("SELECT name FROM devices").all()).map((row) => String(row.name));
  return { directory, folder, store, engine, project, turns, behavior, run, credentials };
}

const reply = (text: string) => (turn: Turn) => {
  turn.input.onEvent({ type: "message.delta", text });
  turn.input.onEvent({ type: "message.completed" });
  turn.finish();
};

it("prints only the id on start, keeps the title and leaves no credential", async () => {
  const f = await fixture();
  const started = await f.run(["start", "-", "--title", "Fix the login"]);
  expect(started.code).toBe(0);
  expect(started.out).toHaveLength(1);
  const [id] = started.out;
  const saved = await f.store.session(id!);
  expect(saved.projectId).toBe(f.project.id);
  expect(saved.session.title).toContain("Fix the login");
  expect(saved.session.runtimeMode).toBe("supervised");
  await vi.waitFor(() => expect(f.turns).toHaveLength(1));
  expect(f.turns[0]!.input.text).toContain("from stdin");
  expect(await f.credentials()).toEqual([]);

  const listed = await f.run(["list", "--project", f.project.id, "--json"]);
  expect(JSON.parse(listed.out[0]!).sessions).toEqual([
    expect.objectContaining({ sessionId: id, status: "running" }),
  ]);
});

it("waits for the reply and exits by how the turn ended", async () => {
  const f = await fixture();
  f.behavior.onTurn = reply("All done.");
  const done = await f.run(["start", "Do it", "--wait"]);
  expect(done).toMatchObject({ code: 0, out: ["All done."] });

  f.behavior.onTurn = (turn) => {
    turn.input.onEvent({
      type: "approval.requested",
      requestId: 1,
      title: "Run a command",
    });
  };
  const asked = await f.run(["start", "Ask me", "--wait", "--json"]);
  expect(asked.code).toBe(2);
  expect(JSON.parse(asked.out[0]!)).toMatchObject({ status: "needs-input", needsInput: true });

  f.behavior.onTurn = undefined;
  const id = (await f.run(["start", "Slow"])).out[0]!;
  const slow = await f.run(["wait", id, "--timeout", "0.6"]);
  expect(slow.code).toBe(3);
  expect(await f.credentials()).toEqual([]);
});

it("queues a message behind the running turn and waits for its own reply", async () => {
  const f = await fixture();
  const id = (await f.run(["start", "First"])).out[0]!;
  await vi.waitFor(() => expect(f.turns).toHaveLength(1));

  const queued = await f.run(["send", id, "Second", "--json"]);
  expect(JSON.parse(queued.out[0]!)).toEqual({ sessionId: id, delivery: "queued" });
  expect(f.turns).toHaveLength(1);

  f.behavior.onTurn = reply("Second answer.");
  const waiting = f.run(["send", id, "Third", "--wait"]);
  reply("First answer.")(f.turns[0]!);
  const result = await waiting;
  expect(result).toMatchObject({ code: 0, out: ["Second answer."] });
  await vi.waitFor(() => expect(f.turns).toHaveLength(3));
  expect(f.turns[1]!.input.text).toContain("Second");
  expect(f.turns[2]!.input.text).toContain("Third");

  const shown = await f.run(["show", id, "--messages", "1"]);
  expect(shown.out).toEqual(["[assistant]\nSecond answer.\n"]);
});

it("queues the message when a turn starts just before the send", async () => {
  const f = await fixture();
  f.behavior.onTurn = reply("First answer.");
  const id = (await f.run(["start", "First", "--wait", "--json"])).out.map(
    (line) => JSON.parse(line).sessionId as string,
  )[0]!;
  f.behavior.onTurn = undefined;

  // The queue is read last, after the conversation showed as idle.
  const read = SessionQueues.prototype.get;
  const spy = vi.spyOn(SessionQueues.prototype, "get").mockImplementationOnce(async function (
    this: SessionQueues,
    sessionId,
  ) {
    const queue = await read.call(this, sessionId);
    await f.engine.command({ type: "send", commandId: "owner-turn", sessionId: id, text: "Owner" });
    return queue;
  });
  try {
    const sent = await f.run(["send", id, "Terminal", "--json"]);
    expect(JSON.parse(sent.out[0]!)).toEqual({ sessionId: id, delivery: "queued" });
  } finally {
    spy.mockRestore();
  }
  await vi.waitFor(() => expect(f.turns).toHaveLength(2));
  expect(f.turns[1]!.input.text).toContain("Owner");
});

it("refuses a folder that is not a project without naming others, and revokes anyway", async () => {
  const f = await fixture();
  const refused = f.run(["start", "Hi"], f.directory);
  await expect(refused).rejects.toThrow("Open the project in bycoda first");
  await expect(refused).rejects.not.toThrow(f.folder);
  await expect(f.run(["start", "Hi", "--effort", "max"])).rejects.toThrow("does not offer effort");
  expect(f.turns).toHaveLength(0);
  expect(await f.credentials()).toEqual([]);
});

it("removes the credential a killed command left behind", async () => {
  const f = await fixture();
  await f.store.issueDevice("bycoda terminal session command (pid 2147483646)");
  await f.store.issueDevice("Laptop");
  await f.run(["list"]);
  expect(await f.credentials()).toEqual(["Laptop"]);
});

it("says how to start a Host that is not running, without creating its directory", async () => {
  const directory = join(tmpdir(), `bycoda-session-cli-absent-${process.pid}`);
  await expect(
    runSessionCommand({
      args: ["list"],
      directory,
      cwd: tmpdir(),
      readStdin: async () => "",
      stdout: () => {},
      stderr: () => {},
    }),
  ).rejects.toThrow('Start it with "start"');
});
