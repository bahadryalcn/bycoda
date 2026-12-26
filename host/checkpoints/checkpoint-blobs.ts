import { randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { forEachConcurrent } from "../../src/shared/lib/concurrent";
import { hostGitExec } from "../git/git-exec-pool";

export type CheckpointBlobTarget = {
  path: string;
  oid: string;
  mode: string;
};

export type CheckpointBlobResult = { tooLarge: true } | { tooLarge: false; bytes: Buffer };

export type CoreEolConfig = {
  autocrlf: "false" | "input" | "true";
  eol: "lf" | "crlf" | "native" | "unknown";
};

export type PathConvertAttrs = {
  text: string;
  eol: string;
  crlf: string;
  ident: string;
  filter: string;
  workingTreeEncoding: string;
};

const CONVERT_ATTRS = ["text", "eol", "crlf", "ident", "filter", "working-tree-encoding"] as const;

const GIT_TIMEOUT_MS = 60_000;
const GIT_MAX_BUFFER = 20 * 1024 * 1024;
const RAW_BATCH_MAX_BYTES = 64 * 1024 * 1024;
const MAX_STREAM_STDERR_BYTES = 64 * 1024;
const MAX_HEADER_LINE_BYTES = 256;
const CHECKOUT_READ_CONCURRENCY = 16;
const DIRECT_FILTER_CONCURRENCY = 4;
const SMALL_TARGET_THRESHOLD = 2;
const OID_RE = /^[0-9a-f]{40,64}$/i;
const WINDOWS_RESERVED_NAME_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;
const WINDOWS_INVALID_SEGMENT_RE = /[<>:"|?*]/;

function gitEnv(index?: string): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_TERMINAL_PROMPT: "0",
    ...(index ? { GIT_INDEX_FILE: index } : {}),
  };
}

async function runGit(
  cwd: string,
  args: readonly string[],
  index?: string,
  input?: string,
): Promise<Buffer> {
  const { stdout } = await hostGitExec.exec("git", ["--no-pager", ...args], {
    cwd,
    lane: "turn",
    input,
    encoding: "buffer",
    windowsHide: true,
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: GIT_MAX_BUFFER,
    env: gitEnv(index),
  });
  return stdout;
}

/**
 * Strict byte-counted streaming parser for raw `git cat-file --batch` output.
 * Validates exact OID ordering, `blob` type, expected size, and LF record framing.
 */
export class CatFileBatchParser {
  private cursor = 0;
  private phase: "header" | "body" | "trailer" = "header";
  private headerChunks: Buffer[] = [];
  private headerLen = 0;
  private currentOid = "";
  private currentBuf: Buffer = Buffer.alloc(0);
  private bodyOffset = 0;
  private bodySize = 0;
  private readonly results = new Map<string, Buffer>();

  constructor(
    private readonly expectedOids: readonly string[],
    private readonly expectedSizes: ReadonlyMap<string, number>,
    private readonly maxBytes: number,
  ) {}

