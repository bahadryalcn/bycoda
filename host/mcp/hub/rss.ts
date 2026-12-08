import { execFile } from "node:child_process";
import { formatBytes } from "../../../src/shared/i18n/format";
import type { McpChild } from "./child";
import type { HubOptions } from "./hub";

const SAMPLE_DEADLINE_MS = 3_000;
export const RSS_SAMPLE_MS = 10_000;
/** Default resident-memory limit per Hub child process. */
export const MEMORY_LIMIT_BYTES = 2 * 1024 ** 3;
/** Consecutive samples over the limit before a child is stopped, so one spike is tolerated. */
const OVER_LIMIT_SAMPLES = 2;

export type MemoryStop = { child: McpChild; rssBytes: number; at: number };

/**
 * Samples the Hub children's resident memory every `rssSampleMs` while any of them runs and
 * stops one that stays over the limit, the same way an idle child is stopped: the next call
 * starts a fresh process, and requests in flight fail with the reason.
 * shortcut: counts the launcher pid only, like the status report; a server behind npx, uvx or a
 * Windows cmd.exe shim runs as a descendant and is not counted. Upgrade to a process-tree sum
 * (POSIX group, Windows parent pids) when the limit must cover those launches.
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
    const read = this.options.readRss ?? readRssBytes;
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

/** One bounded OS query for resident memory of the given pids. Failures yield an empty map. */
export function readRssBytes(pids: number[]): Promise<Map<number, number>> {
  const sizes = new Map<number, number>();
  if (!pids.length) return Promise.resolve(sizes);
  const win = process.platform === "win32";
  const [command, args] = win
    ? ["tasklist", ["/FO", "CSV", "/NH"]]
    : ["ps", ["-o", "pid=,rss=", "-p", pids.join(",")]];
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        windowsHide: true,
        timeout: SAMPLE_DEADLINE_MS,
        encoding: "utf8",
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, stdout) => {
        if (error) return resolve(sizes);
        const wanted = new Set(pids);
        for (const line of stdout.split(/\r?\n/)) {
          if (win) {
            const fields = line.split('","').map((field) => field.replace(/^"|"$/g, ""));
            const pid = Number(fields[1]);
            const kilobytes = Number(String(fields[4] ?? "").replace(/[^0-9]/g, ""));
            if (wanted.has(pid) && Number.isFinite(kilobytes)) sizes.set(pid, kilobytes * 1024);
          } else {
            const [pid, rss] = line.trim().split(/\s+/).map(Number);
            if (wanted.has(pid) && Number.isFinite(rss)) sizes.set(pid, rss * 1024);
          }
        }
        resolve(sizes);
      },
    );
  });
}
