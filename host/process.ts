import { createReadStream } from "node:fs";
import type { BigIntStats } from "node:fs";
import { access, readFile, realpath, readlink, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { homedir } from "node:os";
import {
  delimiter,
  dirname,
  extname,
  join,
  basename,
  resolve,
  relative,
  isAbsolute,
} from "node:path";
import type { RemoteProvider } from "../src/features/connections/model/protocol";

export class ProviderBinaryUnavailableError extends Error {
  readonly code = "PROVIDER_BINARY_UNAVAILABLE";

  constructor(readonly provider: RemoteProvider) {
    super(
      `${provider} is not installed on this host or is missing from its PATH. Install its native CLI or standard npm package.`,
    );
    this.name = "ProviderBinaryUnavailableError";
  }
}

const npmEntries: Record<string, string> = {
  codex: "node_modules/@openai/codex/bin/codex.js",
  claude: "node_modules/@anthropic-ai/claude-code/cli.js",
};

export const binaryNames: Record<RemoteProvider, string[]> = {
  codex: ["codex"],
  claude: ["claude"],
  cursor: ["cursor-agent", "agent"],
  grok: ["grok"],
  opencode: ["opencode"],
  pi: ["pi-coding-agent", "pi"],
  omp: ["omp"],
  fx: ["fx"],
  hermes: ["hermes"],
  // The ACP server is preferred over the agy CLI, matching the desktop resolver.
  antigravity:
    process.platform === "win32" ? ["agy_acp_server", "agy"] : ["agy_acp_server.par", "agy"],
  acp: [],
};

const normalizeDirectory = (entry: string, windows: boolean): string => {
  const cleaned = entry.replace(/^"|"$/g, "").trim();
  if (!cleaned) return "";
  if (!windows) return cleaned;
  return /^[A-Za-z]:[\\/]*$/.test(cleaned)
    ? `${cleaned.slice(0, 2)}\\`
    : cleaned.replace(/[\\/]+$/, "");
};

const providerDirectories = (provider: RemoteProvider): string[] => {
  const home = homedir();
  const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  const windows = process.platform === "win32";
  const extra: Partial<Record<RemoteProvider, string[]>> = {
    // The Codex app bundles a CLI it never puts on PATH; a real install wins.
    codex:
      process.platform === "darwin"
        ? [
            join(home, "Applications", "Codex.app", "Contents", "Resources"),
            "/Applications/Codex.app/Contents/Resources",
          ]
        : [],
    claude: [join(home, ".claude", "local"), join(home, ".local", "share", "claude")],
    grok: [join(home, ".grok", "bin")],
    opencode: [join(home, ".opencode", "bin")],
    fx: [join(home, ".fx", "bin")],
    hermes: [
      join(home, ".hermes", "hermes-agent", "venv", "bin"),
      join(home, ".hermes", "hermes-agent", ".venv", "bin"),
      ...(windows
        ? [
            join(localAppData, "hermes", "bin"),
            join(localAppData, "hermes", "hermes-agent", "venv", "Scripts"),
          ]
        : []),
    ],
    antigravity: [
      join(home, ".local", "share", "agy-acp"),
      ...(windows ? [join(localAppData, "agy-acp")] : []),
      join(home, ".local", "agy", "bin"),
      join(localAppData, "agy", "bin"),
    ],
  };
  const seen = new Set<string>();
  const directories: string[] = [];
  for (const raw of [
    ...(process.env.PATH ?? "").split(delimiter),
    join(home, ".local", "bin"),
    join(home, ".npm-global", "bin"),
    join(home, ".cargo", "bin"),
    join(home, "n", "bin"),
    join(home, ".bun", "bin"),
    ...(extra[provider] ?? []),
    ...(windows
      ? [join(process.env.APPDATA ?? join(home, "AppData", "Roaming"), "npm")]
      : ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/snap/bin"]),
  ]) {
    const normalized = normalizeDirectory(raw, windows);
    if (!normalized) continue;
    const dedupKey = windows ? normalized.toLowerCase() : normalized;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    directories.push(normalized);
  }
  return directories;
};

/** Whether a launcher name needs its content or package inspected to be trusted. */
function needsIdentityCheck(provider: RemoteProvider, name: string): boolean {
  return (
    (provider === "cursor" && name === "agent") ||
    (provider === "pi" && name === "pi") ||
    provider === "fx"
  );
}

/** An fx launcher shows its markers early; never read a whole large binary. */
const FX_SCAN_BYTES = 8 * 1024 * 1024;

type IdentityWitness = { path: string; signature: string };
type IdentityMatch = { witnesses: IdentityWitness[]; linkTarget?: string };

/** Verify that an ambiguous launcher name belongs to requested provider, returning extra files that prove it. */
async function matchesProvider(
  candidate: string,
  provider: RemoteProvider,
  name: string,
): Promise<IdentityMatch | null> {
  if (provider === "cursor" && name === "agent") {
    try {
      const linkTarget = await readlink(candidate);
      if (linkTarget.toLowerCase().includes("cursor-agent")) return { witnesses: [], linkTarget };
    } catch {
      /* not a symlink */
    }
    return (await fileContains(candidate, ["cursor-agent"], 64 * 1024)) ? { witnesses: [] } : null;
  }
  if (provider === "pi" && name === "pi") return isPiLaunchCandidate(candidate);
  if (provider === "fx")
    return (await fileContains(
      candidate,
      ["vercel-labs/fx", "fx_model", "createfxagent", "fx acp"],
      FX_SCAN_BYTES,
    ))
      ? { witnesses: [] }
      : null;
  return { witnesses: [] };
}

/** Scan file content for any marker, stopping after optional byte limit. */
async function fileContains(
  path: string,
  markers: string[],
  maxBytes = Number.POSITIVE_INFINITY,
): Promise<boolean> {
  let read = 0;
  let carry = "";
  for await (const chunk of createReadStream(path, {
    highWaterMark: 64 * 1024,
  })) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    const length = Math.min(bytes.length, maxBytes - read);
    const text = (carry + bytes.subarray(0, length).toString("latin1")).toLowerCase();
    if (markers.some((marker) => text.includes(marker))) return true;
    carry = text.slice(-64);
    read += length;
    if (read >= maxBytes) break;
  }
  return false;
}

/** Marker strings that identify a Pi coding agent install. */
const PI_MARKERS = [
  "pi-coding-agent",
  "@earendil-works/pi",
  "@mariozechner/pi-coding-agent",
  "pi_coding_agent",
];

const PI_PACKAGE_NAMES = new Set([
  "@earendil-works/pi-coding-agent",
  "@mariozechner/pi-coding-agent",
]);

/**
 * npm's bin launcher for pi is a thin `#!/usr/bin/env node` stub whose only
 * job is to `createRequire(...)("./cli-runtime.js")` — the marker strings live
 * megabytes deeper in `dist/bundle/chunks/*.js`, past any reasonable head
 * scan. Identify the enclosing package instead: resolve symlinks (npm bins
 * symlink into `lib/node_modules/<pkg>/...`), then walk up to the nearest
 * `package.json` and check its exact `name` against supported Pi packages.
 */
async function isPiLaunchCandidate(candidate: string): Promise<IdentityMatch | null> {
  if (await fileContains(candidate, PI_MARKERS, 64 * 1024)) return { witnesses: [] };
  if (process.platform === "win32" && /\.(cmd|bat)$/i.test(candidate)) {
    try {
      const launch = await providerLaunch(candidate, []);
      candidate = launch.args[0] ?? candidate;
    } catch {
      return null;
    }
  }
  let real: string;
  try {
    real = await realpath(candidate);
  } catch {
    return null;
  }
  let dir = dirname(real);
  // A scoped package's package.json sits two directories up from a nested
  // bin/script; a few hops bound the walk without leaving the package.
  for (let hop = 0; hop < 6; hop += 1) {
    const manifest = join(dir, "package.json");
    try {
      const manifestStat = await stat(manifest, { bigint: true });
      const pkg = JSON.parse(await readFile(manifest, "utf8")) as {
        name?: string;
      };
      const name = pkg.name?.toLowerCase();
      if (name === undefined || !PI_PACKAGE_NAMES.has(name)) return null;
      const realStat = await stat(real, { bigint: true });
      const witnesses: IdentityWitness[] = [
        { path: real, signature: launcherSignature(realStat) },
        { path: manifest, signature: launcherSignature(manifestStat) },
      ];
      return { witnesses };
    } catch {
      /* not a package root; keep walking */
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

const RESOLVE_TTL_MS = 5 * 60_000;
const MAX_RESOLVED = 32;
const MAX_REJECTED_IDENTITIES = 64;
const SCAN_BATCH_SIZE = 6;
type ResolvedEntry = {
  at: number;
  path: string;
  signature: string;
  witnesses: IdentityWitness[];
  linkTarget?: string;
};
const resolved = new Map<string, ResolvedEntry>();
const resolving = new Map<string, Promise<string>>();
const rejectedIdentities = new Set<string>();
let resolutionGeneration = 0;
const launcherSignature = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs, info.mode].join(":");

/** Stable file identity for persisted probe caches (kept without `mode` for cache compatibility). */
export async function binaryFileSignature(path: string): Promise<string | undefined> {
  try {
    const info = await stat(path, { bigint: true });
    if (!info.isFile()) return undefined;
    return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  } catch {
    return undefined;
  }
}

async function findEnclosingPackageManifest(filePath: string): Promise<string | undefined> {
  if (!/[\\/]node_modules[\\/]/i.test(filePath)) return undefined;
  let dir = dirname(filePath);
  for (let hop = 0; hop < 4; hop += 1) {
    if (basename(dir).toLowerCase() === "node_modules") return undefined;
    const manifest = join(dir, "package.json");
    if (await binaryFileSignature(manifest)) return manifest;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
  return undefined;
}

/**
 * Signatures every file in the launch chain (launcher, shim target/script, optional native binary,
 * and enclosing npm `package.json`) so an in-place package upgrade invalidates cached probes even
 * when a `.cmd` shim itself is untouched.
 */
export async function launchChainSignature(
  resolvedPath: string,
  launch: { command: string; args: string[] },
  extraTargets: readonly (string | undefined)[] = [],
): Promise<string | undefined> {
  const extras = new Set<string>();
  const addExtra = (candidate?: string) => {
    if (!candidate || candidate === resolvedPath || !isAbsolute(candidate)) return;
    extras.add(candidate);
  };
  if (launch.command !== process.execPath) addExtra(launch.command);
  const candidateArg = launch.args[0];
  const scriptArg =
    candidateArg !== undefined && isAbsolute(candidateArg) && !candidateArg.startsWith("-")
      ? candidateArg
      : undefined;
  if (scriptArg) addExtra(scriptArg);
  for (const target of extraTargets) addExtra(target);
  const manifestAnchor =
    scriptArg ?? (launch.command !== process.execPath ? launch.command : undefined);
  const manifest = manifestAnchor ? await findEnclosingPackageManifest(manifestAnchor) : undefined;
  addExtra(manifest);
  const paths = [resolvedPath, ...extras];
  const signatures = await Promise.all(paths.map(binaryFileSignature));
  if (signatures.some((sig) => !sig)) return undefined;
  return signatures.join("|");
}

/** Forget remembered provider launchers, e.g. after an install changes PATH. */
export function clearProviderResolution(): void {
  resolutionGeneration++;
  resolved.clear();
  resolving.clear();
  rejectedIdentities.clear();
}

async function isResolvedEntryValid(known: ResolvedEntry): Promise<boolean> {
  try {
    const checks: Promise<boolean>[] = [
      stat(known.path, { bigint: true }).then(
        (info) => info.isFile() && launcherSignature(info) === known.signature,
      ),
      ...known.witnesses.map((witness) =>
        stat(witness.path, { bigint: true }).then(
          (info) => info.isFile() && launcherSignature(info) === witness.signature,
        ),
      ),
    ];
    if (known.linkTarget !== undefined) {
      checks.push(readlink(known.path).then((target) => target === known.linkTarget));
    }
    return (await Promise.all(checks)).every(Boolean);
  } catch {
    return false;
  }
}

/**
 * Resolve executable launcher for remote provider without running it. A
 * result is remembered briefly and revalidated by re-statting the launcher and
 * any identity witness files, so listing models or starting a process does not
 * rescan PATH each time.
 */
export async function resolveProvider(provider: RemoteProvider): Promise<string> {
  const key = [
    provider,
    process.platform,
    process.env.PATH ?? "",
    process.env.APPDATA ?? "",
    process.env.LOCALAPPDATA ?? "",
    process.cwd(),
    homedir(),
  ].join("\0");
  const known = resolved.get(key);
  if (known && performance.now() - known.at < RESOLVE_TTL_MS) {
    if (await isResolvedEntryValid(known)) return known.path;
    resolved.delete(key);
  }
  const running = resolving.get(key);
  if (running) return running;
  const generation = resolutionGeneration;
  const scan = scanProvider(provider).then(({ path, signature, witnesses, linkTarget }) => {
    if (generation === resolutionGeneration) {
      resolved.delete(key);
      while (resolved.size >= MAX_RESOLVED) resolved.delete(resolved.keys().next().value!);
      resolved.set(key, { at: performance.now(), path, signature, witnesses, linkTarget });
    }
    return path;
  });
  resolving.set(key, scan);
  const done = () => {
    if (resolving.get(key) === scan) resolving.delete(key);
  };
  scan.then(done, done);
  return scan;
}

async function probeCandidateFile(
  candidate: string,
  windows: boolean,
): Promise<BigIntStats | undefined> {
  try {
    if (!windows) await access(candidate, constants.X_OK);
    const info = await stat(candidate, { bigint: true });
    return info.isFile() ? info : undefined;
  } catch {
    return undefined;
  }
}

async function scanProvider(provider: RemoteProvider): Promise<{
  path: string;
  name: string;
  signature: string;
  witnesses: IdentityWitness[];
  linkTarget?: string;
}> {
  const windows = process.platform === "win32";
  const extensions = windows ? [".exe", ".cmd", ".bat", ".com"] : [""];
  const directories = providerDirectories(provider);
  const names = binaryNames[provider];
  // Antigravity prefers its ACP server anywhere over the agy CLI, like the desktop.
  const pairs =
    provider === "antigravity"
      ? names.flatMap((name) => directories.map((directory) => [directory, name] as const))
      : directories.flatMap((directory) => names.map((name) => [directory, name] as const));
  const generation = resolutionGeneration;
  for (let start = 0; start < pairs.length; start += SCAN_BATCH_SIZE) {
    const batch = pairs.slice(start, start + SCAN_BATCH_SIZE);
    const candidates = batch.flatMap(([directory, name]) =>
      extensions.map((extension) => ({
        name,
        candidate: join(directory, name + extension),
      })),
    );
    const stats = await Promise.all(
      candidates.map(({ candidate }) => probeCandidateFile(candidate, windows)),
    );
    for (let index = 0; index < candidates.length; index += 1) {
      const before = stats[index];
      if (!before) continue;
      const { candidate, name } = candidates[index]!;
      const beforeSig = launcherSignature(before);
      const rejectKey = needsIdentityCheck(provider, name)
        ? `${provider}\0${name}\0${candidate}\0${beforeSig}`
        : undefined;
      if (rejectKey && rejectedIdentities.has(rejectKey)) continue;
      try {
        await providerLaunch(candidate, []);
        const match = await matchesProvider(candidate, provider, name);
        if (!match) {
          if (rejectKey && generation === resolutionGeneration) {
            while (rejectedIdentities.size >= MAX_REJECTED_IDENTITIES)
              rejectedIdentities.delete(rejectedIdentities.values().next().value!);
            rejectedIdentities.add(rejectKey);
          }
          continue;
        }
        const after = await stat(candidate, { bigint: true });
        const afterSig = launcherSignature(after);
        if (!after.isFile() || beforeSig !== afterSig) continue;
        return {
          path: candidate,
          name,
          signature: afterSig,
          witnesses: match.witnesses,
          linkTarget: match.linkTarget,
        };
      } catch {
        /* try the next installed launcher */
      }
    }
  }
  throw new ProviderBinaryUnavailableError(provider);
}

/** A path inside `root` after resolving links, or undefined when it escapes. */
async function containedFile(root: string, path: string): Promise<string | undefined> {
  try {
    const realRoot = await realpath(root);
    const real = await realpath(path);
    const inside = relative(realRoot, real);
    if (!inside || inside.startsWith("..") || isAbsolute(inside)) return;
    return (await stat(real)).isFile() ? path : undefined;
  } catch {
    return;
  }
}

const SHIM_PATH = String.raw`"(?:%dp0%\\|%~dp0)([^"%]+)"`;
/** `"%_prog%" | "<bundled node.exe>"`, then the target and `%*`, as written by npm's cmd-shim. */
const SHIM_LAUNCH = new RegExp(
  String.raw`(?:("%_prog%")|${SHIM_PATH})?\s*${SHIM_PATH}\s+%\*`,
  "gi",
);

/** pnpm may link a package outside the shim directory. Accept only the package's
 * declared bin for this exact command, and keep its target inside that package. */
async function declaredShimEntry(
  root: string,
  target: string,
  command: string,
): Promise<string | undefined> {
  const inside = relative(root, target);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return;
  const parts = inside.split(/[\\/]+/);
  const marker = parts.lastIndexOf("node_modules");
  if (marker < 0 || !parts[marker + 1]) return;
  const count = parts[marker + 1].startsWith("@") ? 2 : 1;
  if (parts.length <= marker + count + 1) return;
  const packageRoot = join(root, ...parts.slice(0, marker + count + 1));
  try {
    const metadata = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8")) as {
      name?: unknown;
      bin?: unknown;
    };
    if (typeof metadata.name !== "string") return;
    const commandName = basename(command, extname(command)).toLowerCase();
    const bin =
      typeof metadata.bin === "string"
        ? metadata.name.split("/").at(-1)?.toLowerCase() === commandName
          ? metadata.bin
          : undefined
        : metadata.bin && typeof metadata.bin === "object"
          ? (metadata.bin as Record<string, unknown>)[commandName]
          : undefined;
    if (typeof bin !== "string" || resolve(packageRoot, bin) !== resolve(target)) return;
    return await containedFile(packageRoot, target);
  } catch {
    return;
  }
}

/** Read the target of an npm/installer `.cmd` shim instead of running it through cmd.exe.
 * Only targets inside the shim's directory are accepted; nested shims are not followed. */
async function npmShimLaunch(
  command: string,
  args: string[],
): Promise<{ command: string; args: string[] } | undefined> {
  const text = (await readFile(command, "utf8").catch(() => "")).slice(0, 64 * 1024);
  const match = [...text.matchAll(SHIM_LAUNCH)].at(-1);
  if (!match) return;
  const root = dirname(command);
  const local = (path: string) => resolve(root, path.replace(/\\/g, "/"));
  const target = local(match[3]);
  const entry =
    (await containedFile(root, target)) ?? (await declaredShimEntry(root, target, command));
  if (!entry || /\.(cmd|bat)$/i.test(entry)) return;
  if (match[2]) {
    // Installer shims that ship their own node.exe next to the script.
    if (!/(^|[\\/])node\.exe$/i.test(match[2])) return;
    const node = await containedFile(root, local(match[2]));
    return node ? { command: node, args: [entry, ...args] } : undefined;
  }
  // "%_prog%" is node only when the shim selects node; other interpreters are unsupported.
  if (match[1] && !/SET\s+"_prog=(?:%dp0%\\node\.exe|node)"/i.test(text)) return;
  if (match[1] || /\.[cm]?js$/i.test(entry))
    return { command: process.execPath, args: [entry, ...args] };
  return /\.(exe|com)$/i.test(entry) ? { command: entry, args } : undefined;
}

/** npm's Windows .cmd wrappers cannot be spawned directly. Run their known
 * package entry point with the bundled Node, preserving argv without a shell.
 * Custom .cmd/.bat wrappers are deliberately not interpreted as shell text. */
export async function providerLaunch(
  command: string,
  args: string[],
  platform = process.platform,
): Promise<{ command: string; args: string[] }> {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(command)) {
    const provider = basename(command, extname(command)).toLowerCase();
    if (provider === "pi" || provider === "pi-coding-agent") {
      // Read the exact supported package's bin metadata instead of executing or
      // interpreting an npm shell shim. Reject bin paths outside the package.
      for (const name of PI_PACKAGE_NAMES) {
        const root = join(dirname(command), "node_modules", name);
        try {
          const pkg = JSON.parse(await readFile(join(root, "package.json"), "utf8")) as {
            name?: string;
            bin?: string | Record<string, string>;
          };
          if (pkg.name !== name) continue;
          const bin = typeof pkg.bin === "string" ? pkg.bin : (pkg.bin?.[provider] ?? pkg.bin?.pi);
          if (typeof bin !== "string") continue;
          const entry = resolve(root, bin);
          const contained = relative(root, entry);
          if (!contained || contained.startsWith("..") || isAbsolute(contained)) continue;
          const realRoot = await realpath(root);
          const realEntry = await realpath(entry);
          const realContained = relative(realRoot, realEntry);
          if (!realContained || realContained.startsWith("..") || isAbsolute(realContained))
            continue;
          if ((await stat(entry)).isFile())
            return { command: process.execPath, args: [entry, ...args] };
        } catch {
          /* try the other supported Pi package */
        }
      }
      throw new Error("Missing Pi npm entry point");
    }
    const npmEntry = npmEntries[provider];
    if (npmEntry) {
      const entry = join(dirname(command), npmEntry);
      if ((await stat(entry).catch(() => undefined))?.isFile())
        return { command: process.execPath, args: [entry, ...args] };
    }
    const shim = await npmShimLaunch(command, args);
    if (shim) return shim;
    throw new Error("Unsupported Windows provider launcher");
  }
  if (/\.(cjs|mjs|js)$/i.test(command))
    return { command: process.execPath, args: [command, ...args] };
  return { command, args };
}

const CODEX_WIN_TARGET: Record<string, { pkg: string; triple: string }> = {
  x64: { pkg: "codex-win32-x64", triple: "x86_64-pc-windows-msvc" },
  arm64: { pkg: "codex-win32-arm64", triple: "aarch64-pc-windows-msvc" },
};

/**
 * Resolves the native Windows `codex.exe` inside an npm `@openai/codex` package so read-only
 * probes (`--version`, `login status`) do not spawn a redundant Node wrapper process first.
 */
export async function codexNativeBinary(
  entryScript: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): Promise<string | undefined> {
  if (platform !== "win32") return undefined;
  const target = CODEX_WIN_TARGET[arch];
  if (!target) return undefined;
  if (basename(entryScript).toLowerCase() !== "codex.js") return undefined;
  const codexRoot = dirname(dirname(entryScript));
  if (basename(codexRoot).toLowerCase() !== "codex") return undefined;
  const scopeDir = dirname(codexRoot);
  if (basename(scopeDir).toLowerCase() !== "@openai") return undefined;
  const candidates = [
    [
      join(codexRoot, "node_modules", "@openai", target.pkg),
      join(
        codexRoot,
        "node_modules",
        "@openai",
        target.pkg,
        "vendor",
        target.triple,
        "bin",
        "codex.exe",
      ),
    ],
    [
      join(scopeDir, target.pkg),
      join(scopeDir, target.pkg, "vendor", target.triple, "bin", "codex.exe"),
    ],
    [codexRoot, join(codexRoot, "vendor", target.triple, "bin", "codex.exe")],
  ] as const;
  for (const [pkgRoot, exe] of candidates) {
    const verified = await containedFile(pkgRoot, exe);
    if (verified) return verified;
  }
  return undefined;
}
