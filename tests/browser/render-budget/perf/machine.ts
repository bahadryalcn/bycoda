import { createHash } from "node:crypto";
import os from "node:os";

// The plan's machine check: how much of the machine other programs use, and how long a fixed CPU loop
// takes (sha256 over 200 MB). It runs before and after each scenario. A run is invalid when other CPU use
// exceeds 10 % of the machine or moves by more than 5 points, or when the loop time moves by more than 7 %.
// The short form (smoke) samples 1.5 s and hashes 20 MB; its results are marked smoke and are not comparable.

export type MachineSample = {
  form: "full" | "short";
  otherCpuPercent: number;
  loopMs: number;
  loopMegabytes: number;
  sampledMs: number;
  at: string;
};
export type MachineVerdict = {
  valid: boolean;
  reasons: string[];
  before: MachineSample;
  after: MachineSample;
  form: "full" | "short";
  loopChangePercent: number;
  otherCpuMovePoints: number;
};

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** CPU use of the whole machine over a window, with this process idle: that is other programs' use. */
async function otherCpu(ms: number): Promise<number> {
  const first = cpuTimes();
  await sleep(ms);
  const second = cpuTimes();
  const total = second.total - first.total;
  return total > 0 ? (100 * (total - (second.idle - first.idle))) / total : 0;
}

function loop(megabytes: number): number {
  const chunk = Buffer.alloc(1024 * 1024, 7);
  const hash = createHash("sha256");
  const started = performance.now();
  for (let index = 0; index < megabytes; index++) hash.update(chunk);
  hash.digest("hex");
  return performance.now() - started;
}

export async function sampleMachine(short: boolean): Promise<MachineSample> {
  const sampledMs = short ? 1500 : 15_000;
  const loopMegabytes = short ? 20 : 200;
  const otherCpuPercent = await otherCpu(sampledMs);
  const loopMs = loop(loopMegabytes);
  return {
    form: short ? "short" : "full",
    otherCpuPercent,
    loopMs,
    loopMegabytes,
    sampledMs,
    at: new Date().toISOString(),
  };
}

export function judge(before: MachineSample, after: MachineSample): MachineVerdict {
  const reasons: string[] = [];
  const move = Math.abs(after.otherCpuPercent - before.otherCpuPercent);
  const loopChange = before.loopMs > 0 ? (100 * (after.loopMs - before.loopMs)) / before.loopMs : 0;
  for (const [name, sample] of [
    ["before", before],
    ["after", after],
  ] as const)
    if (sample.otherCpuPercent > 10)
      reasons.push(`other CPU use ${sample.otherCpuPercent.toFixed(1)} % ${name} (limit 10 %)`);
  if (move > 5) reasons.push(`other CPU use moved ${move.toFixed(1)} points (limit 5)`);
  if (Math.abs(loopChange) > 7)
    reasons.push(`CPU loop time moved ${loopChange.toFixed(1)} % (limit 7 %)`);
  return {
    valid: reasons.length === 0,
    reasons,
    before,
    after,
    form: before.form,
    loopChangePercent: loopChange,
    otherCpuMovePoints: move,
  };
}
