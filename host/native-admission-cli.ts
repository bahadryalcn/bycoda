import { createHash, createPublicKey, randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  parseNativeAdmissionRegistry,
  nativeAdmissionFingerprint,
  type NativeAdmissionKey,
} from "./assistant/native/assistant-native-admission";
import { writeFileAtomic } from "./storage/atomic-write";
import { acquireNativeAdmissionLock } from "./native-admission-lock";

export const nativeAdmissionRegistryPath = (directory: string) =>
  join(resolve(directory), "native-admission-registry.json");
/** Installations the owner revoked. Only the reviewed enroll command may bring one back. */
const revokedPath = (directory: string) =>
  join(resolve(directory), "native-admission-revoked.json");
const ED25519_SPKI_PREFIX = "302a300506032b6570032100";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
type Change =
  | { action: "enroll"; hostId: string; installationId: string; publicKeyPath: string }
  | { action: "revoke"; hostId: string; installationId: string };
type Proposal = {
  version: 1;
  path: string;
  action: Change["action"];
  hostId: string;
  installationId: string;
  publicKey: string | null;
  fingerprint: string | null;
  revision: string;
  proposalHash: string;
};

async function current(
  path: string,
  hostId: string,
): Promise<{ entries: NativeAdmissionKey[]; revision: string }> {
  let bytes: string;
  try {
    bytes = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return { entries: [], revision: hash("bycoda-native-admission-empty-v1") };
    throw error;
  }
  // A corrupt existing file must never become an empty registry.
  const entries = parseNativeAdmissionRegistry(bytes, hostId);
  return { entries, revision: hash(bytes) };
}

export async function previewNativeAdmission(directory: string, change: Change): Promise<Proposal> {
  const path = nativeAdmissionRegistryPath(directory);
  const { entries, revision } = await current(path, change.hostId);
  if (
    !/^[A-Za-z0-9_-]{1,200}$/.test(change.hostId) ||
    !/^[A-Za-z0-9_-]{1,200}$/.test(change.installationId)
  )
    throw new Error("Invalid native admission identity.");
  let publicKey: string | null = null;
  let fingerprint: string | null = null;
  if (change.action === "enroll") {
    if (entries.some((entry) => entry.installationId === change.installationId))
      throw new Error("Installation is already enrolled; revoke it first.");
    const input = await readFile(resolve(change.publicKeyPath), "utf8");
    if (input.length > 4096 || !/^-----BEGIN PUBLIC KEY-----\r?\n/.test(input))
      throw new Error("Supply a PEM public key, not a private key.");
    const key = createPublicKey(input);
    if (key.asymmetricKeyType !== "ed25519")
      throw new Error("Native admission requires an Ed25519 public key.");
    publicKey = key.export({ type: "spki", format: "pem" }).toString();
    fingerprint = nativeAdmissionFingerprint(key);
  } else {
    const entry = entries.find((item) => item.installationId === change.installationId);
    if (!entry) throw new Error("Installation is not enrolled.");
    publicKey = entry.publicKey;
    fingerprint = entry.fingerprint;
  }
  const proposal = {
    version: 1 as const,
    path,
    action: change.action,
    hostId: change.hostId,
    installationId: change.installationId,
    publicKey,
    fingerprint,
    revision,
  };
  return { ...proposal, proposalHash: hash(JSON.stringify(proposal)) };
}

async function revokedInstallations(directory: string): Promise<string[]> {
  let bytes: string;
  try {
    bytes = await readFile(revokedPath(directory), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const value = JSON.parse(bytes) as { version?: unknown; installationIds?: unknown } | null;
  if (
    value?.version !== 1 ||
    !Array.isArray(value.installationIds) ||
    value.installationIds.some((id) => typeof id !== "string")
  )
    throw new Error("Invalid native admission revocation list.");
  return value.installationIds as string[];
}
const writeRevoked = (directory: string, installationIds: string[]) =>
  writeFileAtomic(
    revokedPath(directory),
    `${JSON.stringify({ version: 1, installationIds }, null, 2)}\n`,
    { mode: 0o600 },
  );
const writeRegistry = (path: string, entries: NativeAdmissionKey[]) =>
  writeFileAtomic(
    path,
    `${JSON.stringify({ version: 1, generation: randomBytes(32).toString("hex"), entries }, null, 2)}\n`,
    { mode: 0o600 },
  );

/**
 * Enrolls the desktop app of this computer on its own Host. Only a process of the same OS user
 * can run it, and that user already owns the registry file; no RPC reaches it. An installation
 * the owner revoked stays revoked.
 */
export async function enrollLocalApp(
  directory: string,
  hostId: string,
  publicKeyHex: string,
): Promise<{ status: "enrolled" | "unchanged" | "revoked"; installationId: string }> {
  if (!/^[a-f0-9]{64}$/.test(publicKeyHex))
    throw new Error("Supply the app's raw Ed25519 public key as 64 hex digits.");
  const key = createPublicKey({
    key: Buffer.from(ED25519_SPKI_PREFIX + publicKeyHex, "hex"),
    format: "der",
    type: "spki",
  });
  const fingerprint = nativeAdmissionFingerprint(key);
  const installationId = `native-${fingerprint.slice(0, 32)}`;
  const path = nativeAdmissionRegistryPath(directory);
  const release = await acquireNativeAdmissionLock(path);
  try {
    if ((await revokedInstallations(directory)).includes(installationId))
      return { status: "revoked", installationId };
    const { entries } = await current(path, hostId);
    const known = entries.find((entry) => entry.installationId === installationId);
    if (known) {
      if (known.fingerprint !== fingerprint) throw new Error("Installation key changed.");
      return { status: "unchanged", installationId };
    }
    const publicKey = key.export({ type: "spki", format: "pem" }).toString();
    await writeRegistry(path, [...entries, { installationId, hostId, publicKey, fingerprint }]);
    return { status: "enrolled", installationId };
  } finally {
    await release();
  }
}

/** Explicit local owner action. Lock serializes concurrent CLI writers; no RPC can invoke it. */
export async function applyNativeAdmission(
  directory: string,
  change: Change,
  reviewedHash: string,
  expectedRevision: string,
): Promise<Proposal> {
  if (!/^[a-f0-9]{64}$/.test(reviewedHash) || !/^[a-f0-9]{64}$/.test(expectedRevision))
    throw new Error("Reviewed proposal hash and registry revision are required.");
  const path = nativeAdmissionRegistryPath(directory);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const release = await acquireNativeAdmissionLock(path);
  try {
    const proposal = await previewNativeAdmission(directory, change);
    if (proposal.revision !== expectedRevision || proposal.proposalHash !== reviewedHash)
      throw new Error("Registry or reviewed proposal changed; preview again.");
    const { entries, revision } = await current(path, change.hostId);
    if (revision !== expectedRevision) throw new Error("Registry changed; preview again.");
    const updated =
      change.action === "enroll"
        ? [
            ...entries,
            {
              installationId: change.installationId,
              hostId: change.hostId,
              publicKey: proposal.publicKey!,
              fingerprint: proposal.fingerprint!,
            },
          ]
        : entries.filter((entry) => entry.installationId !== change.installationId);
    const revoked = (await revokedInstallations(directory)).filter(
      (id) => id !== change.installationId,
    );
    // Recorded first: a crash in between must not let the app enroll itself again.
    if (change.action === "revoke")
      await writeRevoked(directory, [...revoked, change.installationId]);
    await writeRegistry(path, updated);
    if (change.action === "enroll") await writeRevoked(directory, revoked);
    return proposal;
  } finally {
    await release();
  }
}
