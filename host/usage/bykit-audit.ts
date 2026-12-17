import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { execFileAsync } from "../../src/shared/lib/processExecution.node";
import type { BykitUsageAudit } from "../../src/shared/model/host-contracts/usage-ledger";
import type { LedgerDb } from "./ledger-schema";
import { readBykitActivity } from "./bykit-activity";

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const mcpTotals = z.object({
  calls: count,
  laterPages: count.optional(),
  matched: count,
  transcriptFull: count,
  transcriptPartial: count,
});
const report = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+(?:-preview\.\d+)?$/),
  generatedAt: count,
  partial: z.boolean(),
  turns: z.array(z.unknown()),
  projects: z.array(
    z.object({
      totals: z.object({
        batches: count,
        matched: count,
        transcriptFull: count.optional(),
        transcriptPartial: count.optional(),
        mcp: mcpTotals.optional(),
        measured: count,
        raw: count,
        printed: count,
      }),
    }),
  ),
});

function addSafe(sum: number, delta: number, message: string) {
  const next = sum + delta;
  if (!Number.isSafeInteger(next)) throw new Error(message);
  return next;
}

// Only aggregate measurements cross the desktop boundary. Never return project names or turn IDs.
export function summarizeBykitAudit(input: unknown): BykitUsageAudit {
  const data = report.parse(input);
  const sampledAt = data.generatedAt * 1000;
  if (!Number.isSafeInteger(sampledAt)) throw new Error("Invalid Bykit timestamp");
  const totals = { batches: 0, matched: 0, measured: 0, raw: 0, printed: 0 };
  const mcp = { calls: 0, matched: 0, transcriptFull: 0, transcriptPartial: 0 };
  let transcriptFull = 0;
  let transcriptPartial = 0;
  let coverageRows = 0;
  let mcpRows = 0;
  for (const { totals: row } of data.projects) {
    if (row.matched > row.batches) throw new Error("Invalid Bykit count");
    const hasRowCoverage = row.transcriptFull !== undefined || row.transcriptPartial !== undefined;
    if (hasRowCoverage) {
      if (row.transcriptFull === undefined || row.transcriptPartial === undefined) {
        throw new Error("Invalid Bykit transcript counts");
      }
      const covered = addSafe(
        row.transcriptFull,
        row.transcriptPartial,
        "Invalid Bykit transcript counts",
      );
      if (covered > row.matched) throw new Error("Invalid Bykit transcript counts");
      coverageRows += 1;
      transcriptFull = addSafe(transcriptFull, row.transcriptFull, "Invalid Bykit total");
      transcriptPartial = addSafe(transcriptPartial, row.transcriptPartial, "Invalid Bykit total");
    }
    if (row.mcp !== undefined) {
      const m = row.mcp;
      if (m.matched > m.calls || (m.laterPages !== undefined && m.laterPages > m.calls)) {
        throw new Error("Invalid Bykit MCP count");
      }
      const mcpCovered = addSafe(
        m.transcriptFull,
        m.transcriptPartial,
        "Invalid Bykit MCP transcript counts",
      );
      if (mcpCovered > m.matched) throw new Error("Invalid Bykit MCP transcript counts");
      if (
        m.calls < row.batches ||
        m.matched < row.matched ||
        m.calls - m.matched < row.batches - row.matched
      ) {
        throw new Error("Invalid Bykit MCP count");
      }
      if (row.transcriptFull !== undefined && row.transcriptPartial !== undefined) {
        if (
          m.transcriptFull < row.transcriptFull ||
          m.transcriptPartial < row.transcriptPartial ||
          m.matched - mcpCovered < row.matched - row.transcriptFull - row.transcriptPartial
        ) {
          throw new Error("Invalid Bykit MCP transcript counts");
        }
      }
      mcpRows += 1;
      mcp.calls = addSafe(mcp.calls, m.calls, "Invalid Bykit total");
      mcp.matched = addSafe(mcp.matched, m.matched, "Invalid Bykit total");
      mcp.transcriptFull = addSafe(mcp.transcriptFull, m.transcriptFull, "Invalid Bykit total");
      mcp.transcriptPartial = addSafe(
        mcp.transcriptPartial,
        m.transcriptPartial,
        "Invalid Bykit total",
      );
    }
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      totals[key] = addSafe(totals[key], row[key], "Invalid Bykit total");
    }
  }
  const hasCoverage = data.projects.length > 0 && coverageRows === data.projects.length;
  const hasMcp = data.projects.length > 0 && mcpRows === data.projects.length;
  return {
    ...totals,
    ...(hasCoverage ? { transcriptFull, transcriptPartial } : {}),
    ...(hasMcp ? { mcp } : {}),
    turns: data.turns.length,
    version: data.version,
    sampledAt,
    partial: data.partial,
  };
}

async function localPin() {
  const base =
    process.platform === "win32"
      ? process.env.LOCALAPPDATA
      : process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  if (!base || !isAbsolute(base)) return null;
  const dir = join(base, "bykit");
  const file = join(dir, "session-audit.sha256");
  try {
    const meta = await lstat(file);
    if (!meta.isFile() || meta.size > 66) return null;
    const pin = (await readFile(file, "utf8")).trim().toLowerCase();
    return /^[0-9a-f]{64}$/.test(pin) ? { dir, pin } : null;
  } catch {
    return null;
  }
}

let pending: Promise<BykitUsageAudit> | undefined;
async function runAudit(dir: string, pin: string) {
  const binary = join(dir, process.platform === "win32" ? "bykit-audit.exe" : "bykit-audit");
  const meta = await lstat(binary);
  if (
    !meta.isFile() ||
    meta.size > 128 * 1024 * 1024 ||
    createHash("sha256")
      .update(await readFile(binary))
      .digest("hex") !== pin
  ) {
    throw new Error("Bykit audit binary unverified");
  }
  const { stdout } = await execFileAsync(binary, ["stats", "--audit", "--json"], {
    cwd: dir,
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    encoding: "utf8",
    lane: "background",
  });
  return summarizeBykitAudit(JSON.parse(stdout));
}

export async function localBykitUsage(thisComputer: boolean, requested: boolean, db?: LedgerDb) {
  if (!thisComputer) return undefined;
  const config = await localPin();
  if (!config) return undefined;
  if (!requested) return { enabled: true as const };
  try {
    pending ??= runAudit(config.dir, config.pin).finally(() => {
      pending = undefined;
    });
    const verified = await pending;
    if (!db) return { enabled: true as const, report: verified };
    // The binary result can be shared, but each Host has a separate ledger.
    const activity = await readBykitActivity(db, Date.now()).catch(() => ({
      rows: [],
      partial: true,
    }));
    return { enabled: true as const, report: { ...verified, activity } };
  } catch {
    return { enabled: true as const, unavailable: true as const };
  }
}
