import { lstat, rm, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { desktopDataDirs } from "../providers/desktop-data-dirs";
import {
  invalidateAntigravityEvidence,
  managedAccountDir,
  providerAccountDir,
  providerAccountEnvironment,
} from "../providers/provider-accounts";
import { providerLaunch } from "../process";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";
import { deleteClaudeKeychain, type KeychainRemover } from "../usage/limits-keychain";

const SIGN_OUT_DEADLINE_MS = 30_000;
const TERMINAL_PREFIX = "terminal-";

type RemoveArgs = {
  provider: "claude" | "codex" | "grok" | "antigravity";
  accountId: string;
  credentialsOnly?: boolean;
};

/** Forgets a linked terminal profile; the folder it points at belongs to the user and stays. */
async function disconnectTerminalProfile(provider: string, accountId: string): Promise<void> {
  for (const root of await desktopDataDirs()) {
    const file = join(root, "terminal-profiles.json");
    const read = await readStateFile(file, (text) => JSON.parse(text) as Record<string, unknown>, {
      quarantine: false,
    }).catch(() => undefined);
    const registry = read?.value;
    const key = `${provider}:${accountId}`;
    if (!registry || !(key in registry)) continue;
    delete registry[key];
    await writeFileAtomic(file, `${JSON.stringify(registry, null, 2)}\n`);
  }
}

/**
 * Host side of `provider_account_remove`. The default profile and `credentialsOnly` sign out
 * through the provider CLI itself (it clears its own credential store, keychains included, and
 * the shared CLI home with its settings and history is never deleted). A named profile's
 * directory is removed, after its macOS Keychain item when it is a Claude profile.
 * `resolveBinary` is the Host's resolved provider executable. The caller has stopped the
 * account's running CLIs (`ProviderAccountStop`).
 */
export async function removeProviderAccountCredentials(
  args: RemoveArgs,
  resolveBinary: (provider: RemoveArgs["provider"]) => Promise<string>,
  keychain: { platform?: string; run?: KeychainRemover } = {},
): Promise<null> {
  const { provider, accountId } = args;
  if (accountId.startsWith(TERMINAL_PREFIX)) {
    if (args.credentialsOnly)
      throw new Error("Sign out of linked terminal profiles from the terminal");
    await disconnectTerminalProfile(provider, accountId);
    return null;
  }
  if (accountId === "default" || args.credentialsOnly) {
    const binary = await resolveBinary(provider);
    const launch = await providerLaunch(
      binary,
      provider === "claude" ? ["auth", "logout"] : ["logout"],
    );
    const environment = await providerAccountEnvironment({ provider, id: accountId });
    const env: NodeJS.ProcessEnv = { ...process.env, ...environment?.set };
    for (const name of environment?.remove ?? []) delete env[name];
    try {
      await execFileAsync(launch.command, launch.args, {
        timeout: SIGN_OUT_DEADLINE_MS,
        windowsHide: true,
        cwd: homedir(),
        env,
        input: "",
        encoding: "utf8",
      });
    } catch {
      // The CLI's output can carry key details; never forward it.
      throw new Error(`Could not sign out of the ${provider} CLI profile`);
    }
    if (provider === "antigravity") invalidateAntigravityEvidence();
    return null;
  }
  const roots = await desktopDataDirs();
  const dir = await providerAccountDir(provider, accountId, roots);
  if (provider === "claude") {
    // Before the folder: a failed removal keeps the profile, so the owner can retry it. The folder
    // can already be gone (a cancelled sign-in takes its folder back) while the item remains.
    const selectors = dir
      ? [dir]
      : roots.map((root) => managedAccountDir(root, provider, accountId));
    for (const selector of selectors) await deleteClaudeKeychain(selector, keychain);
  }
  if (!dir) return null;
  if (provider === "antigravity") invalidateAntigravityEvidence(dir);
  const info = await lstat(dir);
  if (info.isSymbolicLink() || info.isFile()) await unlink(dir);
  else await rm(dir, { recursive: true, force: true });
  return null;
}
