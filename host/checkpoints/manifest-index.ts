import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { readStateFile, writeFileAtomic } from "../storage/atomic-write";

// Four concurrent readers use at most 1 MiB of input buffers.
const DEFAULT_CHUNK_BYTES = 256 * 1024;
const STREAM_CONCURRENCY = 4;
const MAX_JSON_DEPTH = 4096;
const MAX_CWD_CHARS = 65_536;
const MAX_ACTIVE_NUMBER_CHARS = 512;
const MAX_PERSISTED_ENTRIES = 32_768;
const ACTIVE_INDEX_DIR = ".active-index";
const ACTIVE_INDEX_FILE = "index.json";
const ACTIVE_INDEX_VERSION = 1;
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Parser states
const ST_EXPECT_VALUE = 0;
const ST_EXPECT_VALUE_OR_END = 1;
const ST_EXPECT_KEY_OR_END = 2;
const ST_EXPECT_KEY = 3;
const ST_EXPECT_COLON = 4;
const ST_AFTER_VALUE = 5;
const ST_IN_STRING = 6;
const ST_IN_STRING_ESCAPE = 7;
const ST_IN_STRING_UNICODE = 8;
const ST_NUM_AFTER_MINUS = 9;
const ST_NUM_AFTER_ZERO = 10;
const ST_NUM_INT = 11;
const ST_NUM_FRAC_START = 12;
const ST_NUM_FRAC = 13;
const ST_NUM_EXP_START = 14;
const ST_NUM_EXP_SIGN = 15;
const ST_NUM_EXP = 16;
const ST_IN_LITERAL = 17;

// Container stack kinds
const STACK_OBJECT = 1;
const STACK_ARRAY = 2;

// String capture modes
const STR_SKIP = 0;
const STR_TOP_KEY = 1;
const STR_TOP_CWD = 2;
const STR_TOP_ACTIVE = 3;

// Top-level key identity
const TOP_KEY_NONE = 0;
const TOP_KEY_CWD = 1;
const TOP_KEY_ACTIVE = 2;
const TOP_KEY_OTHER = 3;

// Top-level `active` value classification (matching JS truthiness + typeof === "object")
const ACTIVE_FALSY = 0;
const ACTIVE_OBJECT = 1;
const ACTIVE_INVALID = 2;

// Root value classification
const ROOT_UNSET = 0;
const ROOT_OBJECT = 1;
const ROOT_OTHER = 2;

const LIT_TRUE = [0x72, 0x75, 0x65]; // "rue"
const LIT_FALSE = [0x61, 0x6c, 0x73, 0x65]; // "alse"
const LIT_NULL = [0x75, 0x6c, 0x6c]; // "ull"

// Most input is base64 inside JSON strings. Only controls, quotes and escapes need
// the scalar parser. Check a group of bytes per branch without allocating a string.
const specialByte = new Uint8Array(256);
specialByte.fill(1, 0, 0x20);
specialByte[0x22] = specialByte[0x5c] = 1;

function skipStringBytes(bytes: Buffer, i: number, end: number): number {
  while (i + 8 <= end) {
    if (
      specialByte[bytes[i]] |
      specialByte[bytes[i + 1]] |
      specialByte[bytes[i + 2]] |
      specialByte[bytes[i + 3]] |
      specialByte[bytes[i + 4]] |
      specialByte[bytes[i + 5]] |
      specialByte[bytes[i + 6]] |
      specialByte[bytes[i + 7]]
    )
      break;
    i += 8;
  }
  while (i < end && !specialByte[bytes[i]]) i++;
  return i;
}

function hexValue(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  return -1;
}

/**
 * Strict RFC-8259 streaming byte-level JSON validator that extracts only top-level
 * `cwd` and `active` without materializing nested payloads (e.g. 85 MiB base64 blobs).
 */
class StreamingManifestParser {
  private state = ST_EXPECT_VALUE;
  private stack = new Uint8Array(64);
  private depth = 0;
  private rootKind = ROOT_UNSET;

