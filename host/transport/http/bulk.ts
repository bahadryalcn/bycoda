import {
  normalizeJsonWire,
  readNormalizedJsonWire,
  type NormalizedJsonWire,
} from "../normalized-wire";
import { DEVICE_PROOF_REFUSAL_HEADERS, type DeviceProofGate } from "../../security/device-proof";
import { createHash, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import {
  BulkDescriptorSchema,
  BULK_HTTP_SPAN_BYTES,
  WS_LIMITS,
  type BulkDescriptor,
  type JsonValue,
} from "../../../src/shared/model/host-contracts";

export type BulkLease = Readonly<{
  principalId: string;
  resource: string;
  dependencyKeys: readonly string[];
}>;
type Entry = {
  descriptor: BulkDescriptor;
  principalId: string;
  resource: string;
  dependencyKeys: readonly string[];
  bytes: Buffer;
  touched: number;
  /** Idle expiry: slides forward each time the owner reads a chunk, never past `hardDeadline`. */
  deadline: number;
  /** Absolute end of life, so an abandoned or endlessly polled transfer is still reclaimed. */
  hardDeadline: number;
  authorities: readonly (() => Promise<boolean>)[];
  users: number;
  retained: boolean;
  /** Last time a chunk was served; a transfer with a recent chunk is mid-download. */
  lastServed?: number;
  /** The final chunk was served; nothing more is expected. */
  finished?: boolean;
};
/** A transfer that served a chunk this recently is still being downloaded. */
const DOWNLOAD_PIN_MS = 30_000;
const gzipAsync = promisify(gzip);
/** Below this a gzip header and one network packet leave nothing to gain. */
const MIN_GZIP_BYTES = 1024;

/** True when the client lists gzip and does not refuse it with `q=0`. */
export function acceptsGzip(header: string | string[] | undefined): boolean {
  return String(header ?? "")
    .split(",")
    .some((entry) => /^\s*gzip\s*(?:;\s*q=(?!0(?:\.0*)?\s*$)[0-9.]+\s*)?$/i.test(entry));
}

export class HostBulkError extends Error {
  constructor(
    readonly status: 404 | 409 | 413 | 429,
    message: string,
  ) {
    super(message);
  }
}

/** Immutable principal/resource-scoped JSON transfers; URLs never carry credentials. */
export class HostBulkTransfers {
  private readonly entries = new Map<string, Entry>();
  private readonly leases = new Set<BulkLease>();
  private readonly authorities = new WeakMap<BulkLease, (() => Promise<boolean>)[]>();
  private bytes = 0;
  private chunkJobs = 0;
  private stopped = false;
  private readonly now: () => number;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly limits;

  constructor(
    private readonly options: {
      environmentId: string;
      now?: () => number;
      limits?: Partial<{
        maxTransfers: number;
        maxBytes: number;
        maxSnapshotBytes: number;
        maxLeases: number;
        ttlMs: number;
        maxLifetimeMs: number;
        chunkBytes: number;
      }>;
    },
  ) {
    this.now = options.now ?? Date.now;
    this.limits = {
      // One phone opens up to 32 project lists, a chat and its reads at once and downloads two at a
      // time. A lower count evicted the ones still waiting; memory is bounded by `maxBytes`.
      maxTransfers: 64,
      maxBytes: 128 * 1024 * 1024,
      maxSnapshotBytes: 32 * 1024 * 1024,
      maxLeases: WS_LIMITS.maxReadJobs + WS_LIMITS.maxControlJobs,
      // Idle window between chunk reads. The descriptor carries the hard deadline.
      ttlMs: 120_000,
      // Hard cap from creation: a slow link can keep a download alive, never forever.
      maxLifetimeMs: 15 * 60_000,
      chunkBytes: WS_LIMITS.streamChunkBytes,
      ...options.limits,
    };
    for (const value of Object.values(this.limits))
      if (!Number.isSafeInteger(value) || value < 1)
        throw new Error("Invalid bulk transfer resource limit.");
    if (this.limits.chunkBytes > WS_LIMITS.streamChunkBytes)
      throw new Error("Bulk chunk exceeds wire limit.");
    this.timer = setInterval(() => this.prune(), Math.min(this.limits.ttlMs, 30_000));
    this.timer.unref();
  }

  begin(principalId: string, resource: string, dependencyKeys: readonly string[] = []): BulkLease {
    this.prune();
    if (this.stopped || !principalId || !resource)
      throw new HostBulkError(409, "Transfer context is unavailable.");
    if (this.leases.size >= this.limits.maxLeases)
      throw new HostBulkError(429, "Transfer admission is busy.");
    if (
      dependencyKeys.length > 1024 ||
      dependencyKeys.some((key) => typeof key !== "string" || !key)
    )
      throw new HostBulkError(409, "Transfer dependencies are invalid.");
    const lease = Object.freeze({
      principalId,
      resource,
      dependencyKeys: Object.freeze([...new Set(dependencyKeys)].sort()),
    });
    this.leases.add(lease);
    this.authorities.set(lease, []);
    return lease;
  }

  retainAuthority(lease: BulkLease, check: () => Promise<boolean>): void {
    if (!this.leases.has(lease)) throw new HostBulkError(409, "Transfer context changed.");
    const checks = this.authorities.get(lease)!;
    if (!checks.includes(check)) checks.push(check);
  }

  release(lease: BulkLease): void {
    this.leases.delete(lease);
  }

  /** Validate the domain result before encoding. A stale/delete-invalidated lease cannot retain content. */
  encode(lease: BulkLease, value: JsonValue, inlineBytes: number): JsonValue {
    if (!this.leases.has(lease) || this.stopped)
      throw new HostBulkError(409, "Transfer context changed; refresh the resource.");
    if (!Number.isSafeInteger(inlineBytes) || inlineBytes < 1)
      throw new Error("Invalid inline bulk budget.");
    return this.encodeBytes(lease, Buffer.from(JSON.stringify(value), "utf8"), inlineBytes, value);
  }

  /** Internal captured-byte path; caller retains domain/JSON schema validation. */
  encodeNormalized(lease: BulkLease, capture: NormalizedJsonWire, inlineBytes: number): JsonValue {
    return this.encodeCaptured(lease, capture, inlineBytes);
  }
  /** Keeps the original capture when it fits inline, avoiding a `JSON.parse` of the payload. */
  encodeNormalizedCapture(
    lease: BulkLease,
    capture: NormalizedJsonWire,
    inlineBytes: number,
  ): NormalizedJsonWire {
    if (!this.leases.has(lease) || this.stopped)
      throw new HostBulkError(409, "Transfer context changed; refresh the resource.");
    if (!Number.isSafeInteger(inlineBytes) || inlineBytes < 1)
      throw new Error("Invalid inline bulk budget.");
    const normalized = readNormalizedJsonWire(capture);
    if (normalized.byteLength <= inlineBytes) return capture;
    return normalizeJsonWire(
      this.encodeBytes(lease, Buffer.from(normalized.serialized, "utf8"), inlineBytes, null),
    );
  }
  private encodeCaptured(
    lease: BulkLease,
    capture: NormalizedJsonWire,
    inlineBytes: number,
  ): JsonValue {
    if (!this.leases.has(lease) || this.stopped)
      throw new HostBulkError(409, "Transfer context changed; refresh the resource.");
    if (!Number.isSafeInteger(inlineBytes) || inlineBytes < 1)
      throw new Error("Invalid inline bulk budget.");
    const normalized = readNormalizedJsonWire(capture);
    if (normalized.byteLength <= inlineBytes) return normalized.wire as JsonValue;
    return this.encodeBytes(
      lease,
      Buffer.from(normalized.serialized, "utf8"),
      inlineBytes,
      normalized.wire as JsonValue,
    );
  }
  private encodeBytes(
    lease: BulkLease,
    bytes: Buffer,
    inlineBytes: number,
    value: JsonValue,
  ): JsonValue {
    if (bytes.length <= inlineBytes) return value;
    if (bytes.length > this.limits.maxSnapshotBytes || bytes.length > this.limits.maxBytes)
      throw new HostBulkError(
        413,
        "Content exceeds the transfer budget; use bounded history pages.",
      );
    this.prune();
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const authorities = Object.freeze([...(this.authorities.get(lease) ?? [])]);
    for (const entry of this.entries.values())
      if (
        entry.principalId === lease.principalId &&
        entry.resource === lease.resource &&
        entry.authorities.length === authorities.length &&
        entry.authorities.every((check, index) => check === authorities[index]) &&
        entry.dependencyKeys.length === lease.dependencyKeys.length &&
        entry.dependencyKeys.every((key, index) => key === lease.dependencyKeys[index]) &&
        entry.descriptor.sha256 === sha256
      ) {
        // A fresh request for the same content renews the idle window.
        this.renewEntry(entry);
        return { $bulk: entry.descriptor };
      }
    while (
      this.entries.size >= this.limits.maxTransfers ||
      this.bytes + bytes.length > this.limits.maxBytes
    ) {
      // A transfer that was downloaded goes before one whose reader has not started.
      let oldest: Entry | undefined;
      for (const entry of this.entries.values())
        if (
          !this.downloading(entry) &&
          (!oldest ||
            (!entry.finished === !oldest.finished
              ? entry.touched < oldest.touched
              : entry.finished))
        )
          oldest = entry;
      if (!oldest) {
        // Every entry is mid-download: evicting one would 404 its reader and force a
        // full resync, so exceed the slot count (not the byte budget) up to twice over.
        if (
          this.entries.size < this.limits.maxTransfers * 2 &&
          this.bytes + bytes.length <= this.limits.maxBytes
        )
          break;
        throw new HostBulkError(429, "Transfer capacity is busy.");
      }
      this.remove(oldest.descriptor.transferId);
    }
    const created = this.now();
    const hardDeadline = created + Math.max(this.limits.maxLifetimeMs, this.limits.ttlMs);
    const descriptor = BulkDescriptorSchema.parse({
      kind: "bulk",
      transferId: randomUUID(),
      environmentId: this.options.environmentId,
      totalBytes: bytes.length,
      chunkBytes: this.limits.chunkBytes,
      sha256,
      // Clients use this as a ceiling for the whole download. Idle expiry is enforced here.
      expiresAt: hardDeadline,
    });
    this.entries.set(descriptor.transferId, {
      descriptor,
      principalId: lease.principalId,
      resource: lease.resource,
      dependencyKeys: lease.dependencyKeys,
      bytes,
      touched: created,
      deadline: created + this.limits.ttlMs,
      hardDeadline,
      authorities,
      users: 0,
      retained: true,
    });
    this.bytes += bytes.length;
    return { $bulk: descriptor };
  }

  /** Hands an existing transfer to another reader; false when it was evicted or expired. */
  renew(transferId: string): boolean {
    this.prune();
    const entry = this.entries.get(transferId);
    if (!entry || this.stopped) return false;
    this.renewEntry(entry);
    return true;
  }
  private renewEntry(entry: Entry): void {
    entry.touched = this.now();
    entry.finished = false;
    this.slide(entry);
  }

  chunk(principalId: string, transferId: string, offset: number): Buffer {
    const entry = this.lookup(principalId, transferId, offset);
    if (entry.authorities.length)
      throw new HostBulkError(409, "Transfer requires its retained authority.");
    const chunk = this.copyChunk(entry, offset);
    this.served(entry, offset, chunk.length);
    return chunk;
  }

  /** The final check and write belong to this entry's original result, never a
   * newer request or socket. No await separates the final lookup and body write.
   * `encode` (compression) awaits, so it runs before those last checks. */
  async writeAuthorizedChunk(
    principalId: string,
    transferId: string,
    offset: number,
    current: () => Promise<boolean>,
    write: (chunk: Buffer) => unknown,
    alreadyAuthenticated = false,
    span?: number,
    encode?: (chunk: Buffer) => Promise<Buffer>,
  ): Promise<void> {
    const entry = this.lookup(principalId, transferId, offset);
    if (this.chunkJobs >= this.limits.maxLeases)
      throw new HostBulkError(429, "Transfer admission is busy.");
    this.chunkJobs++;
    entry.users++;
    try {
      if (!alreadyAuthenticated && !(await current()))
        throw new HostBulkError(404, "Transfer is unavailable.");
      for (const check of entry.authorities) {
        if (!(await check())) throw new HostBulkError(404, "Transfer is unavailable.");
      }
      const chunk = this.copyChunk(entry, offset, span);
      const encoding = encode && chunk.length >= MIN_GZIP_BYTES ? encode : undefined;
      const body = encoding ? await encoding(chunk) : chunk;
      // The original check and the encoding may await. Recheck the actual fetch principal
      // afterward, then the original result (including its deadline) after that await too.
      if ((entry.authorities.length || encoding) && !(await current()))
        throw new HostBulkError(404, "Transfer is unavailable.");
      for (const check of entry.authorities) {
        if (!(await check())) throw new HostBulkError(404, "Transfer is unavailable.");
      }
      if (this.lookup(principalId, transferId, offset) !== entry)
        throw new HostBulkError(404, "Transfer is unavailable.");
      this.served(entry, offset, chunk.length);
      await write(body);
    } finally {
      this.chunkJobs--;
      entry.users--;
      if (!entry.retained && entry.users === 0) this.bytes -= entry.bytes.length;
    }
  }

  private lookup(principalId: string, transferId: string, offset: number): Entry {
    this.prune();
    const entry = this.entries.get(transferId);
    if (!entry || entry.principalId !== principalId || this.stopped)
      throw new HostBulkError(404, "Transfer is unavailable; refresh the resource.");
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= entry.bytes.length ||
      offset % entry.descriptor.chunkBytes !== 0
    )
      throw new HostBulkError(409, "Transfer offset is outside the chunk boundary.");
    return entry;
  }
  private downloading(entry: Entry): boolean {
    return (
      entry.users > 0 ||
      (!entry.finished &&
        entry.lastServed !== undefined &&
        this.now() - entry.lastServed < DOWNLOAD_PIN_MS)
    );
  }
  /** Slide the idle expiry forward; only an owner-scoped, fully authorized read reaches this. */
  private slide(entry: Entry): void {
    entry.deadline = Math.min(
      entry.hardDeadline,
      Math.max(entry.deadline, this.now() + this.limits.ttlMs),
    );
  }
  private served(entry: Entry, offset: number, length: number): void {
    entry.touched = this.now();
    entry.lastServed = entry.touched;
    entry.finished = offset + length >= entry.bytes.length;
    this.slide(entry);
  }
  private copyChunk(entry: Entry, offset: number, span?: number): Buffer {
    // A client that asks for a span gets whole descriptor chunks up to the clamp; an older
    // client sends none and keeps one chunk per request.
    const unit = entry.descriptor.chunkBytes;
    const length =
      span === undefined
        ? unit
        : Math.max(unit, Math.floor(Math.min(span, BULK_HTTP_SPAN_BYTES) / unit) * unit);
    // Never expose the retained backing buffer to callers.
    return Buffer.from(entry.bytes.subarray(offset, offset + length));
  }

  invalidate(resource: string): void {
    for (const lease of this.leases)
      if (lease.resource === resource || lease.dependencyKeys.includes(resource))
        this.leases.delete(lease);
    for (const [id, entry] of this.entries)
      if (entry.resource === resource || entry.dependencyKeys.includes(resource)) this.remove(id);
  }

  close(): void {
    this.stopped = true;
    clearInterval(this.timer);
    for (const id of this.entries.keys()) this.remove(id);
    this.leases.clear();
  }
  private remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry) {
      entry.retained = false;
      if (entry.users === 0) this.bytes -= entry.bytes.length;
    }
    this.entries.delete(id);
  }
  private prune(): void {
    for (const [id, entry] of this.entries) if (entry.deadline <= this.now()) this.remove(id);
  }
}

