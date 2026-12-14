import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Block } from "../../sessions";
import { applyStreamSync, type HostSession } from "./protocol";
import { RemoteSessionStream } from "./remoteSessionStream";
import { streamingBlockUpdate } from "../../sessions/public/stableBlocks";

const prompt: Block = { id: "prompt", role: "user", text: "Check the answer" };
const reply: Block = { id: "reply", role: "assistant", text: "A", streaming: true };
const initial: HostSession = {
  projectId: "project",
  sourceEpoch: "source",
  authorityGeneration: 1,
  runId: "run",
  status: "running",
  revision: 1,
  updatedAt: 1,
  session: {
    id: "host-session",
    cwd: "/repo",
    title: "Work",
    harness: "codex",
    model: "default",
    modelSettings: {},
    runtimeMode: "supervised",
    blocks: [prompt, reply],
  },
};

let frames: Map<number, FrameRequestCallback>;

beforeEach(() => {
  frames = new Map();
  let id = 0;
  vi.stubGlobal("requestAnimationFrame", (paint: FrameRequestCallback) => {
    frames.set(++id, paint);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => vi.unstubAllGlobals());

function textDelta(stream: RemoteSessionStream, base: number, text: string) {
  const { session, ...value } = initial;
  const { blocks: _blocks, ...metadata } = session;
  const changed = [{ ...reply, text }];
  const next = applyStreamSync(stream.current, {
    kind: "delta",
    base,
    value: { ...value, revision: base + 1, updatedAt: base + 1, session: metadata },
    blockIds: [prompt.id, reply.id],
    blocks: changed,
  });
  return { next, changed };
}

it("applies every delta in revision order and publishes only the latest text to the transcript", () => {
  const stream = new RemoteSessionStream(initial);
  const publish = vi.fn(() => true);
  const paneChanged = vi.fn();
  const transcriptChanged = vi.fn();
  stream.subscribePane(paneChanged);
  stream.transcript.subscribe(transcriptChanged);
  const projected = [reply, { ...prompt, id: "optimistic", draft: true }];

  const first = textDelta(stream, 1, "AB");
  stream.stage(first.next, first.changed, publish);
  const second = textDelta(stream, 2, "ABC");
  stream.stage(second.next, second.changed, publish);

  expect(stream.current).toBe(second.next);
  expect(frames.size).toBe(1);
  expect(publish).not.toHaveBeenCalled();
  expect(transcriptChanged).not.toHaveBeenCalled();
  frames.values().next().value!(0);

  expect(publish).toHaveBeenCalledExactlyOnceWith(second.next);
  expect(transcriptChanged).toHaveBeenCalledTimes(1);
  expect(paneChanged).not.toHaveBeenCalled();
  expect(stream.getPane()).toBe(initial);
  expect(stream.actionSnapshot(initial)).toBe(second.next);
  const blocks = stream.transcript.getSnapshot()(projected);
  expect(blocks).toEqual([second.changed[0], projected[1]]);
  expect(blocks[1]).toBe(projected[1]);
});

it("keeps one projected array per input and records the streamed block's lineage", () => {
  const stream = new RemoteSessionStream(initial);
  const publish = vi.fn(() => true);
  const pane = initial.session.blocks;
  const first = textDelta(stream, 1, "AB");
  stream.stage(first.next, first.changed, publish);
  frames.values().next().value!(0);
  const one = stream.transcript.getSnapshot()(pane);
  expect(stream.transcript.getSnapshot()(pane)).toBe(one);
  expect(streamingBlockUpdate(pane, one)).toEqual({ index: 1, kind: "text" });
  const second = textDelta(stream, 2, "ABC");
  stream.stage(second.next, second.changed, publish);
  [...frames.values()].at(-1)!(0);
  const two = stream.transcript.getSnapshot()(pane);
  expect(two[1].text).toBe("ABC");
  expect(streamingBlockUpdate(one, two)).toEqual({ index: 1, kind: "text" });
});

it("reuses the immutable Host array for a direct view and resets lineage after a reversion", () => {
  const stream = new RemoteSessionStream(initial);
  const pane = initial.session.blocks;
  const first = textDelta(stream, 1, "AB").next;
  stream.commit(first);
  expect(stream.transcript.getSnapshot()(pane)).toBe(first.session.blocks);
  stream.commit({ ...initial, revision: 3 });
  expect(stream.transcript.getSnapshot()(pane)).toBe(pane);
  const next = textDelta(stream, 3, "AC").next;
  stream.commit(next);
  expect(streamingBlockUpdate(pane, stream.transcript.getSnapshot()(pane))).toEqual({
    index: 1,
    kind: "text",
  });
});

it("updates every occurrence in a custom view and restores a previously changed block", () => {
  const other = { ...reply, id: "other" };
  const snapshot = (a: Block, b: Block) => ({
    ...initial,
    session: { ...initial.session, blocks: [prompt, a, b] },
  });
  const stream = new RemoteSessionStream(snapshot(reply, other));
  const view = [other, reply, reply];
  const changed = { ...reply, text: "AB" };
  stream.commit(snapshot(changed, other));
  const one = stream.transcript.getSnapshot()(view);
  expect(one).toEqual([other, changed, changed]);
  expect(streamingBlockUpdate(view, one)).toBeUndefined();
  const changedOther = { ...other, text: "BCD" };
  stream.commit(snapshot(reply, changedOther));
  const two = stream.transcript.getSnapshot()(view);
  expect(two).toEqual([changedOther, reply, reply]);
  expect(streamingBlockUpdate(one, two)).toBeUndefined();
});

it("publishes a staged revision when a local update replaces its snapshot", () => {
  const stream = new RemoteSessionStream(initial);
  const publish = vi.fn(() => true);
  const { next, changed } = textDelta(stream, 1, "AB");
  stream.stage(next, changed, publish);

  const replacement = { ...next, session: { ...next.session, title: "Local update" } };
  stream.replace(replacement);
  stream.flush();

  expect(publish).toHaveBeenCalledExactlyOnceWith(next);
  expect(stream.current).toBe(replacement);
  expect(stream.getPane()).toBe(replacement);
  expect(frames.size).toBe(0);
});

it.each(["turn end", "provider error", "transport error"] as const)(
  "flushes the latest accepted revision immediately on %s",
  (event) => {
    const stream = new RemoteSessionStream(initial);
    const publish = vi.fn(() => true);
    const text = textDelta(stream, 1, "AB");
    stream.stage(text.next, text.changed, publish);
    const terminal: Block =
      event === "provider error"
        ? { id: "error", role: "system", notice: "error", text: "Provider failed" }
        : { ...reply, text: "ABC", streaming: false };
    const end: HostSession = {
      ...text.next,
      status: event === "turn end" ? "idle" : "running",
      revision: 3,
      session: { ...initial.session, blocks: [prompt, terminal] },
    };

    if (event === "transport error") stream.flush();
    else stream.stage(end, [terminal], publish);

    expect(frames.size).toBe(0);
    expect(publish).toHaveBeenCalledExactlyOnceWith(event === "transport error" ? text.next : end);
    expect(stream.getPane()).toBe(event === "transport error" ? initial : end);
  },
);

it("fences controls during a structural update and drops a queued paint on owner reset", () => {
  const stream = new RemoteSessionStream(initial);
  const publish = vi.fn(() => true);
  const next = textDelta(stream, 1, "AB");
  const structural: HostSession = {
    ...next.next,
    session: { ...next.next.session, title: "Changed" },
  };
  stream.stage(structural, next.changed, publish);
  expect(stream.actionSnapshot(initial)).toBeUndefined();
  frames.values().next().value!(0);
  expect(stream.getPane()).toBe(structural);

  stream.stage({ ...structural, revision: 3 }, [], publish);
  stream.invalidate();
  expect(frames.size).toBe(0);
  expect(stream.current).toBeUndefined();
  expect(stream.getPane()).toBe(structural);
  expect(stream.actionSnapshot(structural)).toBeUndefined();
  expect(publish).toHaveBeenCalledTimes(1);
});
