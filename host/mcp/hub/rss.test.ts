import { tracingChannel } from "node:diagnostics_channel";
import { describe, expect, it, vi } from "vitest";
import { setProcessExecutionBackend } from "../../../src/shared/lib/processExecution.node";
import type { McpChild } from "./child";
import {
  HubMemoryWatch,
  parsePsProcessTable,
  parseSmapsRollupPss,
  parseWindowsProcessTable,
  readProcessTable,
  readTreeRssBytes,
  treeRssBytes,
  WINDOWS_PROCESS_TABLE,
  type ProcessRow,
} from "./rss";

const MB = 1024 ** 2;
/** Fake process tables have fake pids: never read the real /proc for them. */
const noPss = async () => undefined;

describe("treeRssBytes", () => {
  it("sums a launcher and every process below it, and nothing else", () => {
    // npx (10) -> node (11) -> worker (12); an unrelated process (20) and the Host (1).
    const rows: ProcessRow[] = [
      { pid: 1, parent: 0, bytes: 500 * MB },
      { pid: 10, parent: 1, bytes: 30 * MB },
      { pid: 11, parent: 10, bytes: 900 * MB },
      { pid: 12, parent: 11, bytes: 1_400 * MB },
      { pid: 20, parent: 1, bytes: 3_000 * MB },
    ];
    expect(treeRssBytes([10, 20], rows)).toEqual(
      new Map([
        [10, 2_330 * MB],
        [20, 3_000 * MB],
      ]),
    );
  });

  it("gives a launcher missing from the table no reading and skips rows whose parent is gone", () => {
    const rows: ProcessRow[] = [
      { pid: 10, parent: 1, bytes: 30 * MB },
      // Its parent shim exited: no longer reachable from the launcher.
      { pid: 13, parent: 99, bytes: 2_000 * MB },
    ];
    expect(treeRssBytes([10, 77], rows)).toEqual(new Map([[10, 30 * MB]]));
  });

  it("does not count an older process whose parent pid was reused by the launcher", () => {
    const rows: ProcessRow[] = [
      { pid: 10, parent: 1, bytes: 30 * MB, started: 5_000 },
      { pid: 11, parent: 10, bytes: 100 * MB, started: 6_000 },
      // Started before the launcher, so its parent was an earlier process with pid 10.
      { pid: 30, parent: 10, bytes: 4_000 * MB, started: 1_000 },
    ];
    expect(treeRssBytes([10], rows).get(10)).toBe(130 * MB);
  });

  it("counts members of the launcher's POSIX process group it orphaned", () => {
    const rows: ProcessRow[] = [
      { pid: 10, parent: 1, group: 10, bytes: 10 * MB },
      { pid: 11, parent: 10, group: 10, bytes: 20 * MB },
      // Reparented to init when its parent exited, still in the launcher's group.
      { pid: 12, parent: 1, group: 10, bytes: 40 * MB },
      { pid: 13, parent: 12, group: 13, bytes: 80 * MB },
      { pid: 40, parent: 1, group: 40, bytes: 999 * MB },
    ];
    expect(treeRssBytes([10], rows).get(10)).toBe(150 * MB);
  });

  it("ends on a parent cycle and on a process that is its own parent", () => {
    const rows: ProcessRow[] = [
      { pid: 0, parent: 0, bytes: 1 },
      { pid: 10, parent: 11, bytes: 2 },
      { pid: 11, parent: 10, bytes: 4 },
    ];
    expect(treeRssBytes([0, 10], rows)).toEqual(
      new Map([
        [0, 1],
        [10, 6],
      ]),
    );
  });
});