  private stringIsKey = false;
  private stringMode = STR_SKIP;
  private decoder: StringDecoder | undefined;
  private keyBuf = "";
  private keyTooLong = false;
  private cwdBuf = "";
  private cwdOversized = false;
  private activeStrNonEmpty = false;
  private unicodeDigits = 0;
  private unicodeValue = 0;

  private currentTopKey = TOP_KEY_NONE;
  private topCwd: string | undefined;
  private topCwdIsString = false;
  private topActive = ACTIVE_FALSY;

  private capturingActiveNumber = false;
  private activeNumStr = "";
  private activeNumHasNonZeroDigit = false;

  private literalTarget: readonly number[] = LIT_NULL;
  private literalPos = 0;

  private pushContainer(kind: number) {
    if (this.depth >= MAX_JSON_DEPTH) {
      throw new SyntaxError("Manifest JSON nesting depth exceeded");
    }
    if (this.depth === this.stack.length) {
      const next = new Uint8Array(Math.min(this.stack.length * 2, MAX_JSON_DEPTH));
      next.set(this.stack);
      this.stack = next;
    }
    this.stack[this.depth++] = kind;
  }

  private startString(mode: number, isKey: boolean) {
    this.stringMode = mode;
    this.stringIsKey = isKey;
    if (mode === STR_TOP_KEY) {
      this.keyBuf = "";
      this.keyTooLong = false;
      this.decoder = new StringDecoder("utf8");
    } else if (mode === STR_TOP_CWD) {
      this.cwdBuf = "";
      this.cwdOversized = false;
      this.decoder = new StringDecoder("utf8");
    } else if (mode === STR_TOP_ACTIVE) {
      this.activeStrNonEmpty = false;
      this.decoder = undefined;
    } else {
      this.decoder = undefined;
    }
    this.state = ST_IN_STRING;
  }

  private appendCapturedText(text: string) {
    if (!text) return;
    if (this.stringMode === STR_TOP_KEY) {
      if (!this.keyTooLong) {
        this.keyBuf += text;
        if (this.keyBuf.length > 6) {
          this.keyTooLong = true;
          this.keyBuf = "";
        }
      }
    } else if (this.stringMode === STR_TOP_CWD) {
      if (!this.cwdOversized) {
        if (this.cwdBuf.length + text.length > MAX_CWD_CHARS) {
          this.cwdOversized = true;
          this.cwdBuf = "";
        } else {
          this.cwdBuf += text;
        }
      }
    } else if (this.stringMode === STR_TOP_ACTIVE) {
      this.activeStrNonEmpty = true;
    }
  }

  private flushCapturedSlice(chunk: Buffer, start: number, end: number, flushDecoder: boolean) {
    if (this.stringMode === STR_SKIP) return;
    if (this.stringMode === STR_TOP_ACTIVE) {
      if (end > start) this.activeStrNonEmpty = true;
      return;
    }
    if (this.stringMode === STR_TOP_KEY && this.keyTooLong) return;
    if (this.stringMode === STR_TOP_CWD && this.cwdOversized) return;
    if (end > start && this.decoder) {
      this.appendCapturedText(this.decoder.write(chunk.subarray(start, end)));
    }
    if (flushDecoder && this.decoder) {
      const tail = this.decoder.end();
      if (tail) this.appendCapturedText(tail);
      this.decoder = new StringDecoder("utf8");
    }
  }

  private finishString() {
    if (this.decoder) {
      const tail = this.decoder.end();
      if (tail) this.appendCapturedText(tail);
      this.decoder = undefined;
    }
    if (this.stringIsKey) {
      if (this.depth === 1) {
        if (!this.keyTooLong && this.keyBuf === "cwd") this.currentTopKey = TOP_KEY_CWD;
        else if (!this.keyTooLong && this.keyBuf === "active") this.currentTopKey = TOP_KEY_ACTIVE;
        else this.currentTopKey = TOP_KEY_OTHER;
      }
      this.state = ST_EXPECT_COLON;
    } else {
      if (this.stringMode === STR_TOP_CWD) {
        this.topCwdIsString = !this.cwdOversized;
        this.topCwd = this.cwdOversized ? undefined : this.cwdBuf;
      } else if (this.stringMode === STR_TOP_ACTIVE) {
        this.topActive = this.activeStrNonEmpty ? ACTIVE_INVALID : ACTIVE_FALSY;
      }
      this.state = ST_AFTER_VALUE;
    }
    this.stringMode = STR_SKIP;
  }

