import { createHash } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { SecretValueStore } from "../../../secrets/secret-store";
import {
  AtomicWritePublishedError,
  readStateFile,
  writeFileAtomic,
} from "../../../storage/atomic-write";
import type { AuthServer } from "./discovery";
import type { OAuthClient, OAuthTokens } from "./tokens";

/** Secret material: only ever inside the encrypted vault, never in the index, logs or RPC. */
export type StoredCredential = {
  version: 1;
  resource: string;
  server: AuthServer;
  client: OAuthClient;
  tokens: OAuthTokens;
};

/** Non-secret metadata so status and publication never touch the vault. */
export type OAuthIndexEntry = {
  id: string;
  name: string;
  account: string;
  state: "signed-in" | "expired" | "error" | "none";
  expiresAt?: number;
  refreshable?: boolean;
  /** Fixed code, never upstream text. */
  error?: string;
  /** Non-secret display label for the connected account (email, username, workspace). */
  profile?: string;
};

export const DEFAULT_ACCOUNT = "owner";
const MAX_ENTRIES = 256;

export const credentialId = (name: string, url: string, account = DEFAULT_ACCOUNT) =>
  createHash("sha256")
    .update(JSON.stringify([name, url, account]))
    .digest("hex")
    .slice(0, 32);

const vaultRef = (id: string) => `mcp-oauth:${id}`;

function parseIndex(text: string): OAuthIndexEntry[] {
  const parsed: unknown = JSON.parse(text);
  const entries = (parsed as { entries?: unknown })?.entries;
  if (!Array.isArray(entries)) throw new Error("Invalid MCP sign-in index.");
  return entries
    .filter(
      (entry): entry is OAuthIndexEntry =>
        !!entry &&
        typeof entry.id === "string" &&
        typeof entry.name === "string" &&
        ["signed-in", "expired", "error", "none"].includes(entry.state),
    )
    .map((entry) => ({
      ...entry,
      profile:
        typeof entry.profile === "string" && entry.profile.length > 0 && entry.profile.length <= 160
          ? entry.profile
          : undefined,
    }));
}

function parseCredential(text: string): StoredCredential {
  const value = JSON.parse(text) as StoredCredential;
  if (
    value?.version !== 1 ||
    typeof value.resource !== "string" ||
    typeof value.server?.tokenEndpoint !== "string" ||
    typeof value.client?.clientId !== "string" ||
    typeof value.tokens?.accessToken !== "string" ||
    typeof value.tokens.expiresAt !== "number"
  )
    throw new Error("Invalid MCP sign-in credential.");
  return value;
}

const sameEntry = (a: OAuthIndexEntry, b: OAuthIndexEntry) =>
  JSON.stringify(a) === JSON.stringify(b);

type DiskIndexState =
  | { status: "ok"; value: OAuthIndexEntry[] }
  | { status: "missing" }
  | { status: "unreadable" };

type PendingVaultCleanup = {
  version: 1;
  deletes: string[];
  restoreFailed?: string[];
};

function parsePendingCleanup(text: string): PendingVaultCleanup {
  const value = JSON.parse(text) as Partial<PendingVaultCleanup>;
  if (value?.version !== 1 || !Array.isArray(value.deletes))
    throw new Error("Invalid pending OAuth cleanup record.");
  return {
    version: 1,
    deletes: value.deletes.filter((item): item is string => typeof item === "string" && !!item),
    ...(Array.isArray(value.restoreFailed)
      ? {
          restoreFailed: value.restoreFailed.filter(
            (item): item is string => typeof item === "string" && !!item,
          ),
        }
      : {}),
  };
}

/** Index in `<dataDir>/mcp-hub/oauth/index.json`; credentials in the OS-backed secrets vault. */
export class OAuthStore {
  private readonly file: string;
  private readonly cleanupFile: string;
  private queue: Promise<unknown> = Promise.resolve();
  private cache?: OAuthIndexEntry[];
  private pendingLoaded = false;
  private cleanupUnreadable = false;
  private cleanupCorrupt = false;
  private readonly pendingDeletes = new Set<string>();
  private readonly restoreFailed = new Set<string>();
  private readonly diskPendingDeletes = new Set<string>();

