import { randomUUID } from "node:crypto";
import { mkdir, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import type { SecretValueStore } from "../../secrets/secret-store";
import {
  AtomicWritePublishedError,
  readStateFile,
  writeFileAtomic,
} from "../../storage/atomic-write";
import { projectMcpAccount } from "./project-credentials";
import { mcpServerIdentity } from "./inventory";
import { safeUrl } from "./oauth/net";
import { MCP_SHARING, readToolNames } from "./policy";

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/);
const revision = z.string().uuid();
const safeEndpointUrl = z
  .string()
  .trim()
  .max(2048)
  .refine((value) => {
    try {
      safeUrl(value);
      return true;
    } catch {
      return false;
    }
  });
const oauthConfig = z.strictObject({
  clientId: z.string().trim().min(1).max(512),
  hasClientSecret: z.boolean().optional(),
  issuer: safeEndpointUrl.optional(),
  tokenEndpoint: safeEndpointUrl.optional(),
});
export type ManagedMcpOAuth = z.infer<typeof oauthConfig>;
const config = z.union([
  z.strictObject({
    url: z
      .string()
      .max(4096)
      .refine((value) => {
        const url = URL.parse(value);
        return (
          !!url && ["http:", "https:"].includes(url.protocol) && !url.username && !url.password
        );
      }),
    type: z.enum(["http", "sse"]).optional(),
    oauth: oauthConfig.optional(),
  }),
  z.strictObject({
    command: z.string().trim().min(1).max(4096),
    args: z.array(z.string().max(8192)).max(128).optional(),
    cwd: z
      .string()
      .trim()
      .min(1)
      .max(4096)
      .refine((value) => isAbsolute(value) && !["\0", "\r", "\n"].some((ch) => value.includes(ch)))
      .optional(),
    type: z.literal("stdio").optional(),
  }),
]);
const sharing = z.enum(MCP_SHARING);
const readTools = z.array(z.string()).refine((names) => !!readToolNames(names));
const oauthClientSecret = z.string().min(1).max(4096).nullable().optional();
const entry = z.strictObject({
  name,
  id: revision,
  revision,
  config,
  enabled: z.boolean(),
  /** Absent means automatic process sharing. */
  sharing: sharing.optional(),
  /** Tools the server does not classify and the owner says only read. */
  readTools: readTools.optional(),
});
const entries = z
  .array(entry)
  .max(200)
  .refine((items) => new Set(items.map((item) => item.name)).size === items.length);
const operation = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("get"), name }),
  z.strictObject({ action: z.literal("add"), name, config, oauthClientSecret }),
  z.strictObject({ action: z.literal("update"), name, revision, config, oauthClientSecret }),
  z.strictObject({ action: z.literal("setEnabled"), name, revision, enabled: z.boolean() }),
  z.strictObject({
    action: z.literal("setSharing"),
    name,
    revision,
    sharing: sharing.nullish(),
  }),
  z.strictObject({ action: z.literal("setReadTools"), name, revision, readTools }),
  z.strictObject({ action: z.literal("remove"), name, revision }),
]);
export type ManagedMcpServer = z.infer<typeof entry>;
const secretRef = (id: string) => `managed-oauth-secret:${id}`;
const identity = (value: ManagedMcpServer["config"]) =>
  mcpServerIdentity(
    "url" in value
      ? { kind: "http", url: value.url }
      : { kind: "stdio", command: value.command, args: value.args },
  );

/** A sharing change sets or clears the choice; every other change keeps it. */
function sharingAfter(change: z.infer<typeof operation>, item: ManagedMcpServer | undefined) {
  const next = change.action === "setSharing" ? (change.sharing ?? undefined) : item?.sharing;
  return next ? { sharing: next } : {};
}

/** The owner's word is about one server, so a different command or address drops it. */
function readToolsAfter(
  change: z.infer<typeof operation>,
  item: ManagedMcpServer | undefined,
  nextConfig: ManagedMcpServer["config"],
) {
  const same = !!item && identity(item.config) === identity(nextConfig);
  const next =
    change.action === "setReadTools"
      ? readToolNames(change.readTools)
      : same
        ? item.readTools
        : undefined;
  return next?.length ? { readTools: next } : {};
}

function normalizeOAuth(
  nextConfig: ManagedMcpServer["config"],
  prevConfig: ManagedMcpServer["config"] | undefined,
  secretInput: string | null | undefined,
): { config: ManagedMcpServer["config"]; secretAction: "keep" | "clear" | { set: string } } {
  if (!("url" in nextConfig) || !nextConfig.oauth) {
    return {
      config: nextConfig,
      secretAction:
        prevConfig && "url" in prevConfig && prevConfig.oauth?.hasClientSecret ? "clear" : "keep",
    };
  }
  const prevOAuth = prevConfig && "url" in prevConfig ? prevConfig.oauth : undefined;
  const sameClient = prevOAuth?.clientId === nextConfig.oauth.clientId;
  let hasClientSecret = false;
  let secretAction: "keep" | "clear" | { set: string } = "keep";
  if (typeof secretInput === "string") {
    hasClientSecret = true;
    secretAction = { set: secretInput };
  } else if (secretInput === null) {
    hasClientSecret = false;
    secretAction = "clear";
  } else if (sameClient && prevOAuth?.hasClientSecret) {
    hasClientSecret = true;
    secretAction = "keep";
  } else if (prevOAuth?.hasClientSecret) {
    hasClientSecret = false;
    secretAction = "clear";
  }
  const { hasClientSecret: _ignored, ...restOAuth } = nextConfig.oauth;
  return {
    config: {
      ...nextConfig,
      oauth: {
        ...restOAuth,
        ...(hasClientSecret ? { hasClientSecret: true } : {}),
      },
    },
    secretAction,
  };
}

