import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatExternalMcpResult } from "../../conversation/conversation-external-mcp-tools";
import { BywireReuse } from "./bywire-reuse";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

type Input = { program: { requestId: string; code: string } };
let nextId = 0;
const query = (code: string, tool = "list") => ({
  program: { reads: { list: { tool } }, code, requestId: `id${++nextId}` },
});

/** Runs queries against a source that takes `ms`, and records the request ID of each. */
function setup(ms: number) {
  const reuse = new BywireReuse();
  const ids: string[] = [];
  const run = async (input: Input, caller = "a") => {
    return (await reuse.run(caller, input, async (given) => {
      ids.push((given as Input).program.requestId);
      vi.advanceTimersByTime(ms);
      return formatExternalMcpResult({ untrusted: true, data: { rows: [] } });
    })) as { structuredContent: { data: { notes?: string[] } }; content: { text: string }[] };
  };
  return { reuse, ids, run };
}

it("continues a slow read for other code, and says so in both forms of the reply", async () => {
  const { ids, run } = setup(5_000);
  const first = query("a");
  await run(first);
  const refined = await run(query("b"));
  expect(ids).toEqual([first.program.requestId, first.program.requestId]);
  expect(refined.structuredContent.data.notes?.[0]).toContain("5 s ago");
  expect(JSON.parse(refined.content[0].text)).toEqual(refined.structuredContent);
});

it("reads again for the same query, another caller, other reads, a write and old rows", async () => {
  const { reuse, ids, run } = setup(5_000);
  await run(query("a"));
  await run(query("b"), "other");
  await run(query("a"));
  await run(query("a", "issues"));
  reuse.forget("a");
  await run(query("b", "issues"));
  vi.advanceTimersByTime(60_000);
  await run(query("c", "issues"));
  expect(new Set(ids).size).toBe(6);
});

it("does not hold rows of a quick read", async () => {
  const { ids, run } = setup(500);
  await run(query("a"));
  await run(query("b"));
  expect(new Set(ids).size).toBe(2);
});

it("keeps the pages of a failed query for the corrected one", async () => {
  const reuse = new BywireReuse();
  const ids: string[] = [];
  const attempt = (input: Input, fail: boolean) =>
    reuse.run("a", input, async (given) => {
      ids.push((given as Input).program.requestId);
      vi.advanceTimersByTime(5_000);
      if (fail) throw new Error("x is undefined");
      return {};
    });
  await expect(attempt(query("a"), true)).rejects.toThrow("x is undefined");
  await attempt(query("b"), false);
  expect(ids[1]).toBe(ids[0]);
});

it("reads under a new request ID when the connection changed meanwhile", async () => {
  const reuse = new BywireReuse();
  const ids: string[] = [];
  const first = query("a");
  const execute = async (given: Record<string, unknown>) => {
    const { requestId } = (given as Input).program;
    if (ids.includes(requestId))
      throw new Error("requestId was already used for a different call.");
    ids.push(requestId);
    vi.advanceTimersByTime(5_000);
    return {};
  };
  await reuse.run("a", first, execute);
  const second = query("b");
  await reuse.run("a", second, execute);
  expect(ids).toEqual([first.program.requestId, second.program.requestId]);
});
