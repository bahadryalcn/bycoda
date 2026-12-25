import { expect, it } from "vitest";
import { bywireCall } from "../http/bywire";
import { executePlan, type PlanSource } from "./execution-plan";

const rows = Array.from({ length: 30 }, (_, i) => ({ id: "r" + i, active: i % 3 === 0 }));

async function run(code: string, fail?: string) {
  let running = 0;
  let peak = 0;
  const asked: string[] = [];
  const data = await executePlan(
    bywireCall({ reads: { list: "s/list", get: "s/get" }, code }).input,
    async () => ({}),
    async (source: PlanSource) => {
      const id = source.arguments.id as string | undefined;
      if (id) asked.push(id);
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => setImmediate(resolve));
      running--;
      return {
        text: JSON.stringify(id ? { id, size: Number(id.slice(1)) } : rows),
        isError: id !== undefined && id === fail,
        truncated: false,
        omittedParts: 0,
      };
    },
  );
  return { data, asked, peak };
}

it("overlaps one read per row and asks for every row once", async () => {
  const { data, asked, peak } = await run(
    "m=>m.list().map(r=>m.get({id:r.id})[0]).reduce((s,r)=>s+r.size,0)",
  );
  expect(data.rows).toEqual([{ value: 435 }]);
  expect(peak).toBeGreaterThan(1);
  expect(peak).toBeLessThanOrEqual(9);
  expect(asked.toSorted()).toEqual(rows.map(({ id }) => id).toSorted());
  expect(data).toMatchObject({ readRows: { list: 30, get: 30 } });
});

it("follows a filtered loop without reading the rows it skips", async () => {
  const filtered = await run("m=>m.list().filter(r=>r.active).map(r=>m.get({id:r.id})[0]).length");
  expect(filtered.data.rows).toEqual([{ value: 10 }]);
  expect(filtered.asked).toHaveLength(10);
  expect(filtered.peak).toBeGreaterThan(1);
  // No field explains this filter, so nothing is guessed.
  const odd = await run("m=>m.list().filter((r,i)=>i%7===2).map(r=>m.get({id:r.id})[0]).length");
  expect(odd.data.rows).toEqual([{ value: 4 }]);
  expect(odd.asked).toHaveLength(4);
});

it("ignores a failed guess", async () => {
  // The loop stops after three rows. A later row that fails was only a guess.
  const early = await run("m=>m.list().slice(0,3).map(r=>m.get({id:r.id})[0]).length", "r5");
  expect(early.data.rows).toEqual([{ value: 3 }]);
  expect(early.data).toMatchObject({ readRows: { list: 30, get: 3 } });
  await expect(run("m=>m.list().map(r=>m.get({id:r.id})[0]).length", "r5")).rejects.toThrow(
    "MCP read failed",
  );
});
