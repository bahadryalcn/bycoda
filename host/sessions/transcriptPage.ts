import type { HostSession } from "../../src/features/connections/model/protocol";
import type { SessionSync } from "../../src/features/connections/model/protocol";
import type { Block, ConversationRewindEntry } from "../../src/features/sessions/model/session";
import { snapshotWeight } from "../../src/features/connections/model/snapshotWeight";
import { blockDigest, conversationHead } from "../../src/features/sync/model/conversationDigest";
export const TRANSCRIPT_BLOCK_PREVIEW_BYTES = 64 * 1024;
/** Worst-case JSON bytes added when `stampRemoteContent` attaches `remoteContent` with a SHA-256 digest. */
const MAX_REMOTE_CONTENT_BYTES = Buffer.byteLength(
  `,"remoteContent":{"revision":${Number.MAX_SAFE_INTEGER},"bytes":${Number.MAX_SAFE_INTEGER},"digest":"${"0".repeat(64)}"}`,
);
const AUTHOR_IDENTITY_KEYS = new Set([
  "kind",
  "id",
  "name",
  "title",
  "reason",
  "runId",
  "threadId",
  "supervisionId",
  "jobId",
  "operationId",
  "activityId",
  "blockId",
  "address",
]);
/** Safety cap for non-tool blocks; message text is sent whole up to this wire JSON size. */
export const TRANSCRIPT_BLOCK_MAX_BYTES = 1024 * 1024;
export const REWIND_ARCHIVE_PREVIEW_BYTES = 128 * 1024;

function isToolPayloadBlock(block: Block): boolean {
  return block.role === "tool" || block.role === "approval" || !!block.tool || !!block.agentRun;
}

