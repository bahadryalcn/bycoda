import { readFile, readdir, realpath, stat, symlink, lstat, mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { desktopDataDirs } from "./desktop-data-dirs";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { providerLaunch, resolveProvider } from "../process";
import { providerAccountColorValue } from "../../src/features/providers/model/providerAccounts";
import { HostDomainRefusalError } from "../domains/context";

// Mirrors the desktop app's account profiles (src-tauri/src/harness.rs
// `provider_account_path`/`apply_provider_account` and
// src-tauri/src/provider_terminal_profiles.rs). A conversation's provider
// thread lives in its account's profile, so the host must run the CLI there.
const DEFAULT_ACCOUNT_ID = "default";
const TERMINAL_PREFIX = "terminal-";
const PROFILES = {
  claude: {
    label: "Claude",
    shared: ["CLAUDE_CONFIG_DIR", ".claude"],
    // Claude scopes its config and its macOS Keychain credential to these
    // exact strings; the desktop sets both to the same profile directory.
    set: ["CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR"],
    remove: ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN"],
  },
  codex: {
    label: "Codex",
    shared: ["CODEX_HOME", ".codex"],
    set: ["CODEX_HOME"],
    remove: ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
  },
  antigravity: {
    label: "Antigravity",
    set: ["HOME", "USERPROFILE"],
    remove: [
      "GEMINI_API_KEY",
      "GOOGLE_API_KEY",
      "GOOGLE_APPLICATION_CREDENTIALS",
      "GOOGLE_GENAI_USE_VERTEXAI",
      "AGY_ACCOUNT",
      "AGY_ADC_AUTH",
      "AGY_LLM_GATEWAY_API_KEY",
      "ANTIGRAVITY_GEMINI_DIR",
      "ANTIGRAVITY_APP_DATA_DIR",
      "GEMINI_HOME",
    ],
  },
  grok: {
    label: "Grok Build",
    shared: ["GROK_HOME", ".grok"],
    set: ["GROK_HOME"],
    remove: ["XAI_API_KEY", "GROK_DEPLOYMENT_KEY"],
  },
} as const;

type ProfileProvider = keyof typeof PROFILES;
const PROFILE_PROVIDERS = Object.keys(PROFILES) as ProfileProvider[];

export function isProfileProvider(provider: unknown): provider is ProfileProvider {
  return typeof provider === "string" && Object.hasOwn(PROFILES, provider);
}

export type ProviderAccountEnvironment = {
  set: Record<string, string>;
  remove: string[];
};
export type HostProviderAccountCatalog = Partial<
  Record<
    ProfileProvider,
    {
      id: string;
      label: string;
      color: string;
      kind?: "personal" | "work" | "shared";
      derivedKind?: "personal" | "work";
      /** Another listed profile holds the same sign-in; clients list that sign-in once. */
      duplicateOf?: string;
    }[]
  >
>;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const MAX_CATALOG_ACCOUNTS = 128;

/** Same stable automatic colour the desktop shows for an account the owner has not recoloured. */
function accountColor(provider: ProfileProvider, id: string): string {
  return providerAccountColorValue({ provider, id });
}

async function readTerminalProfilesRegistry(root: string): Promise<Record<string, unknown> | null> {
  const registry = join(root, "terminal-profiles.json");
  const registrySize = (await stat(registry).catch(() => null))?.size;
  if (registrySize === undefined || registrySize > 256 * 1024) return null;
  const raw = await readFile(registry, "utf8").catch(() => null);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    /* Malformed registry grants no account selection. */
    return null;
  }
}

/** Safe Host-machine inventory only. An account is listed only with signed-in
 * evidence, checked as a boolean. No credential contents, auth output, email,
 * external profile path or renderer-side account metadata is returned or logged. */
