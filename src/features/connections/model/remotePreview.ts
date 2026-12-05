import type { Block } from "../../sessions";
import { bytesToBase64 } from "../../../shared/lib/base64";
import { isRemoteProjectPath } from "../../../shared/lib/paths";

/**
 * The wire form of a transcript block (`host/sessions/transcriptPage.ts previewBlock`).
 * Another computer, or this desktop reading its own host, receives chat message
 * text whole up to the 1 MiB safety cap and receives attachment/image metadata
 * without local-only fields (`path`/`data`/`previewUrl`/`loadPreview`). Large
 * tool payloads (> 64 KiB) and pathological oversized blocks (> 1 MiB, or a
 * single block exceeding the page budget) arrive shrunk with strings clipped
 * with a trailing "…", entries that do not fit omitted, `tool.outputTruncated`
 * added, and `remoteContent` stamped.
 *
 * None of that is an edit. A projected or shrunk block is the same message as
 * its full version, and the full version must never be replaced by the shrunk one.
 */

const ELLIPSIS = "…";
/** Keys the projection adds rather than removes. */
const ADDED_BY_PREVIEW = new Set(["outputTruncated"]);
/** Non-attachment preview/binary fields the projection drops (`image` without marking,
 * elsewhere with `remoteContent`). */
const DROPPED_BY_PREVIEW = new Set(["data", "previewUrl", "loadPreview"]);
/** Attachment fields the projection drops without marking and a desktop can restore locally. */
const LOCAL_ONLY_ATTACHMENT_KEYS = ["path", "data", "previewUrl", "loadPreview", "copyFromPath"];
const LOCAL_ONLY_ATTACHMENT_SET = new Set<string>(LOCAL_ONLY_ATTACHMENT_KEYS);
/** Tool payload budget (`host/sessions/transcriptPage.ts`: 64 KiB, with a margin). */
const TOOL_BUDGET_BYTES = 60 * 1024;
/** Non-tool block budget (1 MiB safety cap / page budget minus rewind-archive and metadata overhead). */
const MESSAGE_BUDGET_BYTES = 800 * 1024;
/** Attachments past this count are cut off the end (and mark the block). */
const ATTACHMENT_LIMIT = 128;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const isToolPayloadBlock = (block: Block): boolean =>
  block.role === "tool" || block.role === "approval" || !!block.tool || !!block.agentRun;

const budgetBytesFor = (block: Block): number =>
  isToolPayloadBlock(block) ? TOOL_BUDGET_BYTES : MESSAGE_BUDGET_BYTES;

type Shrink = {
  /** The wire block carries `remoteContent` (Host clipped or omitted content). */
  marked: boolean;
  /** The wire block exceeded its byte budget: arbitrary entries may be omitted. */
  oversize: boolean;
  top: boolean;
  /** Inside `block.attachments` (the array or an element record). */
  attachment: boolean;
  /** Inside `block.image`. */
  image: boolean;
};

function childContext(ctx: Shrink, key: string): Shrink {
  if (ctx.top && key === "attachments") {
    return { ...ctx, top: false, attachment: true, image: false };
  }
  if (ctx.top && key === "image") {
    return { ...ctx, top: false, attachment: false, image: true };
  }
  return { ...ctx, top: false, attachment: false, image: false };
}

/** Whether `full` holds local-only attachment/image fields that `wire` dropped without marking. */
function hasDroppedTransportFields(full: Block, wire: Block): boolean {
  if (full.attachments?.length && wire.attachments?.length) {
    for (let i = 0; i < Math.min(full.attachments.length, wire.attachments.length); i++) {
      const fullFile = full.attachments[i] as Record<string, unknown>;
      const wireFile = wire.attachments[i] as Record<string, unknown>;
      for (const key of LOCAL_ONLY_ATTACHMENT_KEYS) {
        if (fullFile[key] !== undefined && wireFile[key] === undefined) return true;
      }
    }
  }
  if (full.image && wire.image) {
    const fullImage = full.image as Record<string, unknown>;
    const wireImage = wire.image as Record<string, unknown>;
    for (const key of DROPPED_BY_PREVIEW) {
      if (fullImage[key] !== undefined && wireImage[key] === undefined) return true;
    }
  }
  return false;
}

/** Whether `wire` is `full`, or the projected/shrunk form the Host makes of it. It
 * is strict about what is missing: a key the wire block lacks must be one the
 * projection drops at that location (or the block was marked and exceeded its
 * budget), so a block that really lost a flag (a delivered draft) is a different block. */