function truncateJsonString(value: string, maxBytes: number): string {
  // JSON cannot use fewer bytes than UTF-16 code units. Avoid serializing an
  // already oversized source; every search candidate stays within the budget.
  if (value.length <= maxBytes && Buffer.byteLength(JSON.stringify(value)) <= maxBytes)
    return value;
  let lo = 0,
    hi = Math.min(value.length, Math.max(0, maxBytes - 5)); // Quotes plus UTF-8 ellipsis.
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    // oxlint-disable-next-line bycoda/grapheme-safe-truncate -- a byte-budget probe only; the returned prefix drops a trailing high surrogate below.
    const candidate = value.slice(0, mid) + "…";
    if (Buffer.byteLength(JSON.stringify(candidate)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  let prefix = value.slice(0, lo);
  if (
    prefix.charCodeAt(prefix.length - 1) >= 0xd800 &&
    prefix.charCodeAt(prefix.length - 1) <= 0xdbff
  )
    prefix = prefix.slice(0, -1);
  return prefix + "…";
}

/** Keeps a transcript block's shape while bounding large tool payloads and
 * pathological blocks. Chat message text arrives whole up to the 1 MiB safety
 * cap; attachment and generated-image transport bytes are omitted without
 * marking the block (desktop reads them lazily via `attachments.read`). With
 * `digests`, a marked block carries the digest of the full block it was made
 * from, so the receiver can compare it without the full content. */
export function previewBlock(block: Block, revision: number, digests = false): Block {
  let cached = previewCache.get(block);
  if (!cached) {
    cached = buildBlockPreview(block);
    previewCache.set(block, cached);
  }
  return stampRemoteContent(block, cached, revision, digests);
}

function stampRemoteContent(
  block: Block,
  projected: { value: Block; bytes: number; remote: boolean },
  revision: number,
  digests: boolean,
): Block {
  return projected.remote
    ? {
        ...projected.value,
        remoteContent: {
          revision,
          bytes: projected.bytes,
          ...(digests ? { digest: blockDigest(block) } : {}),
        },
      }
    : projected.value;
}

function shrinkBlock(block: Block, revision: number, digests = false): Block {
  const fullBytes = Buffer.byteLength(JSON.stringify(block));
  return stampRemoteContent(block, shrinkBlockToPreview(block, fullBytes, true), revision, digests);
}

const previewCache = new WeakMap<Block, { value: Block; bytes: number; remote: boolean }>();

function prepareTransportFields(block: Block): {
  id: Block["id"];
  role: Block["role"];
  text: Block["text"];
  author: Block["author"];
  agentText: Block["agentText"];
  turnOutcome: Block["turnOutcome"];
  turnStoppedAt: Block["turnStoppedAt"];
  attachments: Record<string, unknown>[] | undefined;
  image: Record<string, unknown> | undefined;
  rest: Record<string, unknown>;
  omitted: boolean;
} {
  const {
    id,
    role,
    text,
    author,
    agentText,
    attachments,
    image,
    turnOutcome,
    turnStoppedAt,
    remoteContent: _remoteContent,
    ...rest
  } = block;
  let omitted = Boolean(_remoteContent);
  const attachmentSlice = attachments?.slice(0, 128);
  if (attachments && attachments.length > 128) omitted = true;
  const attachmentPreview = attachmentSlice?.map(
    ({ data: _data, path: _path, previewUrl: _preview, loadPreview: _load, ...metadata }) =>
      metadata as Record<string, unknown>,
  );
  const imagePreview = image
    ? (({
        data: _data,
        previewUrl: _preview,
        loadPreview: _load,
        ...metadata
      }: Record<string, unknown>) => metadata)(image as unknown as Record<string, unknown>)
    : undefined;
  return {
    id,
    role,
    text,
    author,
    agentText,
    turnOutcome,
    turnStoppedAt,
    attachments: attachmentPreview,
    image: imagePreview,
    rest,
    omitted,
  };
}

function scrubWireValue(value: unknown, depth: number, markOmitted: () => void): unknown {
  if (typeof value === "undefined" || typeof value === "function") {
    markOmitted();
    return undefined;
  }
  if (value === null || typeof value !== "object") return value;
  if (depth >= 16) {
    markOmitted();
    return undefined;
  }
  if (Array.isArray(value)) {
    const result: unknown[] = [];
    for (const item of value) {
      const next = scrubWireValue(item, depth + 1, markOmitted);
      if (next !== undefined) result.push(next);
    }
    return result;
  }
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    // JSON has no such field, so leaving it out loses nothing.
    if (item === undefined) continue;
    if (["data", "previewUrl", "loadPreview"].includes(key)) {
      markOmitted();
      continue;
    }
    const next = scrubWireValue(item, depth + 1, markOmitted);
    if (next !== undefined) result[key] = next;
  }
  return result;
}

function boundPreviewAuthor(
  author: NonNullable<Block["author"]>,
  fullBudget: number,
  identityBudget: number,
): { value: NonNullable<Block["author"]>; omitted: boolean } {
  let omitted = false;
  const scrubbed = scrubWireValue(author, 0, () => {
    omitted = true;
  }) as Record<string, unknown>;
  if (Buffer.byteLength(JSON.stringify(scrubbed)) <= fullBudget)
    return { value: scrubbed as NonNullable<Block["author"]>, omitted };
  omitted = true;
  // Drop bulky structured details (such as PR watch notification payloads) as a unit so
  // the sender's identity remains valid and intact.
  const identifying: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(scrubbed)) {
    if (AUTHOR_IDENTITY_KEYS.has(key)) identifying[key] = value;
  }
  if (Buffer.byteLength(JSON.stringify(identifying)) <= identityBudget)
    return { value: identifying as NonNullable<Block["author"]>, omitted: true };
  // Even identifying free-text fields exceeded the budget: keep `kind` and bound string fields.
  const bounded: Record<string, unknown> = { kind: scrubbed.kind };
  const entries = Object.entries(identifying).filter(([key]) => key !== "kind");
  const baseBytes = Buffer.byteLength(JSON.stringify(bounded));
  const perField = Math.max(
    16,
    Math.floor((identityBudget - baseBytes) / Math.max(1, entries.length)),
  );
  for (const [key, value] of entries) {
    const remaining = identityBudget - Buffer.byteLength(JSON.stringify(bounded));
    const keyOverhead = Buffer.byteLength(JSON.stringify(key)) + 3;
    if (remaining <= keyOverhead + 4) break;
    const fieldBudget = Math.min(perField, remaining - keyOverhead);
    if (typeof value === "string") {
      const next = truncateJsonString(value, fieldBudget);
      if (Buffer.byteLength(JSON.stringify(next)) <= remaining - keyOverhead) bounded[key] = next;
    } else if (value && typeof value === "object" && !Array.isArray(value)) {
      const nested: Record<string, unknown> = {};
      for (const [subKey, subVal] of Object.entries(value as Record<string, unknown>)) {
        if (typeof subVal === "string") nested[subKey] = truncateJsonString(subVal, 128);
      }
      if (Buffer.byteLength(JSON.stringify(nested)) <= remaining - keyOverhead)
        bounded[key] = nested;
    }
  }
  return { value: bounded as NonNullable<Block["author"]>, omitted: true };
}