type PendingSecretCleanup = {
  version: 1;
  deletes: string[];
  restoreFailed?: string[];
};

function parsePendingCleanup(text: string): PendingSecretCleanup {
  const value = JSON.parse(text) as Partial<PendingSecretCleanup>;
  if (value?.version !== 1 || !Array.isArray(value.deletes))
    throw new Error("Invalid pending secret cleanup record.");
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

export class ManagedMcpServers {
  private writes = Promise.resolve();
  private readonly cleanupFile: string;
  private pendingLoaded = false;
  private cleanupUnreadable = false;
  private cleanupCorrupt = false;
  private readonly pendingDeletes = new Set<string>();
  private readonly restoreFailed = new Set<string>();
  private readonly diskPendingDeletes = new Set<string>();
  constructor(
    private readonly directory: string,
    private readonly secrets?: SecretValueStore,
  ) {
    this.cleanupFile = join(this.directory, "pending-secret-cleanup.json");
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
            "Pending MCP OAuth client secret cleanup record on disk is corrupt; ignoring it and replacing or removing on next save.",
          );
        }
      }
    } catch (error) {
      this.cleanupUnreadable = true;
      console.warn(
        "Failed to read pending MCP OAuth client secret cleanup record:",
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
          "Failed to remove pending MCP OAuth client secret cleanup record:",
          error instanceof Error ? error.message : String(error),
        );
        if (options?.throwOnError) throw error;
      }
      return;
    }
    const payload: PendingSecretCleanup = {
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
          "Pending MCP OAuth client secret cleanup record published with post-rename warning:",
          error.message,
        );
        return;
      }
      console.warn(
        "Failed to persist pending MCP OAuth client secret cleanup record:",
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
          "Cannot save MCP OAuth client secret while pending secret cleanup record on disk is unreadable; retry shortly.",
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
        "Cannot save MCP OAuth client secret until pending secret cleanup is cancelled on disk; retry shortly.",
        { cause: error },
      );
    }
  }

  private async deleteSecretRecoverable(ref: string, id: string): Promise<void> {
    if (!this.secrets) return;
    await this.loadPendingCleanup();
    try {
      await this.secrets.delete(ref);
      const changed = this.pendingDeletes.delete(ref) || this.restoreFailed.delete(ref);
      if (changed) await this.savePendingCleanup();
    } catch (error) {
      this.pendingDeletes.add(ref);
      await this.savePendingCleanup();
      console.warn(
        `Deferred MCP OAuth client secret cleanup failed for ${id}; will retry on next change:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async restoreSecretRecoverable(
    ref: string,
    id: string,
    priorSecret: string,
  ): Promise<void> {
    if (!this.secrets) return;
    await this.loadPendingCleanup();
    try {
      await this.secrets.set(ref, priorSecret);
      if (this.restoreFailed.delete(ref)) await this.savePendingCleanup();
    } catch (error) {
      const restored =
        error instanceof AtomicWritePublishedError ||
        (await this.secrets.get(ref).catch(() => undefined)) === priorSecret;
      if (restored) {
        if (this.restoreFailed.delete(ref)) await this.savePendingCleanup();
        return;
      }
      this.restoreFailed.add(ref);
      await this.savePendingCleanup();
      console.warn(
        `Failed to restore prior MCP OAuth client secret for ${id} after unpublished change:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  private async drainPendingDeletes(): Promise<void> {
    if (!this.secrets) return;
    await this.loadPendingCleanup();
    if (!this.pendingDeletes.size) {
      if (!this.restoreFailed.size && (this.diskPendingDeletes.size || this.cleanupCorrupt))
        await this.savePendingCleanup();
      return;
    }
    let changed = false;
    for (const ref of this.pendingDeletes) {
      try {
        await this.secrets.delete(ref);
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

  async clientSecret(id: string): Promise<string | undefined> {
    return await this.secrets?.get(secretRef(id));
  }

  private path(cwd?: string) {
    return join(
      this.directory,
      cwd ? projectMcpAccount(cwd).replace(":", "-") + ".json" : "global.json",
    );
  }

  private async readScope(cwd?: string) {
    const result = await readStateFile(this.path(cwd), (text) => entries.parse(JSON.parse(text)), {
      quarantine: false,
    });
    if (result.status === "ok") return result.value;
    if (result.status === "missing") return [];
    throw new Error("The Hub server registry is unreadable.");
  }

  async list(cwd?: string) {
    if (
      this.secrets &&
      (!this.pendingLoaded ||
        this.pendingDeletes.size > 0 ||
        this.diskPendingDeletes.size > 0 ||
        this.cleanupCorrupt)
    ) {
      const drain = this.writes.then(() => this.drainPendingDeletes());
      this.writes = drain.then(
        () => undefined,
        () => undefined,
      );
      await drain;
    }
    return await this.readScope(cwd);
  }

  async call(input: unknown, cwd: string | undefined, authorize: () => Promise<void>) {
    const parsed = operation.safeParse(input);
    if (!parsed.success) throw new Error("Invalid Hub server configuration.");
    const change = parsed.data;
    const execute = async () => {
      await this.drainPendingDeletes();
      const current = await this.readScope(cwd);
      const item = current.find((server) => server.name === change.name);
      if (change.action === "get") {
        if (!item) throw new Error("Hub server not found.");
        return item;
      }
      if (change.action === "add" ? !!item : item?.revision !== change.revision)
        throw new Error("The Hub server changed. Refresh and try again.");
      const next = current.filter((server) => server.name !== change.name);
      const id = item?.id ?? randomUUID();
      let secretAction: "keep" | "clear" | { set: string } = "keep";
      let saved: ManagedMcpServer | undefined;
      if (change.action === "remove") {
        if (item && "url" in item.config && item.config.oauth?.hasClientSecret)
          secretAction = "clear";
      } else {
        let nextConfig = "config" in change ? change.config : item!.config;
        if (change.action === "add" || change.action === "update") {
          const normalized = normalizeOAuth(nextConfig, item?.config, change.oauthClientSecret);
          nextConfig = normalized.config;
          secretAction = normalized.secretAction;
        }
        saved = {
          name: change.name,
          id,
          revision: randomUUID(),
          config: nextConfig,
          enabled: change.action === "setEnabled" ? change.enabled : (item?.enabled ?? true),
          ...sharingAfter(change, item),
          ...readToolsAfter(change, item, nextConfig),
        };
      }
      if (saved) {
        if (next.some((server) => identity(server.config) === identity(saved.config)))
          throw new Error("This MCP server already has a connection in this scope.");
        next.push(saved);
      }
      const data = entries.safeParse(next);
      if (!data.success) throw new Error("Too many Hub servers in this scope.");
      const path = this.path(cwd);
      await mkdir(dirname(path), { recursive: true });
      await authorize();
      const ref = secretRef(id);
      let priorSecret: string | undefined;
      if (typeof secretAction === "object") {
        if (!this.secrets) throw new Error("OAuth client secret storage is unavailable.");
        priorSecret = await this.secrets.get(ref);
        await this.clearPendingRef(ref);
        try {
          await this.secrets.set(ref, secretAction.set);
        } catch (setError) {
          // The vault writes atomically too: set() may throw after publishing the new value.
          const vaultPublished =
            setError instanceof AtomicWritePublishedError ||
            (await this.secrets.get(ref).catch(() => undefined)) === secretAction.set;
          if (vaultPublished) {
            if (priorSecret === undefined) await this.deleteSecretRecoverable(ref, id);
            else await this.restoreSecretRecoverable(ref, id, priorSecret);
          }
          throw setError;
        }
      }
      try {
        await writeFileAtomic(path, JSON.stringify(data.data, null, 2), { mode: 0o600 });
      } catch (error) {
        const readback = await readStateFile(path, (text) => entries.parse(JSON.parse(text)), {
          quarantine: false,
        }).catch(() => undefined);
        const published =
          error instanceof AtomicWritePublishedError ||
          (readback?.status === "ok" &&
            (saved
              ? readback.value.some(
                  (server) =>
                    server.name === saved.name &&
                    server.id === saved.id &&
                    server.revision === saved.revision,
                )
              : !readback.value.some(
                  (server) => server.name === item!.name && server.revision === item!.revision,
                )));
        if (published) {
          if (secretAction === "clear") await this.deleteSecretRecoverable(ref, id);
        } else if (typeof secretAction === "object") {
          const provenNonPublished = !item
            ? (readback?.status === "missing" && current.length === 0) ||
              (readback?.status === "ok" &&
                !readback.value.some((server) => server.name === saved!.name))
            : readback?.status === "ok" &&
              readback.value.some(
                (server) =>
                  server.name === item.name &&
                  server.id === item.id &&
                  server.revision === item.revision,
              );
          if (provenNonPublished) {
            if (priorSecret === undefined) await this.deleteSecretRecoverable(ref, id);
            else await this.restoreSecretRecoverable(ref, id, priorSecret);
          }
        }
        throw error;
      }
      if (secretAction === "clear") await this.deleteSecretRecoverable(ref, id);
      await this.drainPendingDeletes();
      return saved ?? { removed: true };
    };
    const request = this.writes.then(execute);
    this.writes = request.then(
      () => undefined,
      () => undefined,
    );
    return request;
  }
}