  constructor(
    dataDir: string,
    private readonly values: SecretValueStore,
  ) {
    this.file = join(dataDir, "mcp-hub", "oauth", "index.json");
    this.cleanupFile = join(dataDir, "mcp-hub", "oauth", "pending-cleanup.json");
  }

  private locked<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.catch(() => undefined).then(task);
    this.queue = run;
    return run;
  }

  private async loadPendingCleanup(forceReload = false): Promise<void> {
    if (this.pendingLoaded && !forceReload && !this.cleanupUnreadable) return;
    this.pendingLoaded = true;
    try {
      const result = await readStateFile(this.cleanupFile, parsePendingCleanup, {
        quarantine: false,
      });
      if (result.status === "ok") {
        this.cleanupUnreadable = false;
        this.cleanupCorrupt = false;
        this.diskPendingDeletes.clear();
        for (const ref of result.value.deletes) {
          this.pendingDeletes.add(ref);
          this.diskPendingDeletes.add(ref);
        }
        for (const ref of result.value.restoreFailed ?? []) this.restoreFailed.add(ref);
      } else if (result.status === "missing") {
        this.cleanupUnreadable = false;
        this.cleanupCorrupt = false;
        this.diskPendingDeletes.clear();
      } else {
        this.cleanupUnreadable = false;
        this.diskPendingDeletes.clear();
        if (!this.cleanupCorrupt) {
          this.cleanupCorrupt = true;
          console.warn(
            "Pending MCP OAuth credential cleanup record on disk is corrupt; ignoring it and replacing or removing on next save.",
          );
        }
      }
    } catch (error) {
      this.cleanupUnreadable = true;
      console.warn(
        "Failed to read pending MCP OAuth credential cleanup record:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async savePendingCleanup(options?: { throwOnError?: boolean }): Promise<void> {
    if (!this.pendingDeletes.size && !this.restoreFailed.size) {
      try {
        await unlink(this.cleanupFile);
        this.diskPendingDeletes.clear();
        this.cleanupUnreadable = false;
        this.cleanupCorrupt = false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
          this.diskPendingDeletes.clear();
          this.cleanupUnreadable = false;
          this.cleanupCorrupt = false;
          return;
        }
        console.warn(
          "Failed to remove pending MCP OAuth credential cleanup record:",
          error instanceof Error ? error.message : String(error),
        );
        if (options?.throwOnError) throw error;
      }
      return;
    }
    const payload: PendingVaultCleanup = {
      version: 1,
      deletes: [...this.pendingDeletes],
      ...(this.restoreFailed.size ? { restoreFailed: [...this.restoreFailed] } : {}),
    };
    try {
      await mkdir(dirname(this.cleanupFile), { recursive: true, mode: 0o700 });
      await writeFileAtomic(this.cleanupFile, JSON.stringify(payload), { mode: 0o600 });
      this.diskPendingDeletes.clear();
      for (const ref of this.pendingDeletes) this.diskPendingDeletes.add(ref);
      this.cleanupUnreadable = false;
      this.cleanupCorrupt = false;
    } catch (error) {
      if (error instanceof AtomicWritePublishedError) {
        this.diskPendingDeletes.clear();
        for (const ref of this.pendingDeletes) this.diskPendingDeletes.add(ref);
        this.cleanupUnreadable = false;
        this.cleanupCorrupt = false;
        console.warn(
          "Pending MCP OAuth credential cleanup record published with post-rename warning:",
          error.message,
        );
        return;
      }
      console.warn(
        "Failed to persist pending MCP OAuth credential cleanup record:",
        error instanceof Error ? error.message : String(error),
      );
      if (options?.throwOnError) throw error;
    }
  }

  private async clearPendingRef(ref: string): Promise<void> {
    await this.loadPendingCleanup();
    if (this.cleanupUnreadable) {
      await this.loadPendingCleanup(true);
      if (this.cleanupUnreadable)
        throw new Error(
          "Cannot save MCP sign-in while pending credential cleanup record on disk is unreadable; retry shortly.",
        );
    }
    const hadDelete = this.pendingDeletes.has(ref);
    const hadRestore = this.restoreFailed.has(ref);
    if (!hadDelete && !hadRestore && !this.diskPendingDeletes.has(ref)) return;
    this.pendingDeletes.delete(ref);
    this.restoreFailed.delete(ref);
    try {
      await this.savePendingCleanup({ throwOnError: true });
    } catch (error) {
      if (hadDelete) this.pendingDeletes.add(ref);
      if (hadRestore) this.restoreFailed.add(ref);
      throw new Error(
        "Cannot save MCP sign-in until pending credential cleanup is cancelled on disk; retry shortly.",
        { cause: error },
      );
    }
  }

  private async readDiskEntries(): Promise<DiskIndexState> {
    try {
      const result = await readStateFile(this.file, parseIndex, { quarantine: false });
      if (result.status === "ok") return { status: "ok", value: result.value };
      if (result.status === "missing") return { status: "missing" };
      return { status: "unreadable" };
    } catch {
      return { status: "unreadable" };
    }
  }

  private async deleteVaultRecoverable(ref: string): Promise<void> {
    await this.loadPendingCleanup();
    try {
      await this.values.delete(ref);
      const changed = this.pendingDeletes.delete(ref) || this.restoreFailed.delete(ref);
      if (changed) await this.savePendingCleanup();
    } catch (error) {
      this.pendingDeletes.add(ref);
      await this.savePendingCleanup();
      console.warn(
        "Deferred MCP OAuth credential cleanup failed; will retry on next change:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async restoreVaultRecoverable(ref: string, priorRaw: string): Promise<void> {
    await this.loadPendingCleanup();
    try {
      await this.values.set(ref, priorRaw);
      if (this.restoreFailed.delete(ref)) await this.savePendingCleanup();
    } catch (error) {
      const restored =
        error instanceof AtomicWritePublishedError ||
        (await this.values.get(ref).catch(() => undefined)) === priorRaw;
      if (restored) {
        if (this.restoreFailed.delete(ref)) await this.savePendingCleanup();
        return;
      }
      this.restoreFailed.add(ref);
      await this.savePendingCleanup();
      console.warn(
        "Failed to restore prior MCP OAuth credential after unpublished change:",
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async drainPendingDeletes(): Promise<void> {
    await this.loadPendingCleanup();
    if (!this.pendingDeletes.size) {
      if (!this.restoreFailed.size && (this.diskPendingDeletes.size || this.cleanupCorrupt))
        await this.savePendingCleanup();
      return;
    }
    let changed = false;
    for (const ref of [...this.pendingDeletes]) {
      try {
        await this.values.delete(ref);
        this.pendingDeletes.delete(ref);
        this.restoreFailed.delete(ref);
        changed = true;
      } catch {
        // Keep queued on disk for the next operation or restart.
      }
    }
    if (
      changed ||
      (!this.pendingDeletes.size &&
        !this.restoreFailed.size &&
        (this.diskPendingDeletes.size || this.cleanupCorrupt))
    )
      await this.savePendingCleanup();
  }

  private async load(): Promise<OAuthIndexEntry[]> {
    await this.drainPendingDeletes();
    if (this.cache) return this.cache;
    const result = await readStateFile(this.file, parseIndex);
    // A corrupt index reads as signed out; the evidence copy stays beside it.
    this.cache = result.status === "ok" ? result.value : [];
    return this.cache;
  }

  private async save(entries: OAuthIndexEntry[]): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true, mode: 0o700 });
    try {
      await writeFileAtomic(this.file, JSON.stringify({ version: 1, entries }), { mode: 0o600 });
      this.cache = entries;
    } catch (error) {
      const disk = await this.readDiskEntries();
      if (disk.status === "ok") this.cache = disk.value;
      else if (disk.status === "missing") this.cache = [];
      else this.cache = undefined;
      throw error;
    }
  }

  entries(): Promise<OAuthIndexEntry[]> {
    return this.locked(() => this.load());
  }

  async entry(id: string): Promise<OAuthIndexEntry | undefined> {
    return (await this.entries()).find((item) => item.id === id);
  }

  async credential(id: string): Promise<StoredCredential | undefined> {
    const raw = await this.values.get(vaultRef(id));
    if (!raw) return undefined;
    try {
      return parseCredential(raw);
    } catch {
      return undefined;
    }
  }

  /** Vault first, then the index, so a listed entry always has a credential behind it. */
  async put(entry: OAuthIndexEntry, credential: StoredCredential): Promise<void> {
    await this.locked(() => this.write(entry, credential, { preserveOnFailure: false }));
  }

  private async write(
    entry: OAuthIndexEntry,
    credential: StoredCredential,
    options: { preserveOnFailure: boolean },
  ): Promise<void> {
    const current = await this.load();
    const others = current.filter((item) => item.id !== entry.id);
    if (others.length >= MAX_ENTRIES) throw new Error("Too many MCP sign-ins.");
    const priorEntry = current.find((item) => item.id === entry.id);
    const ref = vaultRef(entry.id);
    const priorVaultRaw = options.preserveOnFailure ? undefined : await this.values.get(ref);
    const serialized = JSON.stringify(credential);
    await this.clearPendingRef(ref);
    try {
      await this.values.set(ref, serialized);
    } catch (setError) {
      // The vault writes atomically too: set() may throw after publishing the new value.
      if (!options.preserveOnFailure) {
        const vaultPublished =
          setError instanceof AtomicWritePublishedError ||
          (await this.values.get(ref).catch(() => undefined)) === serialized;
        if (vaultPublished) {
          if (priorVaultRaw === undefined) await this.deleteVaultRecoverable(ref);
          else await this.restoreVaultRecoverable(ref, priorVaultRaw);
        }
      }
      throw setError;
    }
    try {
      await this.save([...others, entry]);
      await this.drainPendingDeletes();
    } catch (error) {
      if (!options.preserveOnFailure && !(error instanceof AtomicWritePublishedError)) {
        const disk = await this.readDiskEntries();
        const published =
          disk.status === "ok" &&
          disk.value.some((item) => sameEntry(item, entry)) &&
          (!priorEntry || !sameEntry(priorEntry, entry));
        if (!published) {
          const provenNonPublished = !priorEntry
            ? (disk.status === "missing" && current.length === 0) ||
              (disk.status === "ok" && !disk.value.some((item) => item.id === entry.id))
            : disk.status === "ok" && disk.value.some((item) => sameEntry(item, priorEntry));
          if (provenNonPublished) {
            if (priorVaultRaw === undefined) await this.deleteVaultRecoverable(ref);
            else await this.restoreVaultRecoverable(ref, priorVaultRaw);
          }
        }
      }
      throw error;
    }
  }

  /**
   * True while the listed sign-in still holds the tokens `from` (undefined: no credential), so a
   * slow request cannot overwrite a newer sign-in or sign-out. Call only under the lock.
   */
  private async unchanged(id: string, from: StoredCredential | undefined): Promise<boolean> {
    const entry = (await this.load()).find((item) => item.id === id);
    if (entry?.state === "none") return false;
    const now = await this.credential(id);
    return (
      now?.tokens.accessToken === from?.tokens.accessToken &&
      now?.tokens.refreshToken === from?.tokens.refreshToken
    );
  }

  /** `put` for the result of a request that started from the credential `from`. */
  async putIfCurrent(
    entry: OAuthIndexEntry,
    credential: StoredCredential,
    from: StoredCredential,
  ): Promise<boolean> {
    return await this.locked(async () => {
      if (!(await this.unchanged(entry.id, from))) return false;
      // Preserve rotated refresh credentials in the vault even if index publication fails.
      await this.write(entry, credential, { preserveOnFailure: true });
      return true;
    });
  }

  /** `mark` for the result of a request that started from the credential `from`. */
  async markIfCurrent(
    entry: OAuthIndexEntry,
    from: StoredCredential | undefined,
  ): Promise<boolean> {
    return await this.locked(async () => {
      if (!(await this.unchanged(entry.id, from))) return false;
      const others = (await this.load()).filter((item) => item.id !== entry.id);
      if (others.length >= MAX_ENTRIES) throw new Error("Too many MCP sign-ins.");
      await this.save([...others, entry]);
      return true;
    });
  }

  /** Move once under the same lock as token refresh and sign-out. Never fall
   * back to an old login after an explicit profile sign-out. */
  async adopt(previous: string, id: string, name: string, account: string): Promise<void> {
    await this.locked(async () => {
      const entries = await this.load();
      const old = entries.find((item) => item.id === previous);
      if (!old || old.name !== name || old.account !== account || id === previous) return;
      const remaining = entries.filter((item) => item !== old);
      let copiedTarget = false;
      if (!remaining.some((item) => item.id === id)) {
        if (remaining.length >= MAX_ENTRIES) throw new Error("Too many MCP sign-ins.");
        if (old.state !== "none") {
          const credential = await this.credential(previous);
          if (!credential)
            throw new Error("MCP sign-in credential unavailable during profile adoption.");
          const targetRef = vaultRef(id);
          const serialized = JSON.stringify(credential);
          await this.clearPendingRef(targetRef);
          try {
            await this.values.set(targetRef, serialized);
          } catch (setError) {
            const vaultPublished =
              setError instanceof AtomicWritePublishedError ||
              (await this.values.get(targetRef).catch(() => undefined)) === serialized;
            if (vaultPublished) await this.deleteVaultRecoverable(targetRef);
            throw setError;
          }
          copiedTarget = true;
        }
        remaining.push({ ...old, id });
      }
      try {
        await this.save(remaining);
      } catch (error) {
        const disk = await this.readDiskEntries();
        const published =
          error instanceof AtomicWritePublishedError ||
          (disk.status === "ok" && !disk.value.some((item) => item.id === previous));
        if (published) {
          if (old.state !== "none") await this.deleteVaultRecoverable(vaultRef(previous));
        } else if (
          copiedTarget &&
          disk.status === "ok" &&
          disk.value.some((item) => item.id === previous) &&
          !disk.value.some((item) => item.id === id)
        ) {
          await this.deleteVaultRecoverable(vaultRef(id));
        }
        throw error;
      }
      if (old.state !== "none") await this.deleteVaultRecoverable(vaultRef(previous));
      await this.drainPendingDeletes();
    });
  }

  async mark(entry: OAuthIndexEntry): Promise<void> {
    await this.locked(async () => {
      const others = (await this.load()).filter((item) => item.id !== entry.id);
      if (others.length >= MAX_ENTRIES) throw new Error("Too many MCP sign-ins.");
      await this.save([...others, entry]);
    });
  }

  /** A late response authenticated with an earlier token cannot expire a new sign-in. */
  async rejectAccessToken(id: string, token: string): Promise<boolean> {
    return await this.locked(async () => {
      const entries = await this.load();
      const entry = entries.find((item) => item.id === id);
      const credential = entry?.state === "signed-in" ? await this.credential(id) : undefined;
      if (!entry || credential?.tokens.accessToken !== token) return false;
      await this.save(
        entries.map((item) =>
          item === entry ? { ...item, state: "expired", error: "access_token_rejected" } : item,
        ),
      );
      return true;
    });
  }

  async remove(id: string): Promise<void> {
    await this.locked(async () => {
      const current = await this.load();
      const next = current.filter((item) => item.id !== id);
      try {
        await this.save(next);
      } catch (error) {
        const disk = await this.readDiskEntries();
        const published =
          error instanceof AtomicWritePublishedError ||
          (disk.status === "ok" && !disk.value.some((item) => item.id === id));
        if (published) await this.deleteVaultRecoverable(vaultRef(id));
        throw error;
      }
      await this.deleteVaultRecoverable(vaultRef(id));
      await this.drainPendingDeletes();
    });
  }

  async signOutProject(entry: OAuthIndexEntry): Promise<void> {
    await this.locked(async () => {
      const entries = await this.load();
      const others = entries.filter((item) => item.id !== entry.id);
      if (others.length >= MAX_ENTRIES) throw new Error("Too many MCP sign-ins.");
      const needsDelete = entries.some((item) => item.id === entry.id && item.state !== "none");
      try {
        await this.save([...others, entry]);
      } catch (error) {
        if (needsDelete) {
          const disk = await this.readDiskEntries();
          const published =
            error instanceof AtomicWritePublishedError ||
            (disk.status === "ok" &&
              disk.value.some((item) => item.id === entry.id && item.state === "none"));
          if (published) await this.deleteVaultRecoverable(vaultRef(entry.id));
        }
        throw error;
      }
      if (needsDelete) await this.deleteVaultRecoverable(vaultRef(entry.id));
      await this.drainPendingDeletes();
    });
  }
}