  push(chunk: Buffer): void {
    let pos = 0;
    while (pos < chunk.length) {
      if (this.phase === "header") {
        if (this.cursor >= this.expectedOids.length) {
          throw new Error("Unexpected trailing output from git cat-file --batch");
        }
        const nl = chunk.indexOf(0x0a, pos);
        if (nl === -1) {
          const piece = chunk.subarray(pos);
          this.headerLen += piece.length;
          if (this.headerLen > MAX_HEADER_LINE_BYTES) {
            throw new Error("Malformed header in git cat-file --batch output");
          }
          this.headerChunks.push(Buffer.from(piece));
          return;
        }
        const tail = chunk.subarray(pos, nl);
        this.headerLen += tail.length;
        if (this.headerLen > MAX_HEADER_LINE_BYTES) {
          throw new Error("Malformed header in git cat-file --batch output");
        }
        const headerLine =
          this.headerChunks.length > 0
            ? Buffer.concat([...this.headerChunks, tail]).toString("utf8")
            : tail.toString("utf8");
        this.headerChunks = [];
        this.headerLen = 0;
        pos = nl + 1;

        const parts = headerLine.split(" ");
        const expectedOid = this.expectedOids[this.cursor];
        if (parts.length !== 3) {
          throw new Error(
            `Unexpected git cat-file --batch header for ${expectedOid}: ${headerLine}`,
          );
        }
        const [oid, type, sizeStr] = parts;
        if (oid !== expectedOid || type !== "blob" || !/^\d+$/.test(sizeStr)) {
          throw new Error(`Invalid git cat-file --batch header for ${expectedOid}: ${headerLine}`);
        }
        const size = Number(sizeStr);
        const expectedSize = this.expectedSizes.get(expectedOid);
        if (
          !Number.isSafeInteger(size) ||
          size > this.maxBytes ||
          (expectedSize !== undefined && size !== expectedSize)
        ) {
          throw new Error(
            `Unexpected blob size in git cat-file --batch for ${expectedOid}: ${size}`,
          );
        }
        this.currentOid = expectedOid;
        this.bodySize = size;
        this.bodyOffset = 0;
        if (size === 0) {
          this.results.set(expectedOid, Buffer.alloc(0));
          this.phase = "trailer";
        } else {
          this.currentBuf = Buffer.allocUnsafe(size);
          this.phase = "body";
        }
      } else if (this.phase === "body") {
        const take = Math.min(this.bodySize - this.bodyOffset, chunk.length - pos);
        chunk.copy(this.currentBuf, this.bodyOffset, pos, pos + take);
        this.bodyOffset += take;
        pos += take;
        if (this.bodyOffset === this.bodySize) {
          this.results.set(this.currentOid, this.currentBuf);
          this.currentBuf = Buffer.alloc(0);
          this.phase = "trailer";
        }
      } else {
        if (chunk[pos] !== 0x0a) {
          throw new Error(`Corrupt record trailer in git cat-file --batch for ${this.currentOid}`);
        }
        pos += 1;
        this.cursor += 1;
        this.phase = "header";
      }
    }
  }

  finish(): Map<string, Buffer> {
    if (
      this.phase !== "header" ||
      this.headerLen !== 0 ||
      this.cursor !== this.expectedOids.length
    ) {
      throw new Error(
        `Truncated git cat-file --batch stream: parsed ${this.cursor} of ${this.expectedOids.length} blobs`,
      );
    }
    return this.results;
  }
}

export function parseCoreEolConfig(raw: Buffer): CoreEolConfig {
  const config: CoreEolConfig = { autocrlf: "false", eol: "native" };
  if (raw.length === 0) return config;
  const entries = raw.toString("utf8").split("\0");
  for (const entry of entries) {
    if (!entry) continue;
    const nl = entry.indexOf("\n");
    const key = (nl === -1 ? entry : entry.slice(0, nl)).toLowerCase();
    // Valueless boolean key in `git config --null` (no `\n`) means true.
    const val = (nl === -1 ? "true" : entry.slice(nl + 1)).trim().toLowerCase();
    if (key === "core.autocrlf") {
      if (val === "false" || val === "no" || val === "off" || val === "0" || val === "") {
        config.autocrlf = "false";
      } else if (val === "input") {
        config.autocrlf = "input";
      } else {
        config.autocrlf = "true";
      }
    } else if (key === "core.eol") {
      if (val === "lf" || val === "crlf" || val === "native") {
        config.eol = val;
      } else {
        config.eol = "unknown";
      }
    }
  }
  return config;
}

/**
 * Conservative check for whether Git's working-tree conversion (`cat-file --filters`)
 * is guaranteed to be a byte-for-byte no-op on checkout.
 */
