import { open, type FileHandle } from "node:fs/promises";
import type { HarnessBinaryProvider } from "../../src/shared/model/host-contracts/harness-command";

const DOS_MAGIC = 0x5a4d; // "MZ"
const PE_SIGNATURE = 0x00004550; // "PE\0\0"
const PE32_MAGIC = 0x10b;
const PE32_PLUS_MAGIC = 0x20b;
const EXECUTABLE_MACHINES = new Set([0x014c, 0x8664, 0xaa64]); // x86, x64, arm64
const RT_VERSION = 16;
const SUBDIR_FLAG = 0x80000000;
const VS_FIXEDFILEINFO_SIGNATURE = 0xfeef04bd;

const MAX_PE_OFFSET = 16 * 1024 * 1024;
const MAX_SECTIONS = 96;
const MAX_OPTIONAL_HEADER = 4096;
const MAX_DIR_ENTRIES = 256;
const MAX_VERSION_BYTES = 32 * 1024;

type PeProviderRule = {
  readonly productName: string;
  readonly format: (semver: string) => string;
};

/**
 * Providers whose official Windows native `.exe` embeds verified PE `RT_VERSION` metadata matching
 * `--version`. Reading the tiny resource block avoids launching 300+ MB executables (and triggering
 * multi-second Windows Defender scans) just to read their version string.
 */
const PE_PROVIDER_RULES: Partial<Record<HarnessBinaryProvider, PeProviderRule>> = {
  claude: {
    productName: "Claude Code",
    format: (semver) => `${semver} (Claude Code)`,
  },
  omp: {
    productName: "omp",
    format: (semver) => `omp/${semver}`,
  },
};

type PeSection = {
  readonly virtualAddress: number;
  readonly virtualSize: number;
  readonly sizeOfRawData: number;
  readonly pointerToRawData: number;
};

type FixedVersion = {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly build: number;
};

async function readExact(
  handle: FileHandle,
  offset: number,
  length: number,
): Promise<Buffer | undefined> {
  if (offset < 0 || length <= 0 || !Number.isSafeInteger(offset)) return undefined;
  const buffer = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buffer, 0, length, offset);
  return bytesRead === length ? buffer : undefined;
}

function align4(offset: number): number {
  return (offset + 3) & ~3;
}

function readUtf16Z(
  buffer: Buffer,
  start: number,
  limit: number,
): { text: string; next: number } | undefined {
  for (let pos = start; pos + 1 < limit; pos += 2) {
    if (buffer.readUInt16LE(pos) === 0) {
      return {
        text: buffer.subarray(start, pos).toString("utf16le"),
        next: pos + 2,
      };
    }
  }
  return undefined;
}

/**
 * Parses a Windows `VS_VERSIONINFO` resource blob (`RT_VERSION`) into its fixed file/product
 * version numbers and `StringFileInfo` key-value map.
 */
export function parsePeVersionResource(blob: Buffer): {
  fixed?: FixedVersion;
  strings: Record<string, string>;
} {
  const strings: Record<string, string> = {};
  if (blob.length < 6) return { strings };
  const rootLength = Math.min(blob.readUInt16LE(0), blob.length);
  const valueLength = blob.readUInt16LE(2);
  const rootKey = readUtf16Z(blob, 6, rootLength);
  if (!rootKey || rootKey.text !== "VS_VERSION_INFO") return { strings };

  let cursor = align4(rootKey.next);
  let fixed: FixedVersion | undefined;
  if (valueLength >= 52 && cursor + valueLength <= rootLength) {
    if (blob.readUInt32LE(cursor) === VS_FIXEDFILEINFO_SIGNATURE) {
      const productMs = blob.readUInt32LE(cursor + 16);
      const productLs = blob.readUInt32LE(cursor + 20);
      fixed = {
        major: productMs >>> 16,
        minor: productMs & 0xffff,
        patch: productLs >>> 16,
        build: productLs & 0xffff,
      };
    }
    cursor = align4(cursor + valueLength);
  }

  // Walk children of VS_VERSIONINFO looking for StringFileInfo -> StringTable -> String.
  while (cursor + 6 <= rootLength) {
    const childLen = blob.readUInt16LE(cursor);
    if (childLen < 6 || cursor + childLen > rootLength) break;
    const childEnd = cursor + childLen;
    const childKey = readUtf16Z(blob, cursor + 6, childEnd);
    if (childKey?.text === "StringFileInfo") {
      let tablePos = align4(childKey.next);
      while (tablePos + 6 <= childEnd) {
        const tableLen = blob.readUInt16LE(tablePos);
        if (tableLen < 6 || tablePos + tableLen > childEnd) break;
        const tableEnd = tablePos + tableLen;
        const tableKey = readUtf16Z(blob, tablePos + 6, tableEnd);
        if (tableKey) {
          let strPos = align4(tableKey.next);
          while (strPos + 6 <= tableEnd) {
            const strLen = blob.readUInt16LE(strPos);
            const strValWords = blob.readUInt16LE(strPos + 2);
            const strType = blob.readUInt16LE(strPos + 4);
            if (strLen < 6 || strPos + strLen > tableEnd) break;
            const strEnd = strPos + strLen;
            const entryKey = readUtf16Z(blob, strPos + 6, strEnd);
            if (entryKey && strType === 1 && strValWords > 0) {
              const valStart = align4(entryKey.next);
              const valBytes = Math.min(strValWords * 2, Math.max(0, strEnd - valStart));
              if (valBytes > 0) {
                const raw = blob
                  .subarray(valStart, valStart + valBytes)
                  .toString("utf16le")
                  .replace(/\0+$/, "");
                if (raw && !(entryKey.text in strings)) strings[entryKey.text] = raw;
              }
            }
            strPos = align4(strEnd);
          }
        }
        tablePos = align4(tableEnd);
      }
      break;
    }
    cursor = align4(childEnd);
  }
  return { fixed, strings };
}