function shrinkBlockToPreview(
  block: Block,
  fullBytes: number,
  forceMarker: boolean,
): {
  value: Block;
  bytes: number;
  remote: boolean;
} {
  const fields = prepareTransportFields(block);
  let omitted = fields.omitted;
  // Always reserve room for `stampRemoteContent` (including optional SHA-256 digest).
  const maxPayloadBytes = TRANSCRIPT_BLOCK_PREVIEW_BYTES - MAX_REMOTE_CONTENT_BYTES;
  const shell: Record<string, unknown> = {
    id: fields.id,
    role: fields.role,
    ...(fields.agentText ? { agentText: fields.agentText } : {}),
  };
  const preparedText = truncateJsonString(fields.text, 32 * 1024);
  if (preparedText.length < block.text.length) omitted = true;
  const preparedTextBytes = Buffer.byteLength(JSON.stringify(preparedText));
  const shellTextBytes = Buffer.byteLength(JSON.stringify({ ...shell, text: "" }));
  const available = Math.max(0, maxPayloadBytes - shellTextBytes);
  let boundedAuthor: Block["author"] | undefined;
  if (fields.author) {
    const reservedForFullAuthor = Math.min(preparedTextBytes, 16 * 1024);
    const reservedForIdentity = Math.min(preparedTextBytes, 4 * 1024);
    const authorResult = boundPreviewAuthor(
      fields.author,
      Math.max(256, available - reservedForFullAuthor),
      Math.max(256, available - reservedForIdentity),
    );
    boundedAuthor = authorResult.value;
    if (authorResult.omitted) omitted = true;
  }
  const coreWithoutText: Record<string, unknown> = {
    id: fields.id,
    role: fields.role,
    ...(boundedAuthor ? { author: boundedAuthor } : {}),
    ...(fields.agentText ? { agentText: fields.agentText } : {}),
  };
  const coreWithoutTextBytes =
    Buffer.byteLength(JSON.stringify({ ...coreWithoutText, text: "" })) - 2;
  const textBudget = Math.max(2, Math.min(32 * 1024, maxPayloadBytes - coreWithoutTextBytes));
  const boundedText =
    preparedTextBytes <= textBudget ? preparedText : truncateJsonString(fields.text, textBudget);
  if (boundedText.length < block.text.length) omitted = true;
  const core: Record<string, unknown> = {
    ...coreWithoutText,
    text: boundedText,
  };
  if (fields.turnOutcome) {
    const withOutcome = { ...core, turnOutcome: fields.turnOutcome };
    if (Buffer.byteLength(JSON.stringify(withOutcome)) <= maxPayloadBytes)
      core.turnOutcome = fields.turnOutcome;
    else omitted = true;
  }
  if (fields.turnStoppedAt !== undefined) {
    const withStoppedAt = { ...core, turnStoppedAt: fields.turnStoppedAt };
    if (Buffer.byteLength(JSON.stringify(withStoppedAt)) <= maxPayloadBytes)
      core.turnStoppedAt = fields.turnStoppedAt;
    else omitted = true;
  }
  // Reserve 32 bytes for comma/outputTruncated overhead when merging optional fields.
  let remaining = Math.max(0, maxPayloadBytes - Buffer.byteLength(JSON.stringify(core)) - 32);
  const clip = (value: unknown, depth: number): unknown => {
    if (typeof value === "string") {
      const result = truncateJsonString(value, remaining);
      let size = Buffer.byteLength(JSON.stringify(result));
      if (size > remaining) {
        size = 0;
        omitted = true;
        return undefined;
      }
      if (result.length < value.length) omitted = true;
      remaining -= size;
      return result;
    }
    if (typeof value === "undefined" || typeof value === "function") {
      omitted = true;
      return undefined;
    }
    if (value === null || typeof value !== "object") {
      const size = Buffer.byteLength(JSON.stringify(value) ?? "null");
      if (size > remaining) {
        omitted = true;
        return undefined;
      }
      remaining -= size;
      return value;
    }
    if (depth >= 16) {
      omitted = true;
      return undefined;
    }
    if (Array.isArray(value)) {
      remaining -= 2;
      const result: unknown[] = [];
      for (const item of value) {
        if (remaining < 32) {
          omitted = true;
          break;
        }
        const next = clip(item, depth + 1);
        if (next !== undefined) result.push(next);
        remaining -= 2;
      }
      return result;
    }
    remaining -= 2;
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      // JSON has no such field, so leaving it out loses nothing.
      if (item === undefined) continue;
      if (["data", "previewUrl", "loadPreview"].includes(key)) {
        omitted = true;
        continue;
      }
      if (remaining < 64) {
        omitted = true;
        break;
      }
      const keyBytes = Buffer.byteLength(JSON.stringify(key)) + 2;
      remaining -= keyBytes;
      const next = clip(item, depth + 1);
      if (next !== undefined) result[key] = next;
      else omitted = true;
    }
    return result;
  };
  const optional: Record<string, unknown> = {
    ...(fields.attachments ? { attachments: fields.attachments } : {}),
    ...(fields.image ? { image: fields.image } : {}),
    ...fields.rest,
  };
  const preview =
    Object.keys(optional).length > 0 ? (clip(optional, 0) as Partial<Block> | undefined) : {};
  let marker = forceMarker || omitted;
  const toolShortened =
    (!!block.tool?.output && (preview?.tool?.output?.length ?? 0) < block.tool.output.length) ||
    (!!block.tool?.detail && (preview?.tool?.detail?.length ?? 0) < block.tool.detail.length) ||
    (!!block.tool?.preview?.output &&
      (preview?.tool?.preview?.output?.length ?? 0) < block.tool.preview.output.length);
  if (toolShortened && preview?.tool) preview.tool.outputTruncated = true;
  let result = {
    ...core,
    ...(preview ?? {}),
    id: block.id,
    role: block.role,
    text: boundedText,
  } as Block;
  if (Buffer.byteLength(JSON.stringify(result)) > maxPayloadBytes) {
    marker = true;
    result = core as Block;
    if (Buffer.byteLength(JSON.stringify(result)) > maxPayloadBytes) {
      result = {
        ...coreWithoutText,
        text: truncateJsonString(fields.text, textBudget),
      } as Block;
    }
  }
  return { value: result, bytes: fullBytes, remote: marker };
}

