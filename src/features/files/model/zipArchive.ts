/**
 * Zero-dependency ZIP archive reader and entry replacer shared by document editors (.docx, .udf).
 * Supports STORE (0) and DEFLATE (8 via standard Web Streams DecompressionStream/CompressionStream),
 * with central-directory bounds checking to guard against zip bombs.
 */

export const MAX_ZIP_ENTRIES = 10_000;
export const MAX_ZIP_EXPANDED_BYTES = 64 * 1024 * 1024;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipArchiveErrorCode =
  | "notZip"
  | "incomplete"
  | "inconsistent"
  | "tooLarge"
  | "unsupportedMethod";

export class ZipArchiveError extends Error {
  readonly code: ZipArchiveErrorCode;
  constructor(code: ZipArchiveErrorCode, message: string) {
    super(message);
    this.name = "ZipArchiveError";
    this.code = code;
  }
}

export type ZipEntryRecord = {
  nameBytes: Uint8Array;
  name: string;
  flags: number;
  method: number;
  dosTime: number;
  dosDate: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  extra: Uint8Array;
  comment: Uint8Array;
  internalAttr: number;
  externalAttr: number;
  compressedData: Uint8Array;
};

/** Returns true if the bytes start with a ZIP local-file or empty-archive header. */
export function hasZipSignature(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

/** Parses and validates a ZIP archive's central directory and local headers. */
export function parseZipEntries(
  zipBytes: Uint8Array,
  options?: { maxEntries?: number; maxExpandedBytes?: number },
): ZipEntryRecord[] {
  const maxEntries = options?.maxEntries ?? MAX_ZIP_ENTRIES;
  const maxExpandedBytes = options?.maxExpandedBytes ?? MAX_ZIP_EXPANDED_BYTES;
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from the end.
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBytes.byteLength - 65557);
  for (let i = zipBytes.byteLength - 22; i >= minOffset; i--) {
    if (
      view.getUint32(i, true) === 0x06054b50 &&
      i + 22 + view.getUint16(i + 20, true) === zipBytes.byteLength
    ) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new ZipArchiveError("notZip", "Invalid ZIP archive (missing central directory).");
  }

  const totalEntries = view.getUint16(eocdOffset + 10, true);
  const directorySize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  const directoryEnd = cdOffset + directorySize;
  if (totalEntries > maxEntries || directoryEnd !== eocdOffset) {
    throw new ZipArchiveError("tooLarge", "ZIP archive exceeds limits or directory size mismatch.");
  }

  const decoder = new TextDecoder();
  const entries: ZipEntryRecord[] = [];
  let cursor = cdOffset;
  let expandedTotal = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > directoryEnd || view.getUint32(cursor, true) !== 0x02014b50) {
      throw new ZipArchiveError("incomplete", "Invalid ZIP archive (corrupt central directory).");
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const dosTime = view.getUint16(cursor + 12, true);
    const dosDate = view.getUint16(cursor + 14, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const internalAttr = view.getUint16(cursor + 36, true);
    const externalAttr = view.getUint32(cursor + 38, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    if (cursor + 46 + nameLen + extraLen + commentLen > directoryEnd) {
      throw new ZipArchiveError("incomplete", "ZIP entry overflows central directory.");
    }
    expandedTotal += uncompressedSize;
    if (expandedTotal > maxExpandedBytes) {
      throw new ZipArchiveError("tooLarge", "ZIP expanded size exceeds limit.");
    }

    const nameBytes = zipBytes.subarray(cursor + 46, cursor + 46 + nameLen);
    const name = decoder.decode(nameBytes);
    const extra = zipBytes.subarray(cursor + 46 + nameLen, cursor + 46 + nameLen + extraLen);
    const comment = zipBytes.subarray(
      cursor + 46 + nameLen + extraLen,
      cursor + 46 + nameLen + extraLen + commentLen,
    );
    cursor += 46 + nameLen + extraLen + commentLen;

    if (
      localHeaderOffset + 30 > zipBytes.byteLength ||
      view.getUint32(localHeaderOffset, true) !== 0x04034b50
    ) {
      throw new ZipArchiveError("incomplete", "Invalid ZIP archive (corrupt local file header).");
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    if (dataStart + compressedSize > zipBytes.byteLength) {
      throw new ZipArchiveError("incomplete", "ZIP entry data truncated.");
    }
    const compressedData = zipBytes.subarray(dataStart, dataStart + compressedSize);

    entries.push({
      nameBytes,
      name,
      // Clear data-descriptor bit (0x08) since we emit exact sizes in local headers on write.
      flags: flags & ~0x08,
      method,
      dosTime,
      dosDate,
      crc,
      compressedSize,
      uncompressedSize,
      extra,
      comment,
      internalAttr,
      externalAttr,
      compressedData,
    });
  }

  if (cursor !== directoryEnd) {
    throw new ZipArchiveError("inconsistent", "ZIP central directory length is inconsistent.");
  }
  return entries;
}

async function readStreamWithLimit(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new ZipArchiveError("tooLarge", "Decompressed ZIP entry exceeds size limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Decompresses a single parsed ZIP entry (STORE or DEFLATE). */
export async function inflateZipEntry(
  entry: ZipEntryRecord,
  maxBytes = MAX_ZIP_EXPANDED_BYTES,
): Promise<Uint8Array> {
  if (entry.method === 0) {
    if (entry.compressedData.byteLength > maxBytes) {
      throw new ZipArchiveError("tooLarge", "ZIP entry exceeds size limit.");
    }
    return entry.compressedData.slice();
  }
  if (entry.method === 8) {
    if (typeof DecompressionStream === "undefined") {
      throw new ZipArchiveError(
        "unsupportedMethod",
        "DEFLATE decompression is unavailable in this runtime.",
      );
    }
    const input = new Blob([
      entry.compressedData.buffer.slice(
        entry.compressedData.byteOffset,
        entry.compressedData.byteOffset + entry.compressedData.byteLength,
      ) as ArrayBuffer,
    ]);
    const stream = input.stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return readStreamWithLimit(stream, maxBytes);
  }
  throw new ZipArchiveError(
    "unsupportedMethod",
    `Unsupported ZIP compression method ${entry.method}.`,
  );
}

function serializeZipRecords(entries: readonly ZipEntryRecord[]): Uint8Array {
  let localSectionSize = 0;
  let centralSectionSize = 0;
  for (const entry of entries) {
    localSectionSize += 30 + entry.nameBytes.byteLength + entry.compressedData.byteLength;
    centralSectionSize +=
      46 + entry.nameBytes.byteLength + entry.extra.byteLength + entry.comment.byteLength;
  }

  const out = new Uint8Array(localSectionSize + centralSectionSize + 22);
  const outView = new DataView(out.buffer);
  const offsets: number[] = [];
  let pos = 0;

  for (const entry of entries) {
    offsets.push(pos);
    outView.setUint32(pos, 0x04034b50, true);
    outView.setUint16(pos + 4, 20, true);
    outView.setUint16(pos + 6, entry.flags, true);
    outView.setUint16(pos + 8, entry.method, true);
    outView.setUint16(pos + 10, entry.dosTime, true);
    outView.setUint16(pos + 12, entry.dosDate, true);
    outView.setUint32(pos + 14, entry.crc, true);
    outView.setUint32(pos + 18, entry.compressedSize, true);
    outView.setUint32(pos + 22, entry.uncompressedSize, true);
    outView.setUint16(pos + 26, entry.nameBytes.byteLength, true);
    outView.setUint16(pos + 28, 0, true);
    out.set(entry.nameBytes, pos + 30);
    pos += 30 + entry.nameBytes.byteLength;
    out.set(entry.compressedData, pos);
    pos += entry.compressedData.byteLength;
  }

  const newCdOffset = pos;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    outView.setUint32(pos, 0x02014b50, true);
    outView.setUint16(pos + 4, 20, true);
    outView.setUint16(pos + 6, 20, true);
    outView.setUint16(pos + 8, entry.flags, true);
    outView.setUint16(pos + 10, entry.method, true);
    outView.setUint16(pos + 12, entry.dosTime, true);
    outView.setUint16(pos + 14, entry.dosDate, true);
    outView.setUint32(pos + 16, entry.crc, true);
    outView.setUint32(pos + 20, entry.compressedSize, true);
    outView.setUint32(pos + 24, entry.uncompressedSize, true);
    outView.setUint16(pos + 28, entry.nameBytes.byteLength, true);
    outView.setUint16(pos + 30, entry.extra.byteLength, true);
    outView.setUint16(pos + 32, entry.comment.byteLength, true);
    outView.setUint16(pos + 34, 0, true);
    outView.setUint16(pos + 36, entry.internalAttr, true);
    outView.setUint32(pos + 38, entry.externalAttr, true);
    outView.setUint32(pos + 42, offsets[i], true);
    out.set(entry.nameBytes, pos + 46);
    pos += 46 + entry.nameBytes.byteLength;
    if (entry.extra.byteLength) {
      out.set(entry.extra, pos);
      pos += entry.extra.byteLength;
    }
    if (entry.comment.byteLength) {
      out.set(entry.comment, pos);
      pos += entry.comment.byteLength;
    }
  }

  outView.setUint32(pos, 0x06054b50, true);
  outView.setUint16(pos + 4, 0, true);
  outView.setUint16(pos + 6, 0, true);
  outView.setUint16(pos + 8, entries.length, true);
  outView.setUint16(pos + 10, entries.length, true);
  outView.setUint32(pos + 12, centralSectionSize, true);
  outView.setUint32(pos + 16, newCdOffset, true);
  outView.setUint16(pos + 20, 0, true);

  return out;
}

function storedRecord(
  name: string,
  data: Uint8Array,
  template?: Pick<ZipEntryRecord, "dosTime" | "dosDate" | "internalAttr" | "externalAttr">,
): ZipEntryRecord {
  const nameBytes = new TextEncoder().encode(name);
  return {
    nameBytes,
    name,
    flags: 0x0800, // UTF-8
    method: 0, // STORE
    dosTime: template?.dosTime ?? 0,
    dosDate: template?.dosDate ?? 0,
    crc: crc32(data),
    compressedSize: data.byteLength,
    uncompressedSize: data.byteLength,
    extra: new Uint8Array(0),
    comment: new Uint8Array(0),
    internalAttr: template?.internalAttr ?? 0,
    externalAttr: template?.externalAttr ?? 0,
    compressedData: data,
  };
}

/**
 * Replaces (or inserts) a single entry inside a ZIP archive (and optionally removes listed entries),
 * copying all other entries verbatim so untouched styles, relationships and assets survive.
 */
export function replaceZipEntry(
  zipBytes: Uint8Array,
  targetName: string,
  newData: Uint8Array,
  removeNames?: ReadonlySet<string>,
): Uint8Array {
  const existing = parseZipEntries(zipBytes);
  const next: ZipEntryRecord[] = [];
  let replaced = false;

  for (const entry of existing) {
    if (removeNames?.has(entry.name) && entry.name !== targetName) continue;
    if (entry.name === targetName) {
      replaced = true;
      next.push(storedRecord(targetName, newData, entry));
      continue;
    }
    next.push(entry);
  }
  if (!replaced) {
    next.push(storedRecord(targetName, newData));
  }
  return serializeZipRecords(next);
}

/** Builds a new uncompressed (STORE) ZIP archive from named file entries. */
export function createZipArchive(
  entries: readonly { name: string; data: Uint8Array }[],
): Uint8Array {
  return serializeZipRecords(entries.map((entry) => storedRecord(entry.name, entry.data)));
}
