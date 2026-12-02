import { expect, it } from "vitest";
import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Session } from "../../src/features/sessions/model/session";
import {
  applyDeltaBurst,
  drainPendingEvents,
  plainDeltaRun,
  recordLiveEvent,
  type DeltaItem,
  type PendingEvent,
} from "./event-batch";
import type { LiveBatch } from "../sessions/live-batch-recovery";

const session = {
  id: "s",
  cwd: "/tmp",
  harness: "codex",
  model: "codex:test",
  modelSettings: {},
  runtimeMode: "supervised",
  title: "t",
  busy: true,
  blocks: [{ id: "u", role: "user", text: "hi" }],
} as unknown as Session;

const delta = (text: string, type: "message.delta" | "reasoning.delta" = "message.delta") =>
  ({ runId: "r", observedAt: 1, event: { type, text } }) as DeltaItem;

it("matches sequential apply for a burst of deltas", () => {
  const items = [
    delta("a"),
    delta("b"),
    delta("r1", "reasoning.delta"),
    delta("c"),
    delta(""),
    delta("d"),
  ];
  const sequential = items.reduce(
    (value, item) => applyHarnessEvent(value, item.event as HarnessEvent),
    session,
  );
  const burst = applyDeltaBurst(session, items);
  expect(burst.session.blocks.map(({ role, text }) => ({ role, text }))).toEqual(
    sequential.blocks.map(({ role, text }) => ({ role, text })),
  );
  expect(burst.events).toHaveLength(items.length);
});

it("copies the transcript once per burst", () => {
  const slice = Array.prototype.slice;
  let copies = 0;
  const blocks = session.blocks.slice();
  blocks.slice = function (this: unknown[], ...args: [number?, number?]) {
    copies++;
    return slice.apply(this, args);
  } as typeof blocks.slice;
  const items = Array.from({ length: 50 }, (_, index) => delta(`t${index}`));
  const burst = applyDeltaBurst({ ...session, blocks }, items);
  expect(copies).toBeLessThanOrEqual(2);
  expect(burst.session.blocks.at(-1)?.text).toBe(items.map((i) => i.event.text).join(""));
});

it("keeps run boundaries and non-delta events out of a delta run", () => {
  const other = { ...delta("x"), runId: "other" };
  const tool = {
    runId: "r",
    observedAt: 1,
    event: { type: "message.completed" },
  } as never;
  expect(plainDeltaRun([delta("a"), delta("b"), other], 0)).toBe(2);
  expect(plainDeltaRun([delta("a"), tool, delta("b")], 0)).toBe(1);
});

type ToolUpdate = Extract<HarnessEvent, { type: "tool.updated" }>;
const output = (detail: string, patch: Partial<ToolUpdate> = {}): ToolUpdate => ({
  type: "tool.updated",
  callId: "call",
  kind: "execute",
  status: "in_progress",
  detail,
  ...patch,
});
const pending = (event: HarnessEvent, patch: Partial<PendingEvent> = {}): PendingEvent => ({
  runId: "r",
  observedAt: 1,
  event,
  ...patch,
});

async function drained(items: PendingEvent[]): Promise<HarnessEvent[]> {
  const applied: HarnessEvent[] = [];
  await drainPendingEvents(items, {
    live: () => ({ value: { runId: "r", status: "running" } }) as unknown as LiveBatch,
    assertAuthority: async () => undefined,
    applyOne: async (item) => void applied.push(item.event),
    recorded: () => undefined,
  });
  return applied;
}

it("applies only the newest of consecutive output updates of one command", async () => {
  const hooks: string[] = [];
  const before = (name: string) => async () => void hooks.push(name);
  const applied = await drained([
    pending(output("a"), { before: before("first") }),
    pending(output("ab"), { before: before("second") }),
    pending(output("abc")),
    pending(output("x", { callId: "other" })),
    pending(output("abcd")),
    pending(output("done", { status: "completed" })),
  ]);
  expect(applied.map((event) => (event as ToolUpdate).detail)).toEqual([
    "abc",
    "x",
    "abcd",
    "done",
  ]);
  // A skipped update's hook still runs.
  expect(hooks).toEqual(["first", "second"]);
});

it("keeps output updates of another run apart", async () => {
  const applied = await drained([pending(output("a")), pending(output("ab"), { runId: "other" })]);
  expect(applied.map((event) => (event as ToolUpdate).detail)).toEqual(["a"]);
});

it("writes one output update per batch for a streaming command", () => {
  const events: HarnessEvent[] = [];
  const started: HarnessEvent = { type: "tool.started", callId: "call", title: "Run" };
  for (const event of [started, output("a"), output("ab"), output("abc")])
    recordLiveEvent(events, event);
  expect(events).toEqual([started, output("abc")]);
  recordLiveEvent(events, output("x", { callId: "other" }));
  recordLiveEvent(events, output("abcd"));
  recordLiveEvent(events, output("done", { status: "completed" }));
  expect(events.slice(1).map((event) => (event as ToolUpdate).detail)).toEqual([
    "abc",
    "x",
    "abcd",
    "done",
  ]);
});