/** Internal retained-copy dependencies, independent of the public stream target enum.
 * Register before a domain owner can capture data, including on-read mutations. */
export function hostBulkDependencies(
  method: string,
  params: Record<string, unknown>,
  notesProjectCwd?: string,
): readonly string[] {
  const item = (prefix: string, value: unknown) =>
    typeof value === "string" ? [`${prefix}:${value}`] : [];
  const jsonId = (value: unknown): unknown => {
    if (typeof value !== "string") return undefined;
    try {
      return (JSON.parse(value) as { id?: unknown } | null)?.id;
    } catch {
      return undefined;
    }
  };
  const crewProject = typeof params.projectId === "string" ? params.projectId : "";
  switch (method) {
    case "crews.list":
      return [
        "crew-definitions:global",
        `crew-definitions:project:${crewProject}`,
        "crew-agents:global",
        `crew-agents:project:${crewProject}`,
        `crew-runs:project:${crewProject}`,
        `tasks:project:${crewProject}`,
      ];
    case "crews.inspect":
      return [
        ...item("crew-definition", params.definitionId),
        "crew-agents:global",
        `crew-agents:project:${crewProject}`,
      ];
    case "crews.save":
      return [
        ...item("crew-definition", (params.definition as Record<string, unknown> | undefined)?.id),
        ...item("crew-definition", jsonId(params.definitionJson)),
      ];
    case "crews.agent.save":
      return [
        ...item("crew-agent", (params.agent as Record<string, unknown> | undefined)?.id),
        ...item("crew-agent", jsonId(params.agentJson)),
      ];
    case "crews.get":
      return [...item("crew-run", params.runId), `tasks:project:${crewProject}`];
    case "crews.start":
    case "crews.pause":
    case "crews.stop":
    case "crews.resume":
    case "crews.finish":
      return [...item("crew-run", params.runId), `crew-runs:project:${crewProject}`];
    case "crews.assign":
    case "crews.request":
    case "crews.resolve":
    case "crews.respond":
    case "crews.answer":
      return item("crew-run", params.runId);
    case "crews.accept":
      return [...item("crew-run", params.runId), ...item("task", params.taskId)];
    case "tasks.list":
      return typeof params.projectId === "string"
        ? [`tasks:project:${params.projectId}`]
        : ["tasks:all"];
    case "tasks.snapshotWithCursor":
    case "tasks.events":
      return ["tasks:all"];
    case "tasks.save":
      return item("task", (params.task as Record<string, unknown> | undefined)?.id);
    case "tasks.reorder":
      return Array.isArray(params.taskIds) ? params.taskIds.flatMap((id) => item("task", id)) : [];
    case "tasks.move":
    case "tasks.start":
    case "tasks.retarget":
    case "tasks.review.recheck":
    case "tasks.finishWithFindings":
    case "tasks.notes.read":
    case "tasks.notes.resolve":
    case "tasks.evaluation.save":
      return item("task", params.taskId);
    case "epics.list":
      return ["epics:all"];
    case "stewards.list":
      return ["stewards:all"];
    case "stewards.save":
      return item("steward", (params.steward as Record<string, unknown> | undefined)?.id);
    case "stewards.runNow":
      return item("steward", params.stewardId);
    case "epics.create":
      return item("goal", (params.epic as Record<string, unknown> | undefined)?.id);
    case "epics.finalReview.recheck":
    case "epics.approve":
    case "epics.update":
    case "epics.replan":
    case "epics.cancel":
      return item("goal", params.epicId);
    case "automations.list":
      return ["automations:all"];
    case "automations.save":
      return item("automation", (params.automation as Record<string, unknown> | undefined)?.id);
    case "automations.runs":
      return item("automation-runs", params.automationId);
    case "notes.list":
      if (typeof params.sessionId === "string") return [`notes:session:${params.sessionId}`];
      // Composition resolves projectId to the same exact cwd used by Notes storage.
      return notesProjectCwd === undefined ? ["notes:all"] : [`notes:cwd:${notesProjectCwd}`];
    case "notes.get":
      return item("note", params.id);
    case "notes.upsert":
      return item("note", (params.note as Record<string, unknown> | undefined)?.id);
    default:
      // In particular, a delete acknowledgement must survive its own invalidation.
      return [];
  }
}