function normalizePeSemver(raw: string | undefined, fixed?: FixedVersion): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const prerelease = /^(\d+\.\d+\.\d+-[0-9A-Za-z.-]+)$/.exec(trimmed);
  if (prerelease) return prerelease[1];
  const fourPart = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(trimmed);
  if (!fourPart) return undefined;
  const [, major, minor, patch, build] = fourPart;
  if (build !== undefined && build !== "0") return undefined;
  if (fixed) {
    if (
      fixed.build !== 0 ||
      fixed.major !== Number(major) ||
      fixed.minor !== Number(minor) ||
      fixed.patch !== Number(patch)
    )
      return undefined;
  }
  return `${major}.${minor}.${patch}`;
}

async function readResourceDirEntries(
  handle: FileHandle,
  rsrcBase: number,
  rsrcLimit: number,
  relOffset: number,
): Promise<Array<{ id: number; offsetToData: number }> | undefined> {
  if (relOffset < 0 || relOffset + 16 > rsrcLimit) return undefined;
  const header = await readExact(handle, rsrcBase + relOffset, 16);
  if (!header) return undefined;
  const count = header.readUInt16LE(12) + header.readUInt16LE(14);
  if (count <= 0 || count > MAX_DIR_ENTRIES || relOffset + 16 + count * 8 > rsrcLimit)
    return undefined;
  const raw = await readExact(handle, rsrcBase + relOffset + 16, count * 8);
  if (!raw) return undefined;
  const entries: Array<{ id: number; offsetToData: number }> = [];
  for (let index = 0; index < count; index += 1) {
    entries.push({
      id: raw.readUInt32LE(index * 8),
      offsetToData: raw.readUInt32LE(index * 8 + 4),
    });
  }
  return entries;
}

/**
 * Reads a supported provider's version string directly from a Windows PE executable's `RT_VERSION`
 * resource without spawning the binary. Returns `undefined` when the file is not a matching PE or
 * lacks verified metadata so the caller falls back to `--version`.
 */
