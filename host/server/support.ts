import { realpath, stat } from "node:fs/promises";
import { type IncomingMessage, type ServerResponse } from "node:http";
import { type RemoteProvider } from "../../src/features/connections/model/protocol";
import {
  resolveAntigravityBinary,
  resolveClaudeBinary,
  resolveCodexBinary,
  resolveCursorBinary,
  resolveFxBinary,
  resolveGrokBinary,
  resolveHermesBinary,
  resolveOmpBinary,
  resolveOpenCodeBinary,
  resolvePiBinary,
} from "../../src/integrations/harness/core/child";
import { discoverAntigravityModels } from "../../src/integrations/harness/providers/antigravity/antigravityCatalog";
import { discoverClaudeCatalog } from "../../src/integrations/harness/providers/claude/claudeCatalog";
import type { DiscoveredModels } from "../providers/model-catalog-cache";
import {
  providerDefaultAccounts,
  readProviderAccountStyles,
} from "../providers/provider-account-styles";
import type { HostStore } from "../store";
import { discoverCodexModels } from "../../src/integrations/harness/providers/codex/codexCatalog";
import { codexWindowDefaults } from "../providers/codex-catalog-store";
import { createLogger } from "../diagnostics/logger";
import { discoverCursorModels } from "../../src/integrations/harness/providers/cursor/cursorCatalog";
import { discoverFxModels } from "../../src/integrations/harness/providers/fx/fxCatalog";
import { discoverGrokModels } from "../../src/integrations/harness/providers/grok/grokCatalog";
import { discoverHermesModels } from "../../src/integrations/harness/providers/hermes/hermesCatalog";
import { discoverOpenCodeModels } from "../../src/integrations/harness/providers/opencode/opencodeCatalog";
import {
  discoverOmpModels,
  discoverPiModels,
} from "../../src/integrations/harness/providers/pi/piCatalog";

export const resolveBinary: Record<RemoteProvider, () => Promise<{ path: string }>> = {
  codex: () => resolveCodexBinary(),
  claude: () => resolveClaudeBinary(),
  cursor: () => resolveCursorBinary(),
  grok: () => resolveGrokBinary(),
  opencode: () => resolveOpenCodeBinary(),
  pi: () => resolvePiBinary(),
  omp: () => resolveOmpBinary(),
  fx: () => resolveFxBinary(),
  hermes: () => resolveHermesBinary(),
  antigravity: () => resolveAntigravityBinary(),
  acp: async () => ({ path: "configured-acp" }),
};

export const MAX_BODY = 16 * 1024 * 1024;

// Node's whole-request receive deadline for the Host HTTP server. It must let a full
// MAX_BODY upload arrive over a slow remote link: 16 MiB in 180 s needs only ~93 KB/s.
// Finite on purpose, so a stalled client still releases its socket. Matches the LAN and
// WSS gateways. Node applies it to every request, so the server-wide value is only the
// ceiling: every request except an accepted RPC upload is cut by boundRequestReceive.
export const REQUEST_RECEIVE_TIMEOUT_MS = 180_000;

/** Receive window for a request that has not yet proven its credential, and for every
 * non-RPC route. It is the Host's previous whole-request deadline. */
export const UNAUTHENTICATED_RECEIVE_TIMEOUT_MS = 20_000;

/** Cuts the request if its body is still incomplete after `ms`. The returned `disarm` must run
 * once the request is accepted for its own, longer budget; until then the shorter one applies.
 * Complete requests (bodiless GET, streamed responses) are never cut. */
