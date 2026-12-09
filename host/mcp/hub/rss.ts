import { execFile } from "node:child_process";
import { formatBytes } from "../../../src/shared/i18n/format";
import { powershell, powershellArgs, powershellEnvironment } from "../../windows";
import type { McpChild } from "./child";
import type { HubOptions } from "./hub";

/** PowerShell's start and one CIM walk can take seconds on a busy machine; samples never overlap. */
const SAMPLE_DEADLINE_MS = 8_000;
/** One process-table walk per interval for all children; Windows starts PowerShell for it. */
export const RSS_SAMPLE_MS = process.platform === "win32" ? 30_000 : 10_000;
/** Default resident-memory limit per Hub child process tree. */
export const MEMORY_LIMIT_BYTES = 2 * 1024 ** 3;
/** Consecutive samples over the limit before a child is stopped, so one spike is tolerated. */
const OVER_LIMIT_SAMPLES = 2;

export type MemoryStop = { child: McpChild; rssBytes: number; at: number };

/** One row of the OS process table. */
export type ProcessRow = {
  pid: number;
  parent: number;
  /** Resident set (POSIX) or working set (Windows) in bytes. */
  bytes: number;
  /** POSIX process group. */
  group?: number;
  /** Windows creation time, which tells a real child from one whose parent pid was reused. */
  started?: number;
};

/**
 * Samples the Hub children's resident memory every `rssSampleMs` while any of them runs and
 * stops one that stays over the limit, the same way an idle child is stopped: the next call
 * starts a fresh process, and requests in flight fail with the reason. A child counts its whole
 * process tree, so a server behind npx, uvx or a Windows cmd.exe shim is measured, not only the
 * launcher.
 */
export class HubMemoryWatch {
  readonly limitBytes: number;
  sampledAt = 0;
  private sizes = new Map<number, number>();
  /** Consecutive over-limit samples by pid, so a restarted process starts from zero. */
  private strikes = new Map<number, number>();
  private readonly stopped = new Map<McpChild, Omit<MemoryStop, "child">>();
  private timer?: NodeJS.Timeout;
  private sampling = false;
  private closed = false;

  constructor(
    /** The Hub's children by launch key. */
    private readonly children: Map<string, McpChild>,
    private readonly options: Pick<HubOptions, "memoryLimitBytes" | "rssSampleMs" | "readRss">,
    private readonly now: () => number,
  ) {
    this.limitBytes = options.memoryLimitBytes ?? MEMORY_LIMIT_BYTES;
  }

  /** The last sampled size of the process tree led by `pid`. */
  rssOf(pid: number | undefined): number | null {
    return pid === undefined ? null : (this.sizes.get(pid) ?? null);
  }

  /** The last memory stop of each child the Hub still knows. */
  stops(): MemoryStop[] {
    const known = new Set(this.children.values());
    for (const child of this.stopped.keys()) if (!known.has(child)) this.stopped.delete(child);
    return [...this.stopped].map(([child, stop]) => ({ child, ...stop }));
  }

  /** Keeps sampling while any child has a process; every spawn calls it, so an idle Hub
   * runs no timer and no OS query. */
  watch(): void {
    if (this.timer || this.sampling || this.closed) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.pids().length) return;
      this.sampling = true;
      const next = () => {
        this.sampling = false;
        this.watch();
      };
      void this.sample().then(next, next);
    }, this.options.rssSampleMs ?? RSS_SAMPLE_MS);
    this.timer.unref();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private pids(): number[] {
    return [...this.children.values()].flatMap((child) =>
      child.proc?.pid !== undefined ? [child.proc.pid] : [],
    );
  }

  private async sample(): Promise<void> {
    const read = this.options.readRss ?? readTreeRssBytes;
    const sizes = await read(this.pids()).catch(() => new Map<number, number>());
    if (this.closed) return;
    this.sizes = sizes;
    this.sampledAt = this.now();
    this.enforce();
  }

  private enforce(): void {
    const strikes = new Map<number, number>();
    for (const child of this.children.values()) {
      const pid = child.proc?.pid;
      const rssBytes = this.rssOf(pid);
      // A missing or failed reading is not evidence; it also ends a run of strikes.
      if (pid === undefined || rssBytes === null || rssBytes <= this.limitBytes) continue;
      const count = (this.strikes.get(pid) ?? 0) + 1;
      if (count < OVER_LIMIT_SAMPLES) {
        strikes.set(pid, count);
        continue;
      }
      this.stopped.set(child, { rssBytes, at: this.now() });
      child.stop(`exceeded the ${formatBytes(this.limitBytes, { locale: "en" })} memory limit`);
    }
    this.strikes = strikes;
  }
}