/**
 * Fast conservative check for tool blocks that `shrinkBlockToPreview` would keep verbatim with no
 * omitted fields, avoiding per-field `JSON.stringify` probes and a second whole-block stringify.
 */
function isCleanSmallToolBlock(block: Block, fullBytes: number): boolean {
  if (fullBytes + 256 > TRANSCRIPT_BLOCK_PREVIEW_BYTES) return false;
  if (block.remoteContent || block.attachments || block.image) return false;
  if (typeof block.text !== "string" || block.text.length > 32 * 1024) return false;
  if (("author" in block && !block.author) || ("agentText" in block && !block.agentText))
    return false;
  if (block.text.length > 8 * 1024 && Buffer.byteLength(JSON.stringify(block.text)) > 32 * 1024)
    return false;
  let nodes = 0;
  const walk = (value: unknown, depth: number): boolean => {
    if (typeof value === "undefined" || typeof value === "function") return false;
    if (value === null || typeof value !== "object") return true;
    if (depth >= 16) return false;
    nodes++;
    if (nodes > 2048) return false;
    if (Array.isArray(value)) {
      nodes += value.length;
      if (nodes > 2048) return false;
      for (let i = 0; i < value.length; i++) {
        if (!walk(value[i], depth + 1)) return false;
      }
      return true;
    }
    for (const [key, item] of Object.entries(value)) {
      if (item === undefined) return false;
      if (key === "data" || key === "previewUrl" || key === "loadPreview") return false;
      nodes++;
      if (nodes > 2048) return false;
      if (!walk(item, depth + 1)) return false;
    }
    return true;
  };
  if (!walk(block, 0)) return false;
  return fullBytes + nodes * 4 + 256 <= TRANSCRIPT_BLOCK_PREVIEW_BYTES;
}