function shrunkFrom(full: unknown, wire: unknown, ctx: Shrink): boolean {
  if (Object.is(full, wire)) return true;
  if (wire === undefined) return ctx.marked && ctx.oversize;
  if (typeof wire === "string") {
    if (!ctx.marked || typeof full !== "string" || !wire.endsWith(ELLIPSIS)) return false;
    const prefix = wire.slice(0, -ELLIPSIS.length);
    // A clipped string is cut from a longer one; the same length is an edit.
    return full.length > prefix.length && full.startsWith(prefix);
  }
  if (Array.isArray(wire)) {
    if (!Array.isArray(full)) return false;
    // Items that did not fit the budget (or attachments past ATTACHMENT_LIMIT) are cut off the end.
    if (
      wire.length < full.length &&
      (!ctx.marked || (!ctx.oversize && !(ctx.attachment && full.length > ATTACHMENT_LIMIT)))
    )
      return false;
    const itemCtx: Shrink = { ...ctx, top: false, image: false };
    return (
      wire.length <= full.length && wire.every((item, i) => shrunkFrom(full[i], item, itemCtx))
    );
  }
  if (isRecord(wire)) {
    if (!isRecord(full)) return false;
    for (const [key, value] of Object.entries(wire)) {
      if (value === undefined) continue;
      if (ctx.top && key === "remoteContent") continue;
      if (ctx.marked && ADDED_BY_PREVIEW.has(key) && !(key in full)) continue;
      if (!(key in full) || !shrunkFrom(full[key], value, childContext(ctx, key))) return false;
    }
    for (const key of Object.keys(full)) {
      if ((key in wire && wire[key] !== undefined) || full[key] === undefined) continue;
      if (ctx.top && key === "remoteContent") continue;
      if (ctx.attachment && LOCAL_ONLY_ATTACHMENT_SET.has(key)) continue;
      if ((ctx.image || ctx.marked) && DROPPED_BY_PREVIEW.has(key)) continue;
      if (ctx.marked && ctx.oversize) continue;
      return false;
    }
    return true;
  }
  return false;
}

/** `full` is the block `wire` was projected from, or looks like it. */
const projectedFrom = (full: Block, wire: Block): boolean => {
  const marked = !!wire.remoteContent;
  if (!marked && !hasDroppedTransportFields(full, wire)) return false;
  return shrunkFrom(full, wire, {
    marked,
    oversize: marked && wire.remoteContent!.bytes > budgetBytesFor(wire),
    top: true,
    attachment: false,
    image: false,
  });
};

/** Either block is the projection's shrunk/transport form of the other (same id and role). */
export function sameRemoteBlock(a: Block, b: Block): boolean {
  if (a.id !== b.id || a.role !== b.role) return false;
  return projectedFrom(a, b) || projectedFrom(b, a);
}

/** `after` still shows the content `before` did. A preview keeps its revision until its block
 * changes, so the session may have moved on in between. */
export function samePreviewContent(before: Block | undefined, after: Block | undefined): boolean {
  if (!before || !after || before.id !== after.id) return false;
  return (
    before === after ||
    (!!before.remoteContent && before.remoteContent.revision === after.remoteContent?.revision)
  );
}

/** The host's block with the files this desktop already holds for the same
 * attachments: the host never sends a path, a preview or the file's bytes. */
export function restoreLocalFiles(local: Block, host: Block): Block {
  if (!local.attachments?.length || !host.attachments?.length) return host;
  const files = local.attachments;
  let restored = false;
  const attachments = host.attachments.map((file) => {
    const mine = files.find((candidate) => candidate.id === file.id);
    if (!mine || mine.hostEnvironmentId !== file.hostEnvironmentId) return file;
    const missing = LOCAL_ONLY_ATTACHMENT_KEYS.filter(
      (key) => !(key in file) && key in mine,
    ) as Array<keyof typeof mine>;
    if (missing.length === 0) return file;
    restored = true;
    const merged = { ...file, ...Object.fromEntries(missing.map((key) => [key, mine[key]])) };
    const path = mine.path;
    const hostReader = file.loadPreview;
    // The local copy of this same attachment can still exist when the Host never had its bytes.
    if (
      path &&
      !file.path &&
      hostReader &&
      !mine.hostEnvironmentId &&
      !file.hostEnvironmentId &&
      !isRemoteProjectPath(path) &&
      mine.size === file.size &&
      mine.mimeType === file.mimeType
    ) {
      merged.loadPreview =
        mine.loadPreview ??
        (async () => {
          // Transcript comparison also runs on the headless Host. Only the desktop opens this reader.
          const { readBinaryFile } = await import("../../../platform/tauri/fs");
          const bytes = await readBinaryFile(path).catch(() => undefined);
          return bytes?.byteLength === file.size ? bytesToBase64(bytes) : hostReader();
        });
    }
    return merged;
  });
  return restored ? { ...host, attachments } : host;
}

/**
 * The host's block for a merged transcript, keeping this desktop's full
 * content wherever the host sent only its shrunk or transport-stripped form.
 * A host block that really changed is taken, but keeps the files the local
 * block already had.
 */
export function keepFullContent(local: Block, host: Block): Block {
  if (local.remoteContent) return host;
  if (projectedFrom(local, host)) return local;
  return restoreLocalFiles(local, host);
}

const mayDropContent = (block: Block): boolean =>
  !!block.remoteContent || !!block.attachments?.length || !!block.image;

/** `host` blocks with this desktop's full content kept; `host` itself when
 * nothing was shrunk or nothing differs. */
export function keepFullTranscript(local: readonly Block[], host: Block[]): Block[] {
  if (!host.some(mayDropContent)) return host;
  const byId = new Map(local.map((block) => [block.id, block]));
  let changed = false;
  const blocks = host.map((block) => {
    const mine = mayDropContent(block) ? byId.get(block.id) : undefined;
    const kept = mine && mine.role === block.role ? keepFullContent(mine, block) : block;
    if (kept !== block) changed = true;
    return kept;
  });
  return changed ? blocks : host;
}