export function isGuaranteedFilterFree(attrs: PathConvertAttrs, config: CoreEolConfig): boolean {
  const unsetOrUnspec = (value: string) => value === "unspecified" || value === "unset";
  if (
    !unsetOrUnspec(attrs.ident) ||
    !unsetOrUnspec(attrs.filter) ||
    !unsetOrUnspec(attrs.workingTreeEncoding)
  ) {
    return false;
  }
  if (attrs.eol === "lf") return true;
  if (!unsetOrUnspec(attrs.eol)) return false;
  if (attrs.text === "unset") return true;
  if (attrs.text === "unspecified" && attrs.crlf === "unset") return true;
  if (
    attrs.text === "unspecified" &&
    attrs.crlf === "unspecified" &&
    (config.autocrlf === "false" || config.autocrlf === "input")
  ) {
    return true;
  }
  return false;
}

/**
 * Whether `repoPath` can be safely written under a private temp directory by `git checkout-index`.
 */
export function canMaterializeForCheckoutIndex(
  repoPath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!repoPath || repoPath.includes("\\")) return false;
  for (let i = 0; i < repoPath.length; i++) if (repoPath.charCodeAt(i) < 32) return false;
  const segments = repoPath.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") return false;
    if (platform === "win32") {
      if (WINDOWS_INVALID_SEGMENT_RE.test(segment)) return false;
      if (segment.endsWith(".") || segment.endsWith(" ")) return false;
      if (WINDOWS_RESERVED_NAME_RE.test(segment)) return false;
    }
  }
  return true;
}

async function batchCheckBlobs(
  cwd: string,
  uniqueOids: readonly string[],
): Promise<Map<string, number>> {
  for (const oid of uniqueOids) {
    if (!OID_RE.test(oid)) throw new Error(`Invalid Git object ID: ${oid}`);
  }
  const out = await runGit(
    cwd,
    ["cat-file", "--batch-check=%(objecttype) %(objectsize)"],
    undefined,
    `${uniqueOids.join("\n")}\n`,
  );
  const text = out.toString("utf8");
  const lines = text.endsWith("\n") ? text.slice(0, -1).split("\n") : text.split("\n");
  if (lines.length !== uniqueOids.length) {
    throw new Error(
      `Git cat-file --batch-check returned ${lines.length} lines for ${uniqueOids.length} objects`,
    );
  }
  const sizeByOid = new Map<string, number>();
  for (let i = 0; i < uniqueOids.length; i++) {
    const oid = uniqueOids[i];
    const line = lines[i];
    const parts = line.split(" ");
    if (parts.length !== 2 || parts[0] !== "blob" || !/^\d+$/.test(parts[1])) {
      throw new Error(`Git blob metadata lookup failed for ${oid}: ${line}`);
    }
    const size = Number(parts[1]);
    if (!Number.isSafeInteger(size)) {
      throw new Error(`Invalid Git blob size for ${oid}: ${line}`);
    }
    sizeByOid.set(oid, size);
  }
  return sizeByOid;
}

async function readCoreEolConfig(cwd: string): Promise<CoreEolConfig> {
  try {
    const raw = await runGit(cwd, ["config", "--null", "--get-regexp", "^core\\.(autocrlf|eol)$"]);
    return parseCoreEolConfig(raw);
  } catch (error) {
    const failed = error as { code?: number; stdout?: Buffer; stderr?: Buffer };
    if (
      failed.code === 1 &&
      (!failed.stdout || failed.stdout.length === 0) &&
      (!failed.stderr || failed.stderr.length === 0)
    ) {
      return { autocrlf: "false", eol: "native" };
    }
    throw error;
  }
}