export function taskBulkDeleteKeys(task: { id: string; projectId: string }): readonly string[] {
  return [`task:${task.id}`, `tasks:project:${task.projectId}`, "tasks:all"];
}

export function noteBulkDeleteKeys(note: {
  id: string;
  sourceCwd?: string;
  sourceSessionId?: string;
}): readonly string[] {
  return [
    `note:${note.id}`,
    "notes:all",
    ...(note.sourceCwd === undefined ? [] : [`notes:cwd:${note.sourceCwd}`]),
    ...(note.sourceSessionId === undefined ? [] : [`notes:session:${note.sourceSessionId}`]),
  ];
}

export function epicBulkDeleteKeys(epic: { id: string }): readonly string[] {
  return [`goal:${epic.id}`, "epics:all"];
}

export function stewardBulkDeleteKeys(steward: { id: string }): readonly string[] {
  return [`steward:${steward.id}`, "stewards:all"];
}

export function crewDefinitionBulkDeleteKeys(change: {
  definitionId: string;
  projectId?: string;
}): readonly string[] {
  return [
    `crew-definition:${change.definitionId}`,
    change.projectId === undefined
      ? "crew-definitions:global"
      : `crew-definitions:project:${change.projectId}`,
  ];
}
export function crewAgentBulkDeleteKeys(change: {
  agentId: string;
  projectId?: string;
}): readonly string[] {
  return [
    `crew-agent:${change.agentId}`,
    change.projectId === undefined
      ? "crew-agents:global"
      : `crew-agents:project:${change.projectId}`,
  ];
}
export function crewRunBulkDeleteKeys(change: {
  runId: string;
  projectId: string;
}): readonly string[] {
  return [`crew-run:${change.runId}`, `crew-runs:project:${change.projectId}`];
}