export function boundRequestReceive(
  request: IncomingMessage,
  ms = UNAUTHENTICATED_RECEIVE_TIMEOUT_MS,
): () => void {
  const timer = setTimeout(() => {
    if (!request.complete) request.destroy();
  }, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** `accountId` is the provider account to probe; only Claude and Codex catalogs depend on it. */
export const discoverModels: Record<
  RemoteProvider,
  (cwd: string, accountId?: string) => Promise<DiscoveredModels>
> = {
  codex: async (cwd, accountId) =>
    codexWindowDefaults(await discoverCodexModels(cwd, accountId), accountId),
  // The static list that stands in for a timed-out `list_models` is retried, not kept as final.
  claude: async (cwd, accountId) => {
    const { models, live } = await discoverClaudeCatalog(cwd, accountId);
    return live ? models : { models, provisional: true };
  },
  cursor: discoverCursorModels,
  grok: discoverGrokModels,
  opencode: discoverOpenCodeModels,
  pi: discoverPiModels,
  omp: discoverOmpModels,
  fx: discoverFxModels,
  hermes: discoverHermesModels,
  antigravity: discoverAntigravityModels,
  acp: async () => [],
};

/**
 * The Host's own catalog probe. A Claude or Codex catalog depends on the sign-in, and the Host
 * has no desktop storage, so it probes the owner's default account from the mirrored styles.
 */
export async function discoverHostModels(
  provider: RemoteProvider,
  cwd: string,
  store: Pick<HostStore, "ready" | "db">,
): Promise<DiscoveredModels> {
  const accountId =
    provider === "claude" || provider === "codex"
      ? providerDefaultAccounts(await readProviderAccountStyles(store))[provider]
      : undefined;
  return await discoverModels[provider](cwd, accountId);
}

export async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("Request is too large");
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid request");
  return value as Record<string, unknown>;
}

const binariesInFlight = new Map<string, Promise<string>>();

export function providerBinaries(providers: RemoteProvider[]): Promise<string> {
  const key = providers.join("\0");
  const existing = binariesInFlight.get(key);
  if (existing) return existing;
  const pending = Promise.all(
    providers.map(async (provider) => {
      try {
        const file = await realpath((await resolveBinary[provider]()).path);
        return `${file}:${(await stat(file)).mtimeMs}`;
      } catch {
        return "";
      }
    }),
  ).then((binaries) => binaries.join("\n"));
  binariesInFlight.set(key, pending);
  const done = () => {
    if (binariesInFlight.get(key) === pending) binariesInFlight.delete(key);
  };
  pending.then(done, done);
  return pending;
}

export type HostPrivateControlHandler = (
  request: IncomingMessage,
  response: ServerResponse,
) => void;

export type HostPrivateControl = {
  lifecycle?: HostPrivateControlHandler;
  nativeAuthorityBootstrap?: HostPrivateControlHandler & { close(): void | Promise<void> };
};

export let rejectionGuards = 0;

export let hostDegradedSince: number | undefined;

export let unhandledRejectionCount = 0;

export function logUnhandledRejection(reason: unknown) {
  hostDegradedSince ??= Date.now();
  unhandledRejectionCount++;
  // Messages and absolute paths may contain prompts or credentials. Retain only
  // bounded frame locations, never arbitrary exception text or function names.
  const frames =
    reason instanceof Error && typeof reason.stack === "string"
      ? reason.stack
          .split("\n")
          .slice(1, 17)
          .flatMap((line) => {
            const match = /(?:^|[\\/])([\w.-]+\.(?:[cm]?[jt]s|tsx)):(\d+):(\d+)\)?\s*$/.exec(line);
            return match ? [`${match[1]}:${match[2]}:${match[3]}`] : [];
          })
      : [];
  const name =
    reason instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(reason.name)
      ? reason.name
      : "UnknownError";
  // Full stack goes to the structured log only; the console line below stays frame-only.
  if (reason instanceof Error)
    createLogger("host.crash").error(`unhandled rejection: ${reason.stack ?? reason.message}`);
  console.warn(
    `Host state may be degraded after unhandled rejection #${unhandledRejectionCount} (${name}).${frames.length ? ` Frames: ${frames.join(", ")}` : ""}`,
  );
}

export function guardUnhandledRejections(): () => void {
  if (rejectionGuards++ === 0) process.on("unhandledRejection", logUnhandledRejection);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--rejectionGuards === 0) process.off("unhandledRejection", logUnhandledRejection);
  };
}