async function readPathConvertAttrs(
  cwd: string,
  paths: readonly string[],
): Promise<Map<string, PathConvertAttrs>> {
  const uniquePaths = [...new Set(paths)];
  // Point GIT_INDEX_FILE at a nonexistent path so check-attr matches cat-file --filters
  // (reading worktree .gitattributes, .git/info/attributes and global attributes, not stale index entries).
  const emptyIndex = join(tmpdir(), `bycoda-ckpt-attr-index-${randomUUID()}`);
  const out = await runGit(
    cwd,
    ["check-attr", ...CONVERT_ATTRS, "-z", "--stdin"],
    emptyIndex,
    uniquePaths.map((path) => `${path}\0`).join(""),
  );
  const text = out.toString("utf8");
  const tokens = text.endsWith("\0") ? text.slice(0, -1).split("\0") : text.split("\0");
  const expectedTokens = uniquePaths.length * CONVERT_ATTRS.length * 3;
  if (tokens.length !== expectedTokens) {
    throw new Error(
      `Unexpected git check-attr output: got ${tokens.length} tokens, expected ${expectedTokens}`,
    );
  }
  const attrsByPath = new Map<string, PathConvertAttrs>();
  let offset = 0;
  for (const expectedPath of uniquePaths) {
    const record: Record<string, string> = Object.create(null);
    for (const expectedAttr of CONVERT_ATTRS) {
      const pathToken = tokens[offset];
      const attrToken = tokens[offset + 1];
      const valueToken = tokens[offset + 2];
      offset += 3;
      if (pathToken !== expectedPath || attrToken !== expectedAttr) {
        throw new Error(
          `Unexpected git check-attr record for ${expectedPath}: ${pathToken} ${attrToken}`,
        );
      }
      record[expectedAttr] = valueToken;
    }
    attrsByPath.set(expectedPath, {
      text: record.text,
      eol: record.eol,
      crlf: record.crlf,
      ident: record.ident,
      filter: record.filter,
      workingTreeEncoding: record["working-tree-encoding"],
    });
  }
  return attrsByPath;
}

async function readRawBatchChunk(
  cwd: string,
  oids: readonly string[],
  sizeByOid: ReadonlyMap<string, number>,
  maxBytes: number,
): Promise<Map<string, Buffer>> {
  const parser = new CatFileBatchParser(oids, sizeByOid, maxBytes);
  const stderrChunks: Buffer[] = [];
  let stderrBytes = 0;
  try {
    await hostGitExec.exec("git", ["--no-pager", "cat-file", "--batch"], {
      cwd,
      lane: "turn",
      input: `${oids.join("\n")}\n`,
      encoding: "buffer",
      windowsHide: true,
      timeout: GIT_TIMEOUT_MS,
      env: gitEnv(),
      onOutput: (stream, chunk) => {
        if (stream === "stdout") {
          parser.push(chunk);
        } else if (stderrBytes < MAX_STREAM_STDERR_BYTES) {
          const take = Math.min(chunk.length, MAX_STREAM_STDERR_BYTES - stderrBytes);
          stderrChunks.push(Buffer.from(chunk.subarray(0, take)));
          stderrBytes += take;
        }
      },
    });
  } catch (error) {
    if (stderrBytes > 0 && error instanceof Error) {
      const stderrText = Buffer.concat(stderrChunks).toString("utf8").trim();
      if (stderrText && !error.message.includes(stderrText)) {
        error.message = `${error.message}\n${stderrText}`;
      }
    }
    throw error;
  }
  return parser.finish();
}

async function readRawBatchBlobs(
  cwd: string,
  targets: readonly CheckpointBlobTarget[],
  sizeByOid: ReadonlyMap<string, number>,
  maxBytes: number,
): Promise<Map<string, Buffer>> {
  const uniqueOids = [...new Set(targets.map((target) => target.oid))];
  const bytesByOid = new Map<string, Buffer>();
  let chunk: string[] = [];
  let chunkBytes = 0;
  const flush = async () => {
    if (chunk.length === 0) return;
    const part = await readRawBatchChunk(cwd, chunk, sizeByOid, maxBytes);
    for (const [oid, bytes] of part) bytesByOid.set(oid, bytes);
    chunk = [];
    chunkBytes = 0;
  };
  for (const oid of uniqueOids) {
    const size = sizeByOid.get(oid) ?? 0;
    if (chunk.length > 0 && chunkBytes + size > RAW_BATCH_MAX_BYTES) {
      await flush();
    }
    chunk.push(oid);
    chunkBytes += size;
  }
  await flush();

  const bytesByPath = new Map<string, Buffer>();
  for (const target of targets) {
    const bytes = bytesByOid.get(target.oid);
    if (!bytes) throw new Error(`Missing raw checkpoint blob for ${target.path}`);
    bytesByPath.set(target.path, bytes);
  }
  return bytesByPath;
}