function buildBlockPreview(block: Block): {
  value: Block;
  bytes: number;
  remote: boolean;
} {
  const fullBytes = Buffer.byteLength(JSON.stringify(block));
  if (isToolPayloadBlock(block)) {
    if (isCleanSmallToolBlock(block, fullBytes)) {
      return { value: block, bytes: fullBytes, remote: false };
    }
    return shrinkBlockToPreview(block, fullBytes, false);
  }
  const fields = prepareTransportFields(block);
  let omitted = fields.omitted;
  const scrubbedRest =
    Object.keys(fields.rest).length === 0
      ? {}
      : (scrubWireValue(fields.rest, 0, () => {
          omitted = true;
        }) as Record<string, unknown>);
  const candidate = {
    id: fields.id,
    role: fields.role,
    ...(fields.author ? { author: fields.author } : {}),
    ...(fields.agentText ? { agentText: fields.agentText } : {}),
    text: fields.text,
    ...(fields.turnOutcome ? { turnOutcome: fields.turnOutcome } : {}),
    ...(fields.turnStoppedAt !== undefined ? { turnStoppedAt: fields.turnStoppedAt } : {}),
    ...(fields.attachments ? { attachments: fields.attachments } : {}),
    ...(fields.image ? { image: fields.image } : {}),
    ...scrubbedRest,
  } as Block;
  // Stripping transport fields only removes bytes, so `candidateBytes <= fullBytes` always holds.
  if (!omitted && fullBytes <= TRANSCRIPT_BLOCK_MAX_BYTES) {
    return { value: candidate, bytes: fullBytes, remote: false };
  }
  if (omitted && fullBytes + 128 <= TRANSCRIPT_BLOCK_MAX_BYTES) {
    return {
      value: { ...candidate, remoteContent: { revision: 0, bytes: fullBytes } } as Block,
      bytes: fullBytes,
      remote: true,
    };
  }
  const candidateBytes = Buffer.byteLength(JSON.stringify(candidate));
  if (candidateBytes <= TRANSCRIPT_BLOCK_MAX_BYTES) {
    if (!omitted) return { value: candidate, bytes: fullBytes, remote: false };
    if (candidateBytes + 128 <= TRANSCRIPT_BLOCK_MAX_BYTES) {
      return {
        value: { ...candidate, remoteContent: { revision: 0, bytes: fullBytes } } as Block,
        bytes: fullBytes,
        remote: true,
      };
    }
  }
  return shrinkBlockToPreview(block, fullBytes, true);
}

export function previewSession(value: HostSession, digests = false): HostSession {
  return {
    ...value,
    // A page already carries the head of the whole transcript it was cut from.
    ...(digests && !value.head ? withHead(value) : {}),
    session: {
      ...value.session,
      blocks: value.session.blocks.map((block) => previewBlock(block, value.revision, digests)),
      ...previewRewindHistory(value.session),
    },
  };
}

/** The head of the whole transcript. Always from the full blocks: a client holding
 * only part of it, or only shrunk blocks, still learns where the conversation is. */
export function withHead(value: HostSession): Pick<HostSession, "head"> {
  const head = conversationHead(value.session.blocks);
  return head ? { head } : {};
}

type RewindPreview = Pick<HostSession["session"], "rewindHistory" | "rewindHistoryTruncated">;
/**
 * Projections by archive, and each projection by itself. A save keeps an unchanged archive's
 * array, so every streamed delta reuses one projection, and a stream can tell by identity
 * that the archive it sent last is unchanged.
 */
const rewindPreviews = new WeakMap<ConversationRewindEntry[], RewindPreview>();

/** Projects the archive for transport only; the stored host transcript is unchanged. */
export function previewRewindHistory(session: RewindPreview): RewindPreview {
  const history = session.rewindHistory;
  if (!history?.length) return { rewindHistory: history, rewindHistoryTruncated: undefined };
  const known = rewindPreviews.get(history);
  if (known) return known;
  const preview = projectRewindHistory(history);
  rewindPreviews.set(history, preview);
  if (preview.rewindHistory) rewindPreviews.set(preview.rewindHistory, preview);
  return preview;
}