  private recordActiveNumberByte(b: number) {
    if (!this.capturingActiveNumber) return;
    if (b >= 0x31 && b <= 0x39 && this.state !== ST_NUM_EXP && this.state !== ST_NUM_EXP_SIGN) {
      this.activeNumHasNonZeroDigit = true;
    }
    if (this.activeNumStr.length < MAX_ACTIVE_NUMBER_CHARS) {
      this.activeNumStr += String.fromCharCode(b);
    }
  }

  private finishNumber() {
    if (!this.capturingActiveNumber) return;
    this.capturingActiveNumber = false;
    if (this.activeNumStr.length < MAX_ACTIVE_NUMBER_CHARS) {
      this.topActive = Number(this.activeNumStr) === 0 ? ACTIVE_FALSY : ACTIVE_INVALID;
    } else {
      this.topActive = this.activeNumHasNonZeroDigit ? ACTIVE_INVALID : ACTIVE_FALSY;
    }
    this.activeNumStr = "";
  }

  feed(chunk: Buffer, length: number) {
    let i = 0;
    while (i < length) {
      const st = this.state;

      if (st === ST_IN_STRING) {
        const sliceStart = i;
        i = skipStringBytes(chunk, i, length);
        const escape = i < length && chunk[i] === 0x5c;
        this.flushCapturedSlice(chunk, sliceStart, i, escape);
        if (i === length) continue;
        if (chunk[i++] < 0x20) throw new SyntaxError("Unescaped control character in JSON string");
        if (escape) this.state = ST_IN_STRING_ESCAPE;
        else this.finishString();
        continue;
      }

      const b = chunk[i];

      if (st === ST_IN_STRING_ESCAPE) {
        let escaped: string | undefined;
        switch (b) {
          case 0x22:
            escaped = '"';
            break;
          case 0x5c:
            escaped = "\\";
            break;
          case 0x2f:
            escaped = "/";
            break;
          case 0x62:
            escaped = "\b";
            break;
          case 0x66:
            escaped = "\f";
            break;
          case 0x6e:
            escaped = "\n";
            break;
          case 0x72:
            escaped = "\r";
            break;
          case 0x74:
            escaped = "\t";
            break;
          case 0x75:
            this.unicodeDigits = 0;
            this.unicodeValue = 0;
            this.state = ST_IN_STRING_UNICODE;
            i++;
            continue;
          default:
            throw new SyntaxError("Invalid escape sequence in JSON string");
        }
        this.appendCapturedText(escaped);
        this.state = ST_IN_STRING;
        i++;
        continue;
      }

      if (st === ST_IN_STRING_UNICODE) {
        const digit = hexValue(b);
        if (digit < 0) {
          throw new SyntaxError("Invalid unicode escape in JSON string");
        }
        this.unicodeValue = (this.unicodeValue << 4) | digit;
        this.unicodeDigits++;
        i++;
        if (this.unicodeDigits === 4) {
          this.appendCapturedText(String.fromCharCode(this.unicodeValue));
          this.state = ST_IN_STRING;
        }
        continue;
      }

      if (st === ST_EXPECT_VALUE) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        const topKey = this.depth === 1 ? this.currentTopKey : TOP_KEY_NONE;
        if (this.depth === 1) this.currentTopKey = TOP_KEY_NONE;
        if (this.depth === 0) {
          this.rootKind = b === 0x7b ? ROOT_OBJECT : ROOT_OTHER;
        }
        if (b === 0x7b) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          } else if (topKey === TOP_KEY_ACTIVE) {
            this.topActive = ACTIVE_OBJECT;
          }
          this.pushContainer(STACK_OBJECT);
          this.state = ST_EXPECT_KEY_OR_END;
          i++;
          continue;
        }
        if (b === 0x5b) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          } else if (topKey === TOP_KEY_ACTIVE) {
            this.topActive = ACTIVE_OBJECT;
          }
          this.pushContainer(STACK_ARRAY);
          this.state = ST_EXPECT_VALUE_OR_END;
          i++;
          continue;
        }
        if (b === 0x22) {
          const mode =
            topKey === TOP_KEY_CWD
              ? STR_TOP_CWD
              : topKey === TOP_KEY_ACTIVE
                ? STR_TOP_ACTIVE
                : STR_SKIP;
          this.startString(mode, false);
          i++;
          continue;
        }
        if (b === 0x2d || (b >= 0x30 && b <= 0x39)) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          }
          this.capturingActiveNumber = topKey === TOP_KEY_ACTIVE;
          this.activeNumStr = "";
          this.activeNumHasNonZeroDigit = false;
          this.state =
            b === 0x2d ? ST_NUM_AFTER_MINUS : b === 0x30 ? ST_NUM_AFTER_ZERO : ST_NUM_INT;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b === 0x74) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          } else if (topKey === TOP_KEY_ACTIVE) {
            this.topActive = ACTIVE_INVALID;
          }
          this.literalTarget = LIT_TRUE;
          this.literalPos = 0;
          this.state = ST_IN_LITERAL;
          i++;
          continue;
        }
        if (b === 0x66) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          } else if (topKey === TOP_KEY_ACTIVE) {
            this.topActive = ACTIVE_FALSY;
          }
          this.literalTarget = LIT_FALSE;
          this.literalPos = 0;
          this.state = ST_IN_LITERAL;
          i++;
          continue;
        }
        if (b === 0x6e) {
          if (topKey === TOP_KEY_CWD) {
            this.topCwd = undefined;
            this.topCwdIsString = false;
          } else if (topKey === TOP_KEY_ACTIVE) {
            this.topActive = ACTIVE_FALSY;
          }
          this.literalTarget = LIT_NULL;
          this.literalPos = 0;
          this.state = ST_IN_LITERAL;
          i++;
          continue;
        }
        throw new SyntaxError("Unexpected token in JSON");
      }

      if (st === ST_EXPECT_VALUE_OR_END) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        if (b === 0x5d) {
          this.depth--;
          this.state = ST_AFTER_VALUE;
          i++;
          continue;
        }
        this.state = ST_EXPECT_VALUE;
        continue;
      }

      if (st === ST_EXPECT_KEY_OR_END) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        if (b === 0x7d) {
          this.depth--;
          this.state = ST_AFTER_VALUE;
          i++;
          continue;
        }
        if (b === 0x22) {
          this.startString(this.depth === 1 ? STR_TOP_KEY : STR_SKIP, true);
          i++;
          continue;
        }
        throw new SyntaxError("Expected property name or '}' in JSON");
      }

      if (st === ST_EXPECT_KEY) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        if (b === 0x22) {
          this.startString(this.depth === 1 ? STR_TOP_KEY : STR_SKIP, true);
          i++;
          continue;
        }
        throw new SyntaxError("Expected property name in JSON");
      }

      if (st === ST_EXPECT_COLON) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        if (b === 0x3a) {
          this.state = ST_EXPECT_VALUE;
          i++;
          continue;
        }
        throw new SyntaxError("Expected ':' after property name in JSON");
      }

      if (st === ST_AFTER_VALUE) {
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) {
          i++;
          continue;
        }
        if (this.depth === 0) {
          throw new SyntaxError("Unexpected trailing token in JSON");
        }
        const container = this.stack[this.depth - 1];
        if (container === STACK_OBJECT) {
          if (b === 0x2c) {
            this.state = ST_EXPECT_KEY;
            i++;
            continue;
          }
          if (b === 0x7d) {
            this.depth--;
            i++;
            continue;
          }
          throw new SyntaxError("Expected ',' or '}' in JSON object");
        }
        // STACK_ARRAY
        if (b === 0x2c) {
          this.state = ST_EXPECT_VALUE;
          i++;
          continue;
        }
        if (b === 0x5d) {
          this.depth--;
          i++;
          continue;
        }
        throw new SyntaxError("Expected ',' or ']' in JSON array");
      }

      if (st === ST_IN_LITERAL) {
        if (b !== this.literalTarget[this.literalPos]) {
          throw new SyntaxError("Invalid literal in JSON");
        }
        this.literalPos++;
        i++;
        if (this.literalPos === this.literalTarget.length) {
          this.state = ST_AFTER_VALUE;
        }
        continue;
      }

      // Number states
      if (st === ST_NUM_AFTER_MINUS) {
        if (b === 0x30) {
          this.state = ST_NUM_AFTER_ZERO;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b >= 0x31 && b <= 0x39) {
          this.state = ST_NUM_INT;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        throw new SyntaxError("Invalid number in JSON");
      }

      if (st === ST_NUM_AFTER_ZERO) {
        if (b === 0x2e) {
          this.state = ST_NUM_FRAC_START;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b === 0x65 || b === 0x45) {
          this.state = ST_NUM_EXP_START;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        this.finishNumber();
        this.state = ST_AFTER_VALUE;
        continue;
      }

      if (st === ST_NUM_INT) {
        if (b >= 0x30 && b <= 0x39) {
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b === 0x2e) {
          this.state = ST_NUM_FRAC_START;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b === 0x65 || b === 0x45) {
          this.state = ST_NUM_EXP_START;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        this.finishNumber();
        this.state = ST_AFTER_VALUE;
        continue;
      }

      if (st === ST_NUM_FRAC_START) {
        if (b >= 0x30 && b <= 0x39) {
          this.state = ST_NUM_FRAC;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        throw new SyntaxError("Invalid fractional number in JSON");
      }

      if (st === ST_NUM_FRAC) {
        if (b >= 0x30 && b <= 0x39) {
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b === 0x65 || b === 0x45) {
          this.state = ST_NUM_EXP_START;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        this.finishNumber();
        this.state = ST_AFTER_VALUE;
        continue;
      }

      if (st === ST_NUM_EXP_START) {
        if (b === 0x2b || b === 0x2d) {
          this.state = ST_NUM_EXP_SIGN;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        if (b >= 0x30 && b <= 0x39) {
          this.state = ST_NUM_EXP;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        throw new SyntaxError("Invalid exponent in JSON number");
      }

      if (st === ST_NUM_EXP_SIGN) {
        if (b >= 0x30 && b <= 0x39) {
          this.state = ST_NUM_EXP;
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        throw new SyntaxError("Invalid exponent sign in JSON number");
      }

      if (st === ST_NUM_EXP) {
        if (b >= 0x30 && b <= 0x39) {
          this.recordActiveNumberByte(b);
          i++;
          continue;
        }
        this.finishNumber();
        this.state = ST_AFTER_VALUE;
        continue;
      }

      throw new SyntaxError("Invalid JSON parser state");
    }
  }

  finish(): string | null {
    if (
      this.state === ST_NUM_AFTER_ZERO ||
      this.state === ST_NUM_INT ||
      this.state === ST_NUM_FRAC ||
      this.state === ST_NUM_EXP
    ) {
      this.finishNumber();
      this.state = ST_AFTER_VALUE;
    }
    if (this.state !== ST_AFTER_VALUE || this.depth !== 0) {
      throw new SyntaxError("Unexpected end of JSON input");
    }
    if (this.rootKind !== ROOT_OBJECT) {
      throw new SyntaxError("Invalid active checkpoint");
    }
    if (this.topActive === ACTIVE_FALSY) return null;
    if (this.topActive !== ACTIVE_OBJECT || !this.topCwdIsString || !this.topCwd) {
      throw new SyntaxError("Invalid active checkpoint");
    }
    return this.topCwd;
  }
}

export async function inspectActiveManifestFile(
  path: string,
  options?: { chunkSize?: number; buffer?: Buffer },
): Promise<string | null> {
  const handle = await open(path, "r").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!handle) return null;
  const chunkSize = Math.max(1, options?.chunkSize ?? DEFAULT_CHUNK_BYTES);
  const buffer =
    options?.buffer && options.buffer.length >= chunkSize
      ? options.buffer
      : Buffer.allocUnsafe(chunkSize);
  const parser = new StreamingManifestParser();
  try {
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, chunkSize, null);
      if (bytesRead === 0) break;
      parser.feed(buffer, bytesRead);
    }
  } finally {
    await handle.close();
  }
  return parser.finish();
}

export async function activeManifestDirectories(paths: string[]): Promise<(string | null)[]> {
  if (!paths.length) return [];
  const results: (string | null)[] = Array.from({ length: paths.length }, () => null);
  const pool: Buffer[] = [];
  await forEachConcurrent(paths, STREAM_CONCURRENCY, async (path, index) => {
    const buffer = pool.pop() ?? Buffer.allocUnsafe(DEFAULT_CHUNK_BYTES);
    try {
      results[index] = await inspectActiveManifestFile(path, {
        chunkSize: DEFAULT_CHUNK_BYTES,
        buffer,
      });
    } finally {
      pool.push(buffer);
    }
  });
  return results;
}

export type PersistedActiveIndexEntry = { sig: string; active?: string };
export type PersistedActiveIndex = Map<string, PersistedActiveIndexEntry>;

export function activeIndexPath(root: string): string {
  return join(root, ACTIVE_INDEX_DIR, ACTIVE_INDEX_FILE);
}

// A damaged but still parseable index must not turn an active peer into an idle one.
function indexChecksum(entries: object): string {
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

function parsePersistedActiveIndex(text: string): PersistedActiveIndex {
  const parsed = JSON.parse(text) as { version?: unknown; entries?: unknown; checksum?: unknown };
  if (
    !parsed ||
    typeof parsed !== "object" ||
    parsed.version !== ACTIVE_INDEX_VERSION ||
    !parsed.entries ||
    typeof parsed.entries !== "object" ||
    Array.isArray(parsed.entries) ||
    parsed.checksum !== indexChecksum(parsed.entries)
  ) {
    throw new Error("Invalid persisted active index");
  }
  const result: PersistedActiveIndex = new Map();
  for (const [session, entry] of Object.entries(parsed.entries as Record<string, unknown>)) {
    if (result.size >= MAX_PERSISTED_ENTRIES) break;
    if (!SESSION_ID_RE.test(session) || !entry || typeof entry !== "object") continue;
    const { sig, active } = entry as { sig?: unknown; active?: unknown };
    if (typeof sig !== "string" || !sig) continue;
    if (active !== undefined && (typeof active !== "string" || !active)) continue;
    result.set(session, active !== undefined ? { sig, active } : { sig });
  }
  return result;
}

/** Acceleration cache only: callers always validate each entry against live manifest stat metadata. */
export async function readPersistedActiveIndex(
  root: string,
): Promise<PersistedActiveIndex | undefined> {
  try {
    const result = await readStateFile(activeIndexPath(root), parsePersistedActiveIndex, {
      quarantine: false,
    });
    return result.status === "ok" ? result.value : undefined;
  } catch {
    return undefined;
  }
}

export async function writePersistedActiveIndex(
  root: string,
  knownSessions: ReadonlyMap<string, string>,
  legacyActive: ReadonlyMap<string, string>,
): Promise<void> {
  const entries: Record<string, PersistedActiveIndexEntry> = Object.create(null);
  for (const [session, sig] of knownSessions) {
    if (!SESSION_ID_RE.test(session)) continue;
    const active = legacyActive.get(session);
    entries[session] = active ? { sig, active } : { sig };
  }
  await writeFileAtomic(
    activeIndexPath(root),
    JSON.stringify({ version: ACTIVE_INDEX_VERSION, entries, checksum: indexChecksum(entries) }),
  );
}