export function automationBulkDeleteKeys(automation: { id: string }): readonly string[] {
  // The existing storage FK deletes automation_runs with its configuration.
  return [`automation:${automation.id}`, `automation-runs:${automation.id}`, "automations:all"];
}

export function createHostBulkHandler(options: {
  transfers: HostBulkTransfers;
  authenticate: (token: string) => Promise<string | null>;
  /** Device proof-of-possession for this request; runs once, before the credential is read. */
  proof?: DeviceProofGate;
}) {
  return async (request: IncomingMessage, response: ServerResponse): Promise<boolean> => {
    if (!request.url?.startsWith("/ws-bulk/")) return false;
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    const token = request.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
    if (request.method !== "GET" || request.headers.origin !== undefined || !token) {
      response.writeHead(token ? 403 : 401).end();
      return true;
    }
    try {
      const url = new URL(request.url, "http://localhost");
      const match = url.pathname.match(/^\/ws-bulk\/([A-Za-z0-9_-]{1,200})$/);
      const rawOffset = url.searchParams.get("offset");
      const rawSpan = url.searchParams.get("span");
      if (
        !match ||
        !/^(0|[1-9][0-9]{0,15})$/.test(rawOffset ?? "") ||
        (rawSpan !== null && !/^[1-9][0-9]{0,7}$/.test(rawSpan)) ||
        [...url.searchParams.keys()].some((key) => key !== "offset" && key !== "span") ||
        url.searchParams.getAll("offset").length !== 1 ||
        url.searchParams.getAll("span").length > 1
      ) {
        response.writeHead(400).end();
        return true;
      }
      const proof = await options.proof?.(request, token);
      if (proof && !proof.ok) {
        response.writeHead(401, DEVICE_PROOF_REFUSAL_HEADERS).end();
        return true;
      }
      const principal = await options.authenticate(token);
      if (!principal) {
        response.writeHead(401).end();
        return true;
      }
      const packed = { gzip: false };
      const compress = async (chunk: Buffer) => {
        const smaller = await gzipAsync(chunk, { level: 3 });
        packed.gzip = smaller.length < chunk.length;
        return packed.gzip ? smaller : chunk;
      };
      await options.transfers.writeAuthorizedChunk(
        principal,
        match[1],
        Number(rawOffset),
        async () => (await options.authenticate(token)) === principal,
        (chunk) =>
          new Promise<void>((resolve, reject) => {
            const done = (error?: Error) => {
              response.off("close", closed);
              response.off("error", failed);
              if (error) reject(error);
              else resolve();
            };
            const closed = () => done();
            const failed = (error: Error) => done(error);
            response.once("close", closed);
            response.once("error", failed);
            try {
              response
                .writeHead(200, {
                  "Content-Type": "application/octet-stream",
                  "Content-Length": chunk.length,
                  ...(packed.gzip ? { "Content-Encoding": "gzip" } : {}),
                })
                .end(chunk, () => done());
            } catch (error) {
              done(error instanceof Error ? error : new Error("Transfer write failed."));
            }
          }),
        true,
        rawSpan === null ? undefined : Number(rawSpan),
        acceptsGzip(request.headers["accept-encoding"]) ? compress : undefined,
      );
    } catch (error) {
      if (!response.destroyed) {
        if (response.headersSent) response.destroy();
        else response.writeHead(error instanceof HostBulkError ? error.status : 503).end();
      }
    }
    return true;
  };
}
