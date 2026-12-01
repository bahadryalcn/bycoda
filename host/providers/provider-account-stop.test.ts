import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HostChildBackend } from "../child-backend";
import type { ProviderChild } from "./provider-child";
import { ProviderAccountStop, spawnAccount } from "./provider-account-stop";

let directory: string;
let backend: HostChildBackend;
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bycoda-account-stop-"));
  await writeFile(join(directory, "cli.cjs"), "setInterval(() => {}, 1000)");
  backend = new HostChildBackend();
});
afterEach(async () => {
  await backend.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 5 });
});

const start = (sessionId: string, binaryProvider: string, purpose?: string) =>
  backend.invoke("harness_spawn", {
    sessionId,
    command: join(directory, "cli.cjs"),
    args: [],
    cwd: directory,
    binaryProvider,
    purpose,
  });

it("stops chats and text prompts of the account, and only those, before the work runs", async () => {
  const exits: string[] = [];
  await backend.listen<{ sessionId: string }>("harness-exit", ({ payload }) => {
    exits.push(payload.sessionId);
  });
  await start("chat", "codex");
  await start("text", "codex", "utility");
  await start("other", "claude");
  const result = await backend.invoke("harness_with_account_stopped", {
    account: { provider: "codex", id: "default" },
    work: async () => {
      expect([...exits].sort()).toEqual(["chat", "text"]);
      await expect(start("late", "codex")).rejects.toThrow("being removed");
      return "done";
    },
  });
  expect(result).toBe("done");
  expect(exits).not.toContain("other");
  await start("after", "codex");
}, 30_000);

it("cancels a CLI that is still starting when the removal begins", async () => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let reached!: () => void;
  const waiting = new Promise<void>((resolve) => (reached = resolve));
  const starting = backend.invoke("harness_spawn", {
    sessionId: "starting",
    command: join(directory, "cli.cjs"),
    args: [],
    cwd: directory,
    binaryProvider: "codex",
    beforeSpawn: () => {
      reached();
      return held;
    },
  });
  const refused = expect(starting).rejects.toThrow("being removed");
  await waiting;
  await backend.invoke("harness_with_account_stopped", {
    account: { provider: "codex", id: "default" },
    work: async () => {
      release();
      await refused;
    },
  });
});

it("opens the account again after work that failed, and runs one removal at a time", async () => {
  const stop = new ProviderAccountStop(
    () => [],
    async () => {},
  );
  const account = { provider: "claude", id: "account-work" };
  await expect(
    stop.run(account, async () => {
      await expect(stop.run(account, async () => {})).rejects.toThrow("being removed");
      throw new Error("Keychain");
    }),
  ).rejects.toThrow("Keychain");
  expect(() => stop.assertOpen(account)).not.toThrow();
});

it.each([
  ["does not stop in time", () => new Promise<void>(() => {})],
  ["cannot be stopped", () => Promise.reject(new Error("no"))],
])("refuses and runs no work when a process %s", async (_name, retire) => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const child = {} as ProviderChild;
  const stop = new ProviderAccountStop(() => [child], retire, 20);
  const account = { provider: "claude", id: "account-work" };
  stop.own(child, account);
  const work = vi.fn(async () => {});
  await expect(stop.run(account, work)).rejects.toThrow("Nothing was removed");
  expect(work).not.toHaveBeenCalled();
});

it("names the account a spawn runs under", () => {
  expect(spawnAccount({ binaryProvider: "grok" })).toEqual({ provider: "grok", id: "default" });
  expect(
    spawnAccount({ binaryProvider: "codex", account: { provider: "codex", id: "account-work" } }),
  ).toEqual({ provider: "codex", id: "account-work" });
  expect(spawnAccount({})).toBeUndefined();
});
