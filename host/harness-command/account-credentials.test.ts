import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { providerAccountEnvironment } from "../providers/provider-accounts";
import {
  claudeKeychainService,
  deleteClaudeKeychain,
  type KeychainRemoval,
} from "../usage/limits-keychain";
import { removeProviderAccountCredentials } from "./account-credentials";
import { HarnessCommandService } from "./harness-command-service";

let root: string;
let dir: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "bycoda-account-removal-"));
  dir = join(root, "provider-accounts", "claude", "account-work");
  await mkdir(dir, { recursive: true });
  vi.stubEnv("BYCODA_DESKTOP_DB", "");
  vi.stubEnv("BYCODA_DESKTOP_DATA_DIR", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const noBinary = () => Promise.reject(new Error("no CLI expected"));
const missing =
  "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.";

/** A fake `security` that records its calls and whether the profile folder still existed. */
function keychain(...results: KeychainRemoval[]) {
  const calls: { args: string[]; timeoutMs: number; folder: boolean }[] = [];
  return {
    calls,
    platform: "darwin",
    run: async (args: string[], timeoutMs: number): Promise<KeychainRemoval> => {
      calls.push({ args, timeoutMs, folder: existsSync(dir) });
      return results.shift() ?? { kind: "done" };
    },
  };
}
const remove = (
  store: ReturnType<typeof keychain>,
  provider: "claude" | "codex" = "claude",
  accountId = "account-work",
) => removeProviderAccountCredentials({ provider, accountId }, noBinary, store);

it("removes the Keychain item of the exact folder Claude ran in, then the folder", async () => {
  const environment = await providerAccountEnvironment({ provider: "claude", id: "account-work" });
  const store = keychain();
  await remove(store);
  const service = claudeKeychainService(environment!.set.CLAUDE_SECURESTORAGE_CONFIG_DIR!);
  expect(service).toMatch(/^Claude Code-credentials-[0-9a-f]{8}$/);
  expect(store.calls).toEqual([
    { args: ["delete-generic-password", "-s", service], timeoutMs: 5_000, folder: true },
  ]);
  expect(existsSync(dir)).toBe(false);
});

it.each<[KeychainRemoval, string]>([
  [{ kind: "failed", detail: "User interaction is not allowed." }, "interaction is not allowed"],
  [{ kind: "timeout" }, "security timed out"],
])("keeps the profile when the Keychain refuses, and a retry removes both", async (first, text) => {
  const store = keychain(first);
  await expect(remove(store)).rejects.toThrow(text);
  expect(existsSync(dir)).toBe(true);
  await remove(store);
  expect(store.calls).toHaveLength(2);
  expect(existsSync(dir)).toBe(false);
});

it("removes the folder when the Keychain has no such item", async () => {
  await remove(keychain({ kind: "failed", detail: missing }));
  expect(existsSync(dir)).toBe(false);
});

it("removes nothing when the account's running CLIs cannot be stopped", async () => {
  const invoke = vi.fn(async () => Promise.reject(new Error("Nothing was removed.")));
  const service = new HarnessCommandService({
    backend: { invoke },
    directory: root,
    activeBinaries: () => ({}) as never,
  });
  await expect(
    service.execute({
      command: "account.credentials.remove",
      args: { provider: "codex", accountId: "account-work" },
    }),
  ).rejects.toThrow("Nothing was removed");
  expect(invoke).toHaveBeenCalledWith("harness_with_account_stopped", {
    account: { provider: "codex", id: "account-work" },
    work: expect.any(Function),
  });
  expect(existsSync(dir)).toBe(true);
});

it("removes the Keychain item of a profile whose folder is already gone", async () => {
  await rm(dir, { recursive: true });
  const store = keychain();
  await remove(store);
  expect(store.calls.map(({ args }) => args[2])).toEqual([claudeKeychainService(dir)]);
});

it("leaves the Keychain alone off macOS, for other providers and for linked profiles", async () => {
  const store = keychain();
  await remove(store, "codex");
  await remove(store, "claude", "terminal-work");
  await remove({ ...store, platform: "linux" });
  expect(store.calls).toEqual([]);
  expect(existsSync(dir)).toBe(false);
});

it("names the service by the NFC form and never deletes the unsuffixed one", async () => {
  const store = keychain();
  await deleteClaudeKeychain("/tmp/profile", store);
  await deleteClaudeKeychain("/tmp/café", store);
  await deleteClaudeKeychain("/tmp/café", store);
  const services = store.calls.map(({ args }) => args[2]);
  expect(services[0]).toBe("Claude Code-credentials-902e721c");
  expect(services[1]).toBe(services[2]);
  await expect(deleteClaudeKeychain("", store)).rejects.toThrow("profile folder");
  expect(store.calls).toHaveLength(3);
});
