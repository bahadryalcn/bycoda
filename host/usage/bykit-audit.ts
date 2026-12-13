import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { BykitUsageAudit } from "../../src/shared/model/host-contracts/usage-ledger";

const count = z.number().int().nonnegative();
const report = z.object({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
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
        measured: count,
        raw: count,
        printed: count,
      }),
    }),
  ),
});

// Only aggregate measurements cross the desktop boundary. Never return project names or turn IDs.
export function summarizeBykitAudit(input: unknown): BykitUsageAudit {
  const data = report.parse(input);
  const totals = { batches: 0, matched: 0, measured: 0, raw: 0, printed: 0 };
  let transcriptFull = 0;
  let transcriptPartial = 0;
  let hasCoverage = false;
  for (const { totals: row } of data.projects) {
    if (row.matched > row.batches) throw new Error("Invalid Bykit count");
    if (row.transcriptFull !== undefined || row.transcriptPartial !== undefined) {
      if (
        row.transcriptFull === undefined ||
        row.transcriptPartial === undefined ||
        row.transcriptFull + row.transcriptPartial > row.matched
      ) {
        throw new Error("Invalid Bykit transcript counts");
      }
      hasCoverage = true;
      transcriptFull += row.transcriptFull;
      transcriptPartial += row.transcriptPartial;
    }
    for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      totals[key] += row[key];
      if (!Number.isSafeInteger(totals[key])) throw new Error("Invalid Bykit total");
    }
  }
  return {
    ...totals,
    ...(hasCoverage ? { transcriptFull, transcriptPartial } : {}),
    turns: data.turns.length,
    version: data.version,
    sampledAt: data.generatedAt * 1000,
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
  const { stdout } = await promisify(execFile)(binary, ["stats", "--audit", "--json"], {
    cwd: dir,
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 4 * 1024 * 1024,
    encoding: "utf8",
  });
  return summarizeBykitAudit(JSON.parse(stdout));
}

export async function localBykitUsage(thisComputer: boolean, requested: boolean) {
  if (!thisComputer) return undefined;
  const config = await localPin();
  if (!config) return undefined;
  if (!requested) return { enabled: true as const };
  try {
    pending ??= runAudit(config.dir, config.pin).finally(() => {
      pending = undefined;
    });
    return { enabled: true as const, report: await pending };
  } catch {
    return { enabled: true as const, unavailable: true as const };
  }
}