export async function hostProviderAccounts(
  givenRoots?: string[],
  env: NodeJS.ProcessEnv = process.env,
  providers: readonly ProfileProvider[] = PROFILE_PROVIDERS,
): Promise<HostProviderAccountCatalog> {
  const roots = givenRoots ?? (await desktopDataDirs());
  const uniqueRoots = [...new Set(roots)].slice(0, 16);
  const registries = await Promise.all(uniqueRoots.map(readTerminalProfilesRegistry));
  const entries = await Promise.all(
    providers.map(async (provider) => {
      const ids = new Set<string>();
      for (let rootIndex = 0; rootIndex < uniqueRoots.length; rootIndex++) {
        const root = uniqueRoots[rootIndex]!;
        const dirEntries = await readdir(join(root, "provider-accounts", provider), {
          withFileTypes: true,
        }).catch(() => []);
        const candidates = dirEntries
          .sort((a, b) => a.name.localeCompare(b.name))
          .filter(
            (entry) =>
              entry.name !== DEFAULT_ACCOUNT_ID &&
              !entry.name.startsWith(TERMINAL_PREFIX) &&
              ACCOUNT_ID.test(entry.name),
          );
        const evidence = await Promise.all(
          candidates.map((entry) =>
            hasSignedInEvidence(provider, join(root, "provider-accounts", provider, entry.name)),
          ),
        );
        for (let index = 0; index < candidates.length; index++) {
          if (ids.size >= MAX_CATALOG_ACCOUNTS) break;
          if (evidence[index]) ids.add(candidates[index]!.name);
        }
        if (provider === "antigravity") continue;
        const registry = registries[rootIndex];
        if (registry) {
          const terminalCandidates = Object.keys(registry)
            .sort()
            .flatMap((key) => {
              const id = key.startsWith(`${provider}:`) ? key.slice(provider.length + 1) : "";
              const path = registry[key];
              return id.startsWith(TERMINAL_PREFIX) &&
                ACCOUNT_ID.test(id) &&
                typeof path === "string"
                ? [{ id, path }]
                : [];
            });
          const terminalEvidence = await Promise.all(
            terminalCandidates.map((item) => hasSignedInEvidence(provider, item.path)),
          );
          for (let index = 0; index < terminalCandidates.length; index++) {
            if (ids.size >= MAX_CATALOG_ACCOUNTS) break;
            if (terminalEvidence[index]) ids.add(terminalCandidates[index]!.id);
          }
        }
      }
      const duplicates =
        provider === "claude" ? await claudeDuplicates([...ids].sort(), roots, env) : undefined;
      const duplicateOf = (id: string) => {
        const original = duplicates?.get(id);
        return original ? { duplicateOf: original } : {};
      };
      return [
        provider,
        [
          {
            id: DEFAULT_ACCOUNT_ID,
            label: "Host default",
            color: accountColor(provider, DEFAULT_ACCOUNT_ID),
            ...duplicateOf(DEFAULT_ACCOUNT_ID),
          },
          ...[...ids].sort().map((id, index) => ({
            id,
            label: `${PROFILES[provider].label} account ${index + 1}`,
            color: accountColor(provider, id),
            ...duplicateOf(id),
          })),
        ],
      ] as const;
    }),
  );
  return Object.fromEntries(entries);
}

/** Read-only validation before a configure transaction mutates its session. */
export async function assertHostProviderAccount(
  provider: string,
  id: string,
  roots?: string[],
): Promise<string | undefined> {
  if (!isProfileProvider(provider) || !ACCOUNT_ID.test(id))
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      "Invalid provider account ID",
    );
  if (id === DEFAULT_ACCOUNT_ID) return undefined;
  // Use the exact same resolution as actual provider CLI launch, without the
  // environment preparation's agent-link writes or any credential inspection.
  // Catalog truncation does not make an already known real profile invalid.
  if (!(await providerAccountDir(provider, id, roots)))
    throw new HostDomainRefusalError(
      "COMMAND_INVALID",
      "validation",
      false,
      "Provider account is not available on this Host",
    );
  return id;
}

async function isDirectory(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isDirectory() ?? false;
}

async function isFile(path: string): Promise<boolean> {
  return (await stat(path).catch(() => null))?.isFile() ?? false;
}

