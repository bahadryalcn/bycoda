import { afterEach, expect, it, vi } from "vitest";
import { clearCostCache, readUsageCost } from "./cost-read";

afterEach(() => {
  clearCostCache();
  vi.unstubAllGlobals();
});

it("shares a running scan and keeps its report for a minute after the scan finished", async () => {
  // Pricing falls back to the built-in table; nothing leaves the test.
  vi.stubGlobal("fetch", async () => {
    throw new Error("offline");
  });
  let clock = 0;
  let scans = 0;
  let finishScan: () => void = () => undefined;
  const deps = {
    environmentId: "host",
    now: () => clock,
    roots: async () => {
      scans++;
      if (scans === 1) await new Promise<void>((resolve) => (finishScan = resolve));
      return { claude: [], codex: [] };
    },
  };
  const params = { days: 7, utcOffsetMinutes: 0 };
  const first = readUsageCost(deps, params);
  // A long cold scan: a second request while it runs waits for the same report.
  clock = 70_000;
  const shared = readUsageCost(deps, params);
  clock = 100_000;
  await new Promise((resolve) => setTimeout(resolve, 0));
  finishScan();
  expect(await shared).toEqual(await first);
  expect(scans).toBe(1);
  // Timed from completion (100 s), not from the start (0 s): still fresh 30 s later.
  clock = 130_000;
  await readUsageCost(deps, params);
  expect(scans).toBe(1);
  clock = 170_000;
  await readUsageCost(deps, params);
  expect(scans).toBe(2);
});