function projectRewindHistory(history: ConversationRewindEntry[]): RewindPreview {
  let truncated = false;
  const projected: ConversationRewindEntry[] = [];
  const projectBlock = (block: Block): Block => {
    const text = truncateJsonString(block.text, 8 * 1024);
    const attachments = block.attachments?.slice(0, 12).map(({ name }) => {
      const previewName = truncateJsonString(name, 512);
      if (previewName.length < name.length) truncated = true;
      return { name: previewName };
    });
    if (
      text.length < block.text.length ||
      (block.attachments?.length ?? 0) > 12 ||
      block.attachments?.some((attachment) =>
        Object.keys(attachment).some((key) => key !== "name"),
      ) ||
      Object.keys(block).some(
        (key) => !["id", "role", "text", "attachments", "internal", "draft"].includes(key),
      )
    )
      truncated = true;
    return {
      id: truncateJsonString(block.id, 256),
      role: block.role,
      text,
      ...(block.internal ? { internal: true } : {}),
      ...(block.draft ? { draft: true } : {}),
      ...(attachments?.length ? { attachments } : {}),
    } as Block;
  };

  // Preserve chronology in the wire shape; RewoundHistoryDisclosure presents
  // entries newest-first. Select newest entries/blocks first under the budget.
  // JSON of an array is its elements plus separators, so the byte total is kept
  // as a running sum: each element is serialized once, never the whole archive.
  let projectedBytes = 2; // JSON bytes of `projected`, brackets included.
  const bytesWithEntry = (entryBytes: number) =>
    projectedBytes + (projected.length ? 1 : 0) + entryBytes;
  for (let entryIndex = history.length - 1; entryIndex >= 0; entryIndex--) {
    const entry = history[entryIndex]!;
    if (entry.id.length > 256 || entry.fromBlockId.length > 256) truncated = true;
    const boundedEntry: ConversationRewindEntry = {
      id: truncateJsonString(entry.id, 256),
      createdAt: entry.createdAt,
      fromBlockId: truncateJsonString(entry.fromBlockId, 256),
      blocks: [],
    };
    // Entry JSON without its blocks array, i.e. everything except the `[]` (2 bytes).
    const entryWrapBytes = Buffer.byteLength(JSON.stringify({ ...boundedEntry, blocks: [] })) - 2;
    if (entry.blocks.length > 100) truncated = true;
    let blockBytes = 0; // Sum of accepted block JSON bytes.
    for (const block of entry.blocks.slice(-100).reverse()) {
      const projectedBlock = projectBlock(block);
      const candidateBytes = Buffer.byteLength(JSON.stringify(projectedBlock));
      const commas = boundedEntry.blocks.length; // Separators once the candidate joins.
      const trialBytes = bytesWithEntry(entryWrapBytes + 2 + blockBytes + candidateBytes + commas);
      if (trialBytes > REWIND_ARCHIVE_PREVIEW_BYTES) {
        truncated = true;
        break;
      }
      blockBytes += candidateBytes;
      boundedEntry.blocks.unshift(projectedBlock);
    }
    const entryBytes =
      entryWrapBytes + 2 + blockBytes + Math.max(0, boundedEntry.blocks.length - 1);
    const totalBytes = bytesWithEntry(entryBytes);
    if (totalBytes > REWIND_ARCHIVE_PREVIEW_BYTES) {
      truncated = true;
      break;
    }
    projected.unshift(boundedEntry);
    projectedBytes = totalBytes;
    if (entryIndex > 0 && projected.length >= 100) {
      truncated = true;
      break;
    }
  }
  if (projected.length < history.length) truncated = true;
  return {
    rewindHistory: projected,
    ...(truncated ? { rewindHistoryTruncated: true } : {}),
  };
}

/** Returns a partial delta for the contiguous window starting at its earliest
 * surviving loaded block, or undefined when the caller must send a tail page. */