/** Claude keeps its macOS credential in Keychain, so its `.claude.json` identity is the evidence there. */
const MAX_CLAUDE_CONFIG_BYTES = 1024 * 1024;

/** The `oauthAccount` record of a Claude config file; never leaves this module. */
async function claudeOauthAccount(config: string): Promise<Record<string, unknown> | undefined> {
  const size = (await stat(config).catch(() => null))?.size;
  if (size === undefined || size > MAX_CLAUDE_CONFIG_BYTES) return undefined;
  const raw = await readFile(config, "utf8").catch(() => null);
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    const account =
      value && typeof value === "object"
        ? (value as Record<string, unknown>).oauthAccount
        : undefined;
    return account && typeof account === "object"
      ? (account as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Account and organization a Claude config is signed in to, compared for equality only. */
async function claudeSignIn(config: string): Promise<string | undefined> {
  const account = await claudeOauthAccount(config);
  const user = account?.accountUuid;
  if (typeof user !== "string" || !user) return undefined;
  const organization = account?.organizationUuid;
  return `${user}:${typeof organization === "string" ? organization : ""}`;
}

/**
 * Profiles signed in to the same Claude account as an earlier named profile, by profile ID, so
 * clients list that sign-in once. The CLI's own profile always gives way to a named one. Only
 * profile IDs are returned; the identities are never exposed.
 */
async function claudeDuplicates(
  ids: readonly string[],
  roots: string[],
  env: NodeJS.ProcessEnv,
): Promise<Map<string, string>> {
  const shared = env.CLAUDE_CONFIG_DIR;
  const signIns = await Promise.all([
    ...ids.map(async (id) => {
      const dir = await providerAccountDir("claude", id, roots);
      return { id, signIn: dir ? await claudeSignIn(join(dir, ".claude.json")) : undefined };
    }),
    claudeSignIn(join(shared || homedir(), ".claude.json")).then((signIn) => ({
      id: DEFAULT_ACCOUNT_ID,
      signIn,
    })),
  ]);
  const originals = new Map<string, string>();
  const duplicates = new Map<string, string>();
  for (const { id, signIn } of signIns) {
    if (!signIn) continue;
    const original = originals.get(signIn);
    if (original) duplicates.set(id, original);
    else originals.set(signIn, id);
  }
  return duplicates;
}

const ANTIGRAVITY_EVIDENCE_TTL_MS = 60_000;
const agyEvidenceCache = new Map<string, number>();
const agyEvidenceInFlight = new Map<string, Promise<boolean>>();
let agyEvidenceEpoch = 0;

const normalizeDirKey = (dir: string) =>
  process.platform === "win32" ? resolve(dir).toLowerCase() : resolve(dir);

async function agyCacheKey(dir: string): Promise<string> {
  const resolved = await realpath(dir).catch(() => resolve(dir));
  return normalizeDirKey(resolved);
}

/** Clears cached Antigravity sign-in evidence after account lifecycle changes. */
export function invalidateAntigravityEvidence(dir?: string): void {
  agyEvidenceEpoch++;
  if (!dir) {
    agyEvidenceCache.clear();
    agyEvidenceInFlight.clear();
    return;
  }
  const rawKey = normalizeDirKey(dir);
  agyEvidenceCache.delete(rawKey);
  agyEvidenceInFlight.delete(rawKey);
  void agyCacheKey(dir)
    .then((realKey) => {
      agyEvidenceCache.delete(realKey);
      agyEvidenceInFlight.delete(realKey);
    })
    .catch(() => undefined);
}

/**
 * Coalesces concurrent `agy login --status` inventory probes per resolved directory and caches
 * confirmed sign-in evidence briefly. Transient errors are never cached as confirmed sign-outs.
 */
async function hasAntigravitySignedInEvidence(dir: string): Promise<boolean> {
  if (!(await isDirectory(join(dir, ".gemini", "antigravity-cli")))) return false;
  const key = await agyCacheKey(dir);
  const checkedAt = agyEvidenceCache.get(key);
  if (checkedAt !== undefined && elapsedSince(checkedAt) < ANTIGRAVITY_EVIDENCE_TTL_MS) {
    return true;
  }
  if (checkedAt !== undefined) agyEvidenceCache.delete(key);
  const running = agyEvidenceInFlight.get(key);
  if (running) return running;
  const epoch = agyEvidenceEpoch;
  const probe = agyIdentity(dir)
    .then((identity) => {
      const signedIn = Boolean(identity);
      if (signedIn && agyEvidenceEpoch === epoch) agyEvidenceCache.set(key, monotonicNow());
      return signedIn;
    })
    .catch(() => false)
    .finally(() => {
      if (agyEvidenceInFlight.get(key) === probe) agyEvidenceInFlight.delete(key);
    });
  agyEvidenceInFlight.set(key, probe);
  return probe;
}

/** Whether a profile directory holds a sign-in. Returns a boolean only; contents are never returned. */
async function hasSignedInEvidence(provider: ProfileProvider, dir: string): Promise<boolean> {
  if (!(await isDirectory(dir))) return false;
  if (provider === "antigravity") return hasAntigravitySignedInEvidence(dir);
  if (provider === "claude") {
    if (await isFile(join(dir, ".credentials.json"))) return true;
    const email = (await claudeOauthAccount(join(dir, ".claude.json")))?.emailAddress;
    return typeof email === "string" && email.trim() !== "";
  }
  return isFile(join(dir, "auth.json"));
}

async function terminalProfile(root: string, provider: string, id: string) {
  const raw = await readFile(join(root, "terminal-profiles.json"), "utf8").catch(() => null);
  if (!raw) return null;
  try {
    const path = (JSON.parse(raw) as Record<string, unknown>)[`${provider}:${id}`];
    return typeof path === "string" && (await isDirectory(path)) ? path : null;
  } catch {
    return null;
  }
}

/** Where a managed profile lives under a data root, present or not. Claude's Keychain item is named after this exact string. */
export function managedAccountDir(root: string, provider: string, accountId: string): string {
  return join(root, "provider-accounts", provider, accountId);
}

/** The profile directory the desktop app uses for this account, if present here. */
export async function providerAccountDir(
  provider: string,
  accountId: string,
  givenRoots?: string[],
): Promise<string | null> {
  if (provider === "antigravity" && accountId.startsWith(TERMINAL_PREFIX)) return null;
  const roots = givenRoots ?? (await desktopDataDirs());
  for (const root of roots) {
    const dir = accountId.startsWith(TERMINAL_PREFIX)
      ? await terminalProfile(root, provider, accountId)
      : managedAccountDir(root, provider, accountId);
    if (provider === "antigravity" && dir && (await lstat(dir).catch(() => null))?.isSymbolicLink())
      throw new Error("Antigravity account home must be a private directory");
    if (dir && (await isDirectory(dir))) return dir;
  }
  return null;
}

/**
 * Creates the managed profile folder of an account the owner is signing in to from the accounts
 * UI. Only that explicit action may call this: a conversation whose account is missing must be
 * refused by `providerAccountEnvironment`, never given an empty profile. Returns the undo for a
 * folder this call created, or `null` when nothing was created. Thrown errors never name a path
 * (a filesystem failure is reported by its code).
 */
export async function createProviderAccountProfile(
  provider: string,
  accountId: string,
  givenRoots?: string[],
): Promise<(() => Promise<void>) | null> {
  if (!isProfileProvider(provider) || !ACCOUNT_ID.test(accountId))
    throw new Error("Invalid provider account ID");
  // The default profile is the CLI's own home; a linked terminal profile belongs to the user.
  if (accountId === DEFAULT_ACCOUNT_ID || accountId.startsWith(TERMINAL_PREFIX)) return null;
  const roots = givenRoots ?? (await desktopDataDirs());
  if (await providerAccountDir(provider, accountId, roots)) return null;
  const root = roots[0];
  if (!root) throw new Error("The bycoda data folder was not found");
  try {
    let parent = await realpath(root);
    // One level at a time: a link in between would put the profile outside the data folder.
    for (const name of ["provider-accounts", provider]) {
      parent = join(parent, name);
      await mkdir(parent).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
      const info = await lstat(parent);
      if (info.isSymbolicLink() || !info.isDirectory())
        throw new Error("The provider accounts folder is not a regular folder");
    }
    const dir = join(parent, accountId);
    await mkdir(dir, { mode: 0o700 });
    if (provider === "antigravity") invalidateAntigravityEvidence(dir);
    // Windows can keep a just-stopped CLI's files locked for a moment.
    return async () => {
      if (provider === "antigravity") invalidateAntigravityEvidence(dir);
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code) throw new Error(code);
    throw error;
  }
}

/** Added accounts get a link to the user's shared custom agents, as on the desktop. */
async function linkSharedAgents(shared: string, dir: string): Promise<void> {
  const source = join(shared, "agents");
  const link = join(dir, "agents");
  if (!(await isDirectory(source)) || (await lstat(link).catch(() => null))) return;
  const [a, b] = await Promise.all([
    realpath(shared).catch(() => shared),
    realpath(dir).catch(() => dir),
  ]);
  if (a === b) return;
  await symlink(source, link, process.platform === "win32" ? "junction" : "dir").catch((error) =>
    console.warn(`[host] could not share ${source} with ${link}:`, error),
  );
}

/**
 * Environment changes that run a provider CLI under a desktop account
 * profile; `null` for the default profile. Throws instead of silently falling
 * back to another account, whose history would not contain the conversation.
 */
export async function providerAccountEnvironment(
  account: { provider?: string; id?: string } | undefined,
  env: NodeJS.ProcessEnv = process.env,
  roots?: string[],
): Promise<ProviderAccountEnvironment | null> {
  const id = account?.id;
  if (!id || id === DEFAULT_ACCOUNT_ID) return null;
  const provider = account?.provider;
  if (!isProfileProvider(provider))
    throw new Error("Provider account profiles are not supported for this provider");
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) throw new Error("Invalid provider account id");
  const profile = PROFILES[provider];
  const dir = await providerAccountDir(provider, id, roots);
  if (!dir)
    throw new Error(
      `This ${profile.label} account is not available on the host computer. Sign in to it or add it in bycoda's Accounts settings there, or choose another account.`,
    );
  if (provider === "antigravity") return agyEnvironment(dir);
  if (!id.startsWith(TERMINAL_PREFIX)) {
    const [variable, folder] = PROFILES[provider].shared;
    await linkSharedAgents(env[variable] || join(homedir(), folder), dir);
  }
  return {
    set: Object.fromEntries(profile.set.map((key) => [key, dir])),
    remove: [...profile.remove],
  };
}

// agy otherwise shares the OS keyring even across separate data directories.
function agyEnvironment(dir: string): ProviderAccountEnvironment {
  return {
    set: {
      ...Object.fromEntries(PROFILES.antigravity.set.map((key) => [key, dir])),
      AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
    },
    remove: [...PROFILES.antigravity.remove],
  };
}

async function agyIdentity(dir?: string) {
  const profile = dir ? agyEnvironment(dir) : null;
  const env = { ...process.env, ...profile?.set };
  for (const key of profile?.remove ?? []) delete env[key];
  const launch = await providerLaunch(await resolveProvider("antigravity"), ["login", "--status"]);
  const { stdout, stderr } = await execFileAsync(launch.command, launch.args, {
    env,
    windowsHide: true,
    encoding: "utf8",
    timeout: 10000,
    maxBuffer: 65536,
    lane: "background",
  });
  const email = /Signed in as\s+([^\s@]+@[^\s@]+)/i.exec(stdout + "\n" + stderr)?.[1];
  return email ? { email } : null;
}

export async function antigravityIdentity(id: string) {
  const profile = await providerAccountEnvironment({ provider: "antigravity", id });
  return agyIdentity(profile?.set.HOME).catch(() => null);
}