type MaterializedTarget = {
  path: string;
  repoPath: string;
  oid: string;
};

async function readCheckoutIndexBlobs(
  cwd: string,
  items: readonly MaterializedTarget[],
  maxFilteredBytes: number,
): Promise<Map<string, Buffer>> {
  const scratch = await mkdtemp(join(tmpdir(), "bycoda-ckpt-co-"));
  try {
    const indexPath = join(scratch, "index");
    const outDir = join(scratch, "out");
    await mkdir(outDir);
    const indexInput = items.map((item) => `100644 ${item.oid}\t${item.repoPath}\0`).join("");
    await runGit(cwd, ["update-index", "-z", "--index-info"], indexPath, indexInput);
    const prefix = `${outDir.replace(/\\/g, "/")}/`;
    await runGit(
      cwd,
      ["-c", "core.longpaths=true", "checkout-index", `--prefix=${prefix}`, "-f", "-a"],
      indexPath,
    );
    const bytesByPath = new Map<string, Buffer>();
    await forEachConcurrent(items, CHECKOUT_READ_CONCURRENCY, async (item) => {
      const filePath = join(outDir, ...item.repoPath.split("/"));
      const meta = await lstat(filePath);
      if (!meta.isFile() || meta.isSymbolicLink()) {
        throw new Error(`Unexpected materialized checkpoint entry for ${item.path}`);
      }
      if (meta.size > maxFilteredBytes) {
        throw new Error(`Filtered checkpoint file exceeds safety limit for ${item.path}`);
      }
      bytesByPath.set(item.path, await readFile(filePath));
    });
    if (bytesByPath.size !== items.length) {
      throw new Error("Incomplete checkout-index checkpoint batch");
    }
    return bytesByPath;
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  }
}

async function readDirectFilteredBlobs(
  cwd: string,
  items: readonly MaterializedTarget[],
): Promise<Map<string, Buffer>> {
  const bytesByPath = new Map<string, Buffer>();
  await forEachConcurrent(items, DIRECT_FILTER_CONCURRENCY, async (item) => {
    const bytes = await runGit(cwd, ["cat-file", "--filters", `--path=${item.repoPath}`, item.oid]);
    bytesByPath.set(item.path, bytes);
  });
  return bytesByPath;
}

/**
 * Loads exact working-tree-filtered original blob bytes for a batch of Git checkpoint entries.
 * Preserves per-file `maxBytes` limits, CRLF/EOL/smudge/ident filters, and fail-closed semantics
 * while avoiding per-file Git subprocess explosion on Windows.
 */