export function partialSessionSync(
  sync: SessionSync,
  current: HostSession,
  loadedBlockIds: string[],
  digests = false,
): SessionSync | undefined {
  if (sync.kind === "unchanged") return sync;
  if (sync.kind !== "delta") return undefined;
  const loaded = new Set(loadedBlockIds);
  const first = current.session.blocks.findIndex((block) => loaded.has(block.id));
  if (first < 0) return undefined;
  const blocks = current.session.blocks.slice(first);
  const ids = new Set(blocks.map((block) => block.id));
  const { session, ...metadata } = sync.value;
  return {
    ...sync,
    partial: true,
    value: {
      ...metadata,
      ...(digests ? withHead(current) : {}),
      history: {
        before: first > 0 ? first : undefined,
        revision: current.revision,
        totalBlocks: current.session.blocks.length,
      },
      session: { ...session, ...previewRewindHistory(session) },
    },
    blockIds: blocks.map((block) => block.id),
    blocks: sync.blocks
      .filter((block) => ids.has(block.id))
      .map((block) => previewBlock(block, current.revision, digests)),
  };
}
const PAGE_BLOCK_LIMIT = 100;
export class TranscriptPages {
  private snapshots = new Map<string, { value: HostSession; expires: number; bytes: number }>();
  async page(
    read: () => HostSession | Promise<HostSession>,
    id: string,
    before?: number,
    revision?: number,
    preview = true,
    digests = false,
    prepareAttachments?: (blocks: Block[], start: number, end: number) => Promise<Block[]>,
  ) {
    const key = `${id}:${revision}`;
    const captured = revision === undefined ? undefined : this.snapshots.get(key);
    const value = captured && captured.expires > Date.now() ? captured.value : await read();
    const blocks = value.session.blocks;
    const end = before ?? blocks.length;
    const prepared =
      preview && prepareAttachments && Number.isSafeInteger(end) && end > 0 && end <= blocks.length
        ? await prepareAttachments(blocks, Math.max(0, end - PAGE_BLOCK_LIMIT), end)
        : blocks;
    const page = transcriptPage(
      prepared === blocks ? value : { ...value, session: { ...value.session, blocks: prepared } },
      before,
      revision,
      preview,
      digests,
    );
    const captureKey = `${id}:${value.revision}`;
    this.snapshots.delete(captureKey);
    this.snapshots.set(captureKey, {
      value,
      expires: Date.now() + 120_000,
      bytes: snapshotWeight(value),
    });
    let bytes = [...this.snapshots.values()].reduce((sum, entry) => sum + entry.bytes, 0);
    for (const [entryKey, entry] of this.snapshots) {
      if (entry.expires < Date.now() || this.snapshots.size > 8 || bytes > 128 * 1024 * 1024) {
        this.snapshots.delete(entryKey);
        bytes -= entry.bytes;
      }
    }
    return page;
  }
}
export function transcriptPage(
  value: HostSession,
  before?: number,
  revision?: number,
  preview = true,
  digests = false,
) {
  if (revision !== undefined && revision !== value.revision)
    throw new Error("Transcript changed; reload history");
  const end = before ?? value.session.blocks.length;
  if (!Number.isSafeInteger(end) || end < 0 || end > value.session.blocks.length)
    throw new Error("Invalid transcript cursor");
  let start = end;
  let bytes = 0;
  const { blockRevisions: _revisions, ...metadata } = value;
  const boundedSession = preview
    ? { ...value.session, ...previewRewindHistory(value.session) }
    : value.session;
  const head = digests ? withHead(value) : {};
  const emptyPage = {
    ...metadata,
    ...head,
    session: { ...boundedSession, blocks: [] },
    history: {
      before: 0,
      revision: value.revision,
      totalBlocks: value.session.blocks.length,
    },
  };
  const pageOverhead = preview ? Buffer.byteLength(JSON.stringify(emptyPage)) + 128 : 0;
  if (preview && pageOverhead >= 1024 * 1024)
    throw new Error("Transcript metadata exceeds the page transfer budget");
  const blockBudget = preview ? 1024 * 1024 - pageOverhead : 1024 * 1024;
  const pageBlocks: Block[] = [];
  while (start > 0 && end - start < PAGE_BLOCK_LIMIT) {
    const block = value.session.blocks[start - 1]!;
    let bounded = preview ? previewBlock(block, value.revision, digests) : block;
    let size = Buffer.byteLength(JSON.stringify(bounded));
    const separator = pageBlocks.length ? 1 : 0;
    if (preview && start === end && size > blockBudget) {
      bounded = shrinkBlock(block, value.revision, digests);
      size = Buffer.byteLength(JSON.stringify(bounded));
      if (size > blockBudget)
        throw new Error("Transcript metadata leaves no room for a bounded page");
    }
    if (bytes + separator + size > blockBudget && start < end) break;
    bytes += separator + size;
    pageBlocks.unshift(bounded);
    start--;
  }
  const beforeCursor = start > 0 ? start : undefined;
  return {
    value: {
      ...metadata,
      ...head,
      session: {
        ...boundedSession,
        blocks: pageBlocks,
      },
      history: {
        before: beforeCursor,
        revision: value.revision,
        totalBlocks: value.session.blocks.length,
      },
    },
    before: beforeCursor,
    totalBlocks: value.session.blocks.length,
    revision: value.revision,
  };
}
