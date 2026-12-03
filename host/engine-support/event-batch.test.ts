import { expect, it } from "vitest";
import { applyHarnessEvent } from "../../src/integrations/harness/core/apply";
import type { HarnessEvent } from "../../src/integrations/harness/core/types";
import type { Session } from "../../src/features/sessions/model/session";
import {
  applyDeltaBurst,
  drainPendingEvents,
  isLiveToolOutput,
  plainDeltaRun,
  trackToolBaseline,
  type DeltaItem,
  type PendingEvent,
} from "./event-batch";
import type { LiveBatch } from "../sessions/live-batch-recovery";
import { previewFromTool as claudePreviewFromTool } from "../../src/integrations/harness/providers/claude/claudeProtocol";
import { eventsFromAcpUpdate } from "../../src/integrations/harness/providers/antigravity/antigravityProtocol";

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

it("classifies only output updates of a running call as live output", () => {
  const live = { value: {}, events: [] } as unknown as LiveBatch;
  const started: HarnessEvent = {
    type: "tool.started",
    callId: "call",
    title: "Run",
    kind: "execute",
    status: "in_progress",
  };
  // Nothing is known about a call before it started.
  expect(isLiveToolOutput(live, output("a"))).toBe(false);
  trackToolBaseline(live, started);
  // Fields an update leaves out keep their value; output alone is live.
  expect(isLiveToolOutput(live, output("a"))).toBe(true);
  expect(isLiveToolOutput(live, output("ab", { title: "Run" }))).toBe(true);
  expect(isLiveToolOutput(live, output("a", { callId: "other" }))).toBe(false);
  expect(isLiveToolOutput(live, output("a", { title: "Run tests" }))).toBe(false);
  expect(isLiveToolOutput(live, output("a", { status: "waiting" }))).toBe(false);
  expect(isLiveToolOutput(live, output("a", { paths: ["x"] }))).toBe(false);
  expect(isLiveToolOutput(live, output("done", { status: "completed" }))).toBe(false);
  expect(isLiveToolOutput(live, { ...output("a"), detail: undefined })).toBe(false);
  // A persisted change of the call's fields becomes the new baseline.
  trackToolBaseline(live, output("a", { title: "Run tests" }));
  expect(isLiveToolOutput(live, output("ab"))).toBe(true);
  expect(live.toolBaselines?.get("call")).not.toHaveProperty("detail");
  // The call's end releases it.
  trackToolBaseline(live, output("done", { status: "failed" }));
  expect(live.toolBaselines?.size).toBe(0);
  expect(isLiveToolOutput(live, output("late"))).toBe(false);
});

// As Claude's background command watcher polls its output file: no detail, and a new
// preview object on every poll whose only changing field is `output`.
const bashInput = { command: "tail -f logs/build.log", description: "Follow the build" };
const polled = (text: string, patch: Partial<NonNullable<ToolUpdate["preview"]>> = {}) =>
  ({
    type: "tool.updated",
    callId: "bg",
    preview: {
      ...claudePreviewFromTool("Bash", bashInput)!,
      kind: "shell",
      output: text,
      ...patch,
    },
  }) as ToolUpdate;

it("classifies a polled command's output carried in its preview as live output", () => {
  const live = { value: {}, events: [] } as unknown as LiveBatch;
  const started = { ...claudePreviewFromTool("Bash", bashInput)!, kind: "shell" as const };
  // A real command preview: more than the output to compare.
  expect(started).toMatchObject({ path: "logs/build.log", inspection: expect.anything() });
  trackToolBaseline(live, {
    type: "tool.started",
    callId: "bg",
    title: "tail -f logs/build.log",
    kind: "execute",
    status: "in_progress",
    background: true,
    preview: started,
  });
  expect(isLiveToolOutput(live, polled("line 1"))).toBe(true);
  expect(isLiveToolOutput(live, polled("line 1\nline 2"))).toBe(true);
  // A persisted preview change becomes the baseline, without its output.
  trackToolBaseline(live, polled("line 1", { path: "logs/other.log" }));
  expect(live.toolBaselines?.get("bg")?.preview).not.toHaveProperty("output");
  expect(isLiveToolOutput(live, polled("line 2", { path: "logs/other.log" }))).toBe(true);
  // Any other preview change is persisted, alone or together with new output.
  expect(isLiveToolOutput(live, polled("line 2"))).toBe(false);
  expect(isLiveToolOutput(live, polled("line 2", { path: "logs/other.log", fileName: "x" }))).toBe(
    false,
  );
  expect(isLiveToolOutput(live, polled("line 2", { path: "logs/other.log", kind: "read" }))).toBe(
    false,
  );
  expect(
    isLiveToolOutput(live, {
      ...polled("line 2", { path: "logs/other.log" }),
      status: "waiting",
    }),
  ).toBe(false);
  // An update without output is not live output either.
  expect(isLiveToolOutput(live, polled("", { path: "logs/other.log" }))).toBe(false);
});

it("classifies output in detail beside a rebuilt, equal preview as live output", () => {
  // As an ACP provider (Antigravity) reports a running command: each update rebuilds the
  // preview from the tool call and carries the output so far in its content.
  const update = (text: string, command = "tail -f logs/build.log") =>
    eventsFromAcpUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "acp",
      kind: "execute",
      status: "in_progress",
      title: command,
      rawInput: { command },
      content: [{ type: "content", content: { type: "text", text } }],
    })[0];
  const live = { value: {}, events: [] } as unknown as LiveBatch;
  const first = update("a");
  trackToolBaseline(live, first);
  const second = update("ab");
  expect(second.type === "tool.updated" && second.detail).toBe("ab");
  const previews = [first, second].map((event) =>
    event.type === "tool.updated" ? event.preview : undefined,
  );
  expect(previews[1]).toMatchObject({ kind: "shell", path: "logs/build.log" });
  expect(previews[1]).not.toBe(previews[0]);
  expect(isLiveToolOutput(live, second)).toBe(true);
  expect(isLiveToolOutput(live, update("abc", "tail -f logs/other.log"))).toBe(false);
});