export async function readWindowsPeProviderVersion(
  provider: HarnessBinaryProvider,
  filePath: string,
): Promise<string | undefined> {
  const rule = PE_PROVIDER_RULES[provider];
  if (!rule || !/\.exe$/i.test(filePath)) return undefined;

  let handle: FileHandle | undefined;
  try {
    handle = await open(filePath, "r");
    const dos = await readExact(handle, 0, 64);
    if (!dos || dos.readUInt16LE(0) !== DOS_MAGIC) return undefined;
    const peOffset = dos.readUInt32LE(60);
    if (peOffset < 64 || peOffset > MAX_PE_OFFSET) return undefined;

    const coff = await readExact(handle, peOffset, 24);
    if (!coff || coff.readUInt32LE(0) !== PE_SIGNATURE) return undefined;
    const machine = coff.readUInt16LE(4);
    if (!EXECUTABLE_MACHINES.has(machine)) return undefined;
    const numSections = coff.readUInt16LE(6);
    const optSize = coff.readUInt16LE(20);
    if (
      numSections <= 0 ||
      numSections > MAX_SECTIONS ||
      optSize < 112 ||
      optSize > MAX_OPTIONAL_HEADER
    )
      return undefined;

    const opt = await readExact(handle, peOffset + 24, Math.min(optSize, 256));
    if (!opt) return undefined;
    const magic = opt.readUInt16LE(0);
    const dirCountOffset = magic === PE32_PLUS_MAGIC ? 108 : magic === PE32_MAGIC ? 92 : -1;
    const dataDirOffset = magic === PE32_PLUS_MAGIC ? 112 : magic === PE32_MAGIC ? 96 : -1;
    if (dirCountOffset < 0 || dataDirOffset + 24 > opt.length) return undefined;
    if (opt.readUInt32LE(dirCountOffset) <= 2) return undefined;
    const rsrcRva = opt.readUInt32LE(dataDirOffset + 16);
    const rsrcSize = opt.readUInt32LE(dataDirOffset + 20);
    if (!rsrcRva || rsrcSize < 32) return undefined;

    const rawSections = await readExact(handle, peOffset + 24 + optSize, numSections * 40);
    if (!rawSections) return undefined;
    const sections: PeSection[] = [];
    for (let index = 0; index < numSections; index += 1) {
      const base = index * 40;
      sections.push({
        virtualSize: rawSections.readUInt32LE(base + 8),
        virtualAddress: rawSections.readUInt32LE(base + 12),
        sizeOfRawData: rawSections.readUInt32LE(base + 16),
        pointerToRawData: rawSections.readUInt32LE(base + 20),
      });
    }
    const rvaToOffset = (rva: number, size: number): number | undefined => {
      for (const sec of sections) {
        const span = Math.max(sec.virtualSize, sec.sizeOfRawData);
        if (rva >= sec.virtualAddress && rva < sec.virtualAddress + span) {
          const delta = rva - sec.virtualAddress;
          if (delta + size > sec.sizeOfRawData) return undefined;
          return sec.pointerToRawData + delta;
        }
      }
      return undefined;
    };
    const rsrcSec = sections.find(
      (sec) =>
        rsrcRva >= sec.virtualAddress &&
        rsrcRva < sec.virtualAddress + Math.max(sec.virtualSize, sec.sizeOfRawData),
    );
    if (!rsrcSec) return undefined;
    const rsrcBase = rvaToOffset(rsrcRva, 16);
    if (rsrcBase === undefined) return undefined;
    const rsrcLimit = Math.min(
      rsrcSize,
      rsrcSec.sizeOfRawData - (rsrcRva - rsrcSec.virtualAddress),
    );

    const typeEntries = await readResourceDirEntries(handle, rsrcBase, rsrcLimit, 0);
    const versionType = typeEntries?.find(
      (entry) => entry.id === RT_VERSION && (entry.offsetToData & SUBDIR_FLAG) !== 0,
    );
    if (!versionType) return undefined;

    const nameEntries = await readResourceDirEntries(
      handle,
      rsrcBase,
      rsrcLimit,
      versionType.offsetToData & ~SUBDIR_FLAG,
    );
    const nameEntry = nameEntries?.find((entry) => (entry.offsetToData & SUBDIR_FLAG) !== 0);
    if (!nameEntry) return undefined;

    const langEntries = await readResourceDirEntries(
      handle,
      rsrcBase,
      rsrcLimit,
      nameEntry.offsetToData & ~SUBDIR_FLAG,
    );
    const langEntry = langEntries?.find((entry) => (entry.offsetToData & SUBDIR_FLAG) === 0);
    if (!langEntry || langEntry.offsetToData + 16 > rsrcLimit) return undefined;

    const dataEntry = await readExact(handle, rsrcBase + langEntry.offsetToData, 16);
    if (!dataEntry) return undefined;
    const dataRva = dataEntry.readUInt32LE(0);
    const dataSize = dataEntry.readUInt32LE(4);
    if (dataSize < 64 || dataSize > MAX_VERSION_BYTES) return undefined;
    const dataOffset = rvaToOffset(dataRva, dataSize);
    if (dataOffset === undefined) return undefined;

    const blob = await readExact(handle, dataOffset, dataSize);
    if (!blob) return undefined;

    const { fixed, strings } = parsePeVersionResource(blob);
    if (strings.ProductName !== rule.productName) return undefined;
    const semver = normalizePeSemver(strings.ProductVersion ?? strings.FileVersion, fixed);
    if (!semver) return undefined;
    return rule.format(semver);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