export async function readCheckpointBeforeBlobs(
  cwd: string,
  targets: readonly CheckpointBlobTarget[],
  maxBytes: number,
  getRepositoryPrefix: () => Promise<string>,
): Promise<Map<string, CheckpointBlobResult>> {
  const results = new Map<string, CheckpointBlobResult>();
  if (targets.length === 0) return results;

  const uniqueOids = [...new Set(targets.map((target) => target.oid))];

  if (targets.length <= SMALL_TARGET_THRESHOLD) {
    const [sizeByOid, repoPrefix] = await Promise.all([
      batchCheckBlobs(cwd, uniqueOids),
      getRepositoryPrefix(),
    ]);
    const direct: MaterializedTarget[] = [];
    for (const target of targets) {
      const size = sizeByOid.get(target.oid);
      if (size === undefined) throw new Error(`Missing blob size for ${target.path}`);
      if (size > maxBytes) {
        results.set(target.path, { tooLarge: true });
      } else {
        direct.push({
          path: target.path,
          repoPath: `${repoPrefix}${target.path}`,
          oid: target.oid,
        });
      }
    }
    if (direct.length > 0) {
      const loaded = await readDirectFilteredBlobs(cwd, direct);
      for (const item of direct) {
        const bytes = loaded.get(item.path);
        if (!bytes) throw new Error(`Missing filtered checkpoint blob for ${item.path}`);
        results.set(item.path, { tooLarge: false, bytes });
      }
    }
    return results;
  }

  const [sizeByOid, repoPrefix, eolConfig, attrsByPath] = await Promise.all([
    batchCheckBlobs(cwd, uniqueOids),
    getRepositoryPrefix(),
    readCoreEolConfig(cwd),
    readPathConvertAttrs(
      cwd,
      targets.map((target) => target.path),
    ),
  ]);

  const rawTargets: CheckpointBlobTarget[] = [];
  const checkoutCandidates: MaterializedTarget[] = [];
  const directTargets: MaterializedTarget[] = [];

  for (const target of targets) {
    const size = sizeByOid.get(target.oid);
    if (size === undefined) throw new Error(`Missing blob size for ${target.path}`);
    if (size > maxBytes) {
      results.set(target.path, { tooLarge: true });
      continue;
    }
    const attrs = attrsByPath.get(target.path);
    if (attrs && isGuaranteedFilterFree(attrs, eolConfig)) {
      rawTargets.push(target);
      continue;
    }
    const repoPath = `${repoPrefix}${target.path}`;
    // Symlinks (`120000`) and non-materializable paths stay off disk and use direct filtered reads.
    if (target.mode === "120000" || !canMaterializeForCheckoutIndex(repoPath)) {
      directTargets.push({ path: target.path, repoPath, oid: target.oid });
    } else {
      checkoutCandidates.push({ path: target.path, repoPath, oid: target.oid });
    }
  }

  // Detect case-insensitive collisions before materializing into a shared temp checkout directory.
  const caseCounts = new Map<string, number>();
  for (const item of checkoutCandidates) {
    const key = item.repoPath.toLowerCase();
    caseCounts.set(key, (caseCounts.get(key) ?? 0) + 1);
  }
  const checkoutTargets: MaterializedTarget[] = [];
  for (const item of checkoutCandidates) {
    if ((caseCounts.get(item.repoPath.toLowerCase()) ?? 0) > 1) {
      directTargets.push(item);
    } else {
      checkoutTargets.push(item);
    }
  }

  // Avoid temp checkout overhead for 1-2 filtered files.
  if (checkoutTargets.length > 0 && checkoutTargets.length <= SMALL_TARGET_THRESHOLD) {
    directTargets.push(...checkoutTargets);
    checkoutTargets.length = 0;
  }

  const [rawMap, checkoutMap, directMap] = await Promise.all([
    rawTargets.length > 0
      ? readRawBatchBlobs(cwd, rawTargets, sizeByOid, maxBytes)
      : Promise.resolve(new Map<string, Buffer>()),
    checkoutTargets.length > 0
      ? readCheckoutIndexBlobs(cwd, checkoutTargets, GIT_MAX_BUFFER)
      : Promise.resolve(new Map<string, Buffer>()),
    directTargets.length > 0
      ? readDirectFilteredBlobs(cwd, directTargets)
      : Promise.resolve(new Map<string, Buffer>()),
  ]);

  for (const [path, bytes] of rawMap) results.set(path, { tooLarge: false, bytes });
  for (const [path, bytes] of checkoutMap) results.set(path, { tooLarge: false, bytes });
  for (const [path, bytes] of directMap) results.set(path, { tooLarge: false, bytes });

  if (results.size !== targets.length) {
    throw new Error(
      `Incomplete checkpoint baseline load: got ${results.size} of ${targets.length} entries`,
    );
  }
  return results;
}