describe("process table parsers", () => {
  it("reads the Windows query lines and drops malformed ones", () => {
    expect(
      parseWindowsProcessTable(
        "0,0,8192,\r\n4,0,48889856,638000000000000000\r\nnot,a,row,1\r\n10,4,1024\r\n\r\n",
      ),
    ).toEqual([
      { pid: 0, parent: 0, bytes: 8192 },
      { pid: 4, parent: 0, bytes: 48889856, started: 638000000000000000 },
    ]);
  });

  it("reads ps lines in kilobytes and drops malformed ones", () => {
    expect(parsePsProcessTable("   10     1    10  2048\n   11    10 10\nx y z w\n")).toEqual([
      { pid: 10, parent: 1, group: 10, bytes: 2048 * 1024 },
    ]);
  });

  it("reads the proportional set from a Linux smaps_rollup", () => {
    const rollup = [
      "55d0c0a00000-7ffd8a5fe000 ---p 00000000 00:00 0                  [rollup]",
      "Rss:              912340 kB",
      "Pss:              301234 kB",
      "Pss_Anon:         200000 kB",
    ].join("\n");
    expect(parseSmapsRollupPss(rollup)).toBe(301234 * 1024);
    expect(parseSmapsRollupPss("Rss: 12 kB\n")).toBeUndefined();
  });

  it("asks for Windows private bytes, not the shared working set", () => {
    expect(WINDOWS_PROCESS_TABLE).toContain("PrivatePageCount");
    expect(WINDOWS_PROCESS_TABLE).not.toContain("WorkingSetSize");
  });

  it("offloads process-table sampling through the Host process backend on the background lane", async () => {
    const calls: { file: string; lane?: string; windowsHide?: boolean }[] = [];
    const spawns = tracingChannel("child_process.spawn");
    let mainThreadSpawns = 0;
    const onStart = () => {
      mainThreadSpawns++;
    };
    spawns.start.subscribe(onStart);
    setProcessExecutionBackend(async (file, _args, options) => {
      calls.push({ file, lane: options.lane, windowsHide: options.windowsHide });
      return { stdout: "10,1,4096,638000000000000000\r\n", stderr: "" };
    });
    try {
      const rows = await readProcessTable("win32");
      expect(rows).toEqual([{ pid: 10, parent: 1, bytes: 4096, started: 638000000000000000 }]);
      expect(calls).toHaveLength(1);
      expect(calls[0]).toMatchObject({ lane: "background", windowsHide: true });
      expect(calls[0]!.file.toLowerCase()).toContain("powershell");
      expect(mainThreadSpawns).toBe(0);
    } finally {
      setProcessExecutionBackend(undefined);
      spawns.start.unsubscribe(onStart);
    }
  });
});

describe("shared pages", () => {
  it("counts each tree process by its proportional set on Linux and falls back to its resident set", async () => {
    // Three renderer processes share most of their pages; RSS would count them three times.
    const table = async (): Promise<ProcessRow[]> => [
      { pid: 10, parent: 1, group: 10, bytes: 900 * MB },
      { pid: 11, parent: 10, group: 10, bytes: 900 * MB },
      { pid: 12, parent: 10, group: 10, bytes: 900 * MB },
      { pid: 40, parent: 1, group: 40, bytes: 5_000 * MB },
    ];
    const read: number[] = [];
    const pss = async (pid: number) => {
      read.push(pid);
      return pid === 12 ? undefined : 300 * MB;
    };
    const sizes = await readTreeRssBytes([10], table, pss);
    expect(sizes.get(10)).toBe(1_500 * MB);
    // Only the measured trees are read, never every process on the machine.
    expect(read.sort()).toEqual([10, 11, 12]);
  });
});

describe("HubMemoryWatch with process trees", () => {
  /** Like a real child, a stopped one has no process left to sample. */
  const child = (pid: number) => {
    const fake: { proc?: McpChild["proc"]; stop: ReturnType<typeof vi.fn> } = {
      proc: { pid } as McpChild["proc"],
      stop: vi.fn(() => {
        fake.proc = undefined;
      }),
    };
    return fake as unknown as McpChild & { stop: ReturnType<typeof vi.fn> };
  };

  it("stops a launcher whose descendants stay over the limit on two samples", async () => {
    const launcher = child(10);
    let samples = 0;
    const table = async () => {
      samples++;
      return [
        { pid: 10, parent: 1, bytes: 1 * MB },
        { pid: 11, parent: 10, bytes: 3 * MB },
      ];
    };
    const watch = new HubMemoryWatch(
      new Map([["a", launcher]]),
      {
        memoryLimitBytes: 2 * MB,
        rssSampleMs: 5,
        readRss: (pids) => readTreeRssBytes(pids, table, noPss),
      },
      Date.now,
    );
    watch.watch();
    await vi.waitFor(() => expect(launcher.stop).toHaveBeenCalledOnce());
    expect(samples).toBe(2);
    expect(launcher.stop).toHaveBeenCalledWith("exceeded the 2 MB memory limit");
    expect(watch.stops()).toEqual([{ child: launcher, rssBytes: 4 * MB, at: expect.any(Number) }]);
    watch.close();
  });

  it("never stops a child when the process-table command fails", async () => {
    const launcher = child(10);
    let samples = 0;
    const watch = new HubMemoryWatch(
      new Map([["a", launcher]]),
      {
        memoryLimitBytes: 1,
        rssSampleMs: 5,
        readRss: (pids) =>
          readTreeRssBytes(
            pids,
            async () => {
              samples++;
              throw new Error("ps timed out");
            },
            noPss,
          ),
      },
      Date.now,
    );
    watch.watch();
    await vi.waitFor(() => expect(samples).toBeGreaterThanOrEqual(3));
    watch.close();
    expect(launcher.stop).not.toHaveBeenCalled();
    expect(watch.rssOf(10)).toBeNull();
    expect(watch.stops()).toEqual([]);
  });
});
