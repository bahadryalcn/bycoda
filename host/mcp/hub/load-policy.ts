import { copyFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { readStateFile, writeFileAtomic } from "../../storage/atomic-write";

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const PolicySchema = z.object({
  version: z.literal(1),
  mode: z.enum(["onDemand", "always"]),
  /** Hub names that stay wired into every session even in on-demand mode. */
  direct: z.array(z.string().regex(NAME)).max(200),
  revision: z.number().int().nonnegative().default(0),
});

export type McpLoadingPolicy = z.input<typeof PolicySchema>;
/** `corrupt` is set when the file exists but is invalid; writes are refused until repaired. */
export type McpLoadingPolicyState = z.output<typeof PolicySchema> & { corrupt?: true };

const DEFAULT_POLICY: McpLoadingPolicyState = {
  version: 1,
  mode: "onDemand",
  direct: [],
  revision: 0,
};

/** Whether a Hub-hosted connection is wired into sessions instead of being reached on demand. */
export const loadsWithSession = (policy: McpLoadingPolicy, name: string) =>
  policy.mode === "always" || policy.direct.includes(name);

const policyFile = (dataDir: string) => join(dataDir, "mcp-hub", "loading.json");

const parsePolicy = (text: string): McpLoadingPolicyState => {
  const policy = PolicySchema.parse(JSON.parse(text));
  return { ...policy, direct: [...new Set(policy.direct)] };
};

/** Missing means the on-demand default; invalid or unreadable also loads on demand but is flagged. */
export async function readLoadingPolicy(dataDir: string): Promise<McpLoadingPolicyState> {
  try {
    const result = await readStateFile(policyFile(dataDir), parsePolicy, { quarantine: false });
    if (result.status === "ok") return result.value;
    if (result.status === "missing") return { ...DEFAULT_POLICY, direct: [] };
  } catch {
    // Unreadable is treated like corrupt: never widen loading on a read error.
  }
  return { ...DEFAULT_POLICY, direct: [], corrupt: true };
}

/**
 * Persists the policy atomically. Refuses while the stored file is corrupt unless
 * `repair` is set (an explicit owner action). Compare and publish serially per file.
 */
const pendingWrites = new Map<string, Promise<McpLoadingPolicyState>>();

export async function writeLoadingPolicy(
  dataDir: string,
  policy: McpLoadingPolicy,
  expectedRevision?: number,
  options: { repair?: boolean } = {},
): Promise<McpLoadingPolicyState> {
  const next = parsePolicy(JSON.stringify(policy));
  const file = policyFile(dataDir);
  const previous = pendingWrites.get(file);
  const writing = (async () => {
    await previous?.catch(() => {});
    const current = await readLoadingPolicy(dataDir);
    if (current.corrupt && !options.repair)
      throw new Error("The MCP loading policy file is corrupt; repair it before saving.");
    if (expectedRevision !== undefined && expectedRevision !== current.revision)
      throw new Error("The MCP loading policy changed; reload and try again.");
    const saved = { ...next, revision: current.revision + 1 };
    await mkdir(join(dataDir, "mcp-hub"), { recursive: true });
    // Keep the damaged file as evidence before the repair replaces it; an unreadable file
    // cannot be copied, and the repair still proceeds.
    if (current.corrupt) await copyFile(file, `${file}.corrupt`).catch(() => undefined);
    await writeFileAtomic(file, JSON.stringify(saved, null, 2));
    return saved;
  })();
  pendingWrites.set(file, writing);
  try {
    return await writing;
  } finally {
    if (pendingWrites.get(file) === writing) pendingWrites.delete(file);
  }
}