/**
 * Resident bytes of each root process plus every process below it: children by parent pid and,
 * on POSIX, members of the root's own process group, which keeps processes the launcher
 * orphaned. A root missing from the table has no reading.
 */
export function treeRssBytes(
  roots: readonly number[],
  rows: readonly ProcessRow[],
): Map<number, number> {
  const byPid = new Map(rows.map((row) => [row.pid, row]));
  const children = new Map<number, ProcessRow[]>();
  const groups = new Map<number, ProcessRow[]>();
  const add = (map: Map<number, ProcessRow[]>, key: number, row: ProcessRow) => {
    const list = map.get(key);
    if (list) list.push(row);
    else map.set(key, [row]);
  };
  for (const row of rows) {
    const parent = byPid.get(row.parent);
    // A parent that started after its child is a later process that reused the parent's pid.
    const reused =
      parent?.started !== undefined && row.started !== undefined && parent.started > row.started;
    if (parent && row.parent !== row.pid && !reused) add(children, row.parent, row);
    if (row.group !== undefined && row.group !== row.pid) add(groups, row.group, row);
  }
  const sizes = new Map<number, number>();
  for (const root of roots) {
    const top = byPid.get(root);
    if (!top) continue;
    const seen = new Set([root]);
    const queue = [top];
    let total = 0;
    for (let row = queue.pop(); row; row = queue.pop()) {
      total += row.bytes;
      const below = children.get(row.pid) ?? [];
      for (const next of row === top ? [...below, ...(groups.get(root) ?? [])] : below) {
        if (seen.has(next.pid)) continue;
        seen.add(next.pid);
        queue.push(next);
      }
    }
    sizes.set(root, total);
  }
  return sizes;
}

/** `pid,parent pid,working set bytes,creation ticks` lines from the Windows query. */
export function parseWindowsProcessTable(stdout: string): ProcessRow[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const fields = line.trim().split(",");
    if (fields.length !== 4) return [];
    const [pid, parent, bytes] = fields.slice(0, 3).map((field) => (field ? Number(field) : NaN));
    if (![pid, parent, bytes].every(Number.isSafeInteger)) return [];
    const started = fields[3] ? Number(fields[3]) : NaN;
    return [{ pid, parent, bytes, ...(Number.isFinite(started) ? { started } : {}) }];
  });
}

/** `ps -A -o pid=,ppid=,pgid=,rss=` lines; rss is in kilobytes. */
export function parsePsProcessTable(stdout: string): ProcessRow[] {
  return stdout.split(/\r?\n/).flatMap((line) => {
    const fields = line.trim().split(/\s+/);
    if (fields.length !== 4) return [];
    const [pid, parent, group, kilobytes] = fields.map(Number);
    if (![pid, parent, group, kilobytes].every(Number.isSafeInteger)) return [];
    return [{ pid, parent, group, bytes: kilobytes * 1024 }];
  });
}

// CimCmdlets is imported by path: autoloading it can rescan every installed module (windows.ts).
const WINDOWS_PROCESS_TABLE = `$ProgressPreference='SilentlyContinue'
Import-Module -Name "$PSHOME\\Modules\\CimCmdlets"
foreach ($p in Get-CimInstance -ClassName Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,CreationDate) {
  $started = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().Ticks } else { '' }
  "$($p.ProcessId),$($p.ParentProcessId),$($p.WorkingSetSize),$started"
}`;

/** One bounded query for every process: its pid, parent, size and (POSIX) group. */
export function readProcessTable(platform = process.platform): Promise<ProcessRow[]> {
  const win = platform === "win32";
  const [command, args, env] = win
    ? [powershell(), powershellArgs(WINDOWS_PROCESS_TABLE), powershellEnvironment()]
    : ["ps", ["-A", "-o", "pid=,ppid=,pgid=,rss="], process.env];
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      {
        env,
        windowsHide: true,
        timeout: SAMPLE_DEADLINE_MS,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error) reject(error);
        else resolve(win ? parseWindowsProcessTable(stdout) : parsePsProcessTable(stdout));
      },
    );
  });
}

/** Tree sizes for the given launcher pids from one process-table read. A failed read yields an
 * empty map, which the watch treats as no reading. */
export async function readTreeRssBytes(
  pids: number[],
  readTable: () => Promise<ProcessRow[]> = readProcessTable,
): Promise<Map<number, number>> {
  if (!pids.length) return new Map();
  return treeRssBytes(pids, await readTable().catch(() => []));
}
