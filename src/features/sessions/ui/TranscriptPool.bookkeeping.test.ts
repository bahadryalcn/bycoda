// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { TranscriptPool, TranscriptPoolOutlet, transcriptPoolWeight } from "./TranscriptPool";
import { registerStreamingTextUpdate } from "../model/stableBlocks";
import type { Block } from "../model/session";

function Transcript(_props: { blocks: Block[]; visible?: boolean; parked?: boolean }) {
  return null;
}

function Probe(_props: { visible?: boolean }) {
  return null;
}
const element = () => createElement(Probe, { visible: true });
const statesOf = (pool: TranscriptPool) =>
  [...(pool as unknown as { states: Map<string, unknown> }).states.keys()].sort();

describe("TranscriptPool checkpoint retention", () => {
  it("prunes checkpoints of sessions that are gone and no longer pooled", () => {
    // Limit 0 releases every parked entry at once, so only checkpoints remain.
    const pool = new TranscriptPool(0);
    pool.show("a", document.createElement("div"), element());
    pool.show("b", document.createElement("div"), element());
    pool.park("a", pool.getSnapshot().find((e) => e.id === "a")!.host!);
    pool.park("b", pool.getSnapshot().find((e) => e.id === "b")!.host!);
    expect(pool.getSnapshot()).toHaveLength(0);
    expect(statesOf(pool)).toEqual(["a", "b"]);

    pool.setProtectedIds([], ["a"]);

    expect(statesOf(pool)).toEqual(["a"]);
  });

  it("keeps the checkpoint of a known session after its pooled entry is trimmed", () => {
    const pool = new TranscriptPool(0);
    pool.setProtectedIds([], ["a", "b"]);
    const host = document.createElement("div");
    pool.show("a", host, element());
    pool.park("a", host);
    expect(pool.getSnapshot()).toHaveLength(0);
    expect(statesOf(pool)).toEqual(["a"]);
  });

  it("drops the checkpoint of an unknown session when its entry is trimmed", () => {
    const pool = new TranscriptPool(0);
    pool.setProtectedIds([], ["a"]);
    const host = document.createElement("div");
    pool.show("gone", host, element());
    pool.park("gone", host);
    expect(statesOf(pool)).toEqual([]);
  });

  it("never prunes a checkpoint whose entry is still pooled", () => {
    const pool = new TranscriptPool();
    pool.show("a", document.createElement("div"), element());
    pool.setProtectedIds([], []);
    expect(statesOf(pool)).toEqual(["a"]);
  });
});

describe("weighted transcript parking", () => {
  it("evicts heavy parked transcripts while retaining active panes", () => {
    const pool = new TranscriptPool(12, 2000);
    const heavy = [{ id: "a", role: "assistant", text: "x".repeat(2000) }] as Block[];
    const host = document.createElement("div");
    pool.show("active", host, createElement(Transcript, { blocks: heavy }));
    expect(pool.getSnapshot()).toHaveLength(1);
    const second = document.createElement("div");
    pool.show("heavy", second, createElement(Transcript, { blocks: heavy }));
    pool.park("heavy", second);
    expect(pool.getSnapshot().map((entry) => entry.id)).toEqual(["active"]);
  });
  it("updates the weight of a streamed frame from the previous one, matching a full count", () => {
    let blocks = [
      { id: "u", role: "user", text: "question" },
      { id: "a", role: "assistant", text: "", streaming: true },
    ] as Block[];
    transcriptPoolWeight(blocks);
    for (let frame = 0; frame < 20; frame += 1) {
      const next = [...blocks];
      next[1] = { ...next[1], text: `${next[1].text}word ` };
      registerStreamingTextUpdate(blocks, next, 1);
      const incremental = transcriptPoolWeight(next, blocks);
      expect(incremental).toBe(transcriptPoolWeight([...next]));
      blocks = next;
    }
  });
});

describe("generated image weight", () => {
  it("counts the known image size and any inline preview data", () => {
    const plain = [{ id: "a", role: "assistant", text: "x" }] as Block[];
    const withImage = [
      {
        id: "a",
        role: "assistant",
        text: "x",
        image: { path: "/i.png", name: "i", mimeType: "image/png", size: 3_000_000, data: "abcd" },
      },
    ] as Block[];
    expect(transcriptPoolWeight(withImage) - transcriptPoolWeight(plain)).toBeGreaterThanOrEqual(
      3_000_000,
    );
  });
});

describe("retained tool payload weight", () => {
  it("evicts a parked tool-heavy transcript while preserving its active pane", () => {
    const blocks = [
      {
        id: "tool",
        role: "tool",
        text: "",
        tool: { detail: "x".repeat(20 * 1024 * 1024) },
      },
    ] as Block[];
    const pool = new TranscriptPool();
    const host = document.createElement("div");
    pool.show("tools", host, createElement(Transcript, { blocks }));
    expect(pool.getSnapshot()).toHaveLength(1);
    pool.park("tools", host);
    expect(pool.getSnapshot()).toHaveLength(0);
  });

  it("counts nested preview lines and subagent output without JSON serialization", () => {
    const plain = [{ id: "tool", role: "tool", text: "" }] as Block[];
    const payload = "x".repeat(500_000);
    const blocks = [
      {
        ...plain[0],
        tool: {
          detail: payload,
          output: payload,
          preview: { kind: "read", output: payload, lines: [{ kind: "context", text: payload }] },
        },
      },
    ] as Block[];
    expect(transcriptPoolWeight(blocks) - transcriptPoolWeight(plain)).toBeGreaterThanOrEqual(
      4_000_000,
    );
  });

  it("updates a replaced tool payload even when text is unchanged", () => {
    const before = [{ id: "tool", role: "tool", text: "", tool: { detail: "small" } }] as Block[];
    const after = [{ ...before[0], tool: { detail: "x".repeat(1_000_000) } }] as Block[];
    expect(transcriptPoolWeight(after, before) - transcriptPoolWeight(before)).toBeGreaterThan(
      1_900_000,
    );
  });
});

it("does no retention scans for text-only updates of the same visible owner", () => {
  const pool = new TranscriptPool();
  const host = document.createElement("div");
  let blocks = [{ id: "a", role: "assistant", text: "", streaming: true }] as Block[];
  pool.show("a", host, createElement(Transcript, { blocks }));
  // Observe retention methods without adding production counters.
  const retention = pool as unknown as { trim(): void; expire(): void; schedule(): void };
  const spies = [
    vi.spyOn(retention, "trim"),
    vi.spyOn(retention, "expire"),
    vi.spyOn(retention, "schedule"),
  ];
  const entries = (pool as unknown as { entries: Map<string, unknown> }).entries;
  const enumeration = vi.spyOn(entries, "values");
  const membership = pool.getOutletSnapshot();
  try {
    for (let i = 0; i < 40; i++) {
      const next = [{ ...blocks[0], text: `${blocks[0].text}x` }];
      registerStreamingTextUpdate(blocks, next, 0);
      blocks = next;
      pool.show("a", host, createElement(Transcript, { blocks }));
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(enumeration).not.toHaveBeenCalled();
    expect(pool.getOutletSnapshot()).toBe(membership);
    expect(pool.getSnapshot()[0].element.props.blocks).toBe(blocks);
  } finally {
    for (const spy of [...spies, enumeration]) spy.mockRestore();
  }
});

it("keeps LRU snapshots immutable and only notifies the changed portal", () => {
  const pool = new TranscriptPool(1);
  const hosts = [document.createElement("div"), document.createElement("div")];
  const blocks = [{ id: "a", role: "assistant", text: "" }] as Block[];
  pool.show("a", hosts[0], createElement(Transcript, { blocks }));
  pool.show("b", hosts[1], createElement(Transcript, { blocks }));
  const before = pool.getSnapshot();
  const changed = vi.fn();
  const unchanged = vi.fn();
  const off = [
    pool.getEntryStore("a").subscribe(changed),
    pool.getEntryStore("b").subscribe(unchanged),
  ];
  try {
    pool.show(
      "a",
      hosts[0],
      createElement(Transcript, { blocks: [{ ...blocks[0], text: "new" }] }),
    );
    expect(changed).toHaveBeenCalledTimes(1);
    expect(unchanged).not.toHaveBeenCalled();
    expect(before.map(({ id }) => id)).toEqual(["a", "b"]);
    expect(before[0].element.props.blocks).toBe(blocks);
    expect(pool.getSnapshot().map(({ id }) => id)).toEqual(["b", "a"]);
    pool.park("b", hosts[1]);
    pool.park("a", hosts[0]);
    expect(pool.getSnapshot().map(({ id }) => id)).toEqual(["a"]);
  } finally {
    for (const unsubscribe of off) unsubscribe();
  }
});

it("expires due hidden entries during visible updates even without subscribers", () => {
  vi.useFakeTimers();
  try {
    const pool = new TranscriptPool(12, undefined, 100, 0);
    const hosts = [document.createElement("div"), document.createElement("div")];
    const blocks = [] as Block[];
    pool.show("hidden", hosts[0], createElement(Transcript, { blocks }));
    pool.show("hidden", hosts[0], createElement(Transcript, { blocks, visible: false }));
    pool.show("visible", hosts[1], createElement(Transcript, { blocks }));
    vi.advanceTimersByTime(100);
    pool.show("visible", hosts[1], createElement(Transcript, { blocks: [...blocks] }));
    expect(pool.getSnapshot().find(({ id }) => id === "hidden")?.mounted).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("restores entry notifications after an unsubscribe/resubscribe cycle", () => {
  const pool = new TranscriptPool();
  const host = document.createElement("div");
  const blocks = [] as Block[];
  pool.show("a", host, createElement(Transcript, { blocks }));
  const store = pool.getEntryStore("a");
  const listener = vi.fn();
  store.subscribe(listener)();
  const unsubscribe = store.subscribe(listener);
  try {
    pool.show("a", host, createElement(Transcript, { blocks: [...blocks] }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(pool.getEntryStore("a").read()).toBe(store.read());
  } finally {
    unsubscribe();
  }
});

it("only retains entry listeners while subscribed and reads stable entry snapshots", () => {
  const pool = new TranscriptPool();
  const hosts = [document.createElement("div"), document.createElement("div")];
  const blocks = [] as Block[];
  pool.show("a", hosts[0], createElement(Transcript, { blocks }));
  pool.show("b", hosts[1], createElement(Transcript, { blocks }));
  const stores = (pool as unknown as { entryStores: Map<string, unknown> }).entryStores;
  const store = pool.getEntryStore("a");
  const before = store.read();
  expect(stores.size).toBe(0);
  expect(store.read()).toBe(before);
  const listener = vi.fn();
  const unsubscribe = store.subscribe(listener);
  const second = vi.fn();
  const unsubscribeSecond = pool.getEntryStore("a").subscribe(second);
  expect(stores.size).toBe(1);
  unsubscribeSecond();
  expect(stores.size).toBe(1);
  try {
    pool.show("b", hosts[1], createElement(Transcript, { blocks: [...blocks] }));
    expect(listener).not.toHaveBeenCalled();
    expect(store.read()).toBe(before);
    pool.show("a", hosts[0], createElement(Transcript, { blocks: [...blocks] }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
    expect(store.read()).not.toBe(before);
    expect(store.read()).toBe(store.read());
  } finally {
    unsubscribe();
  }
  expect(stores.size).toBe(0);
  expect(store.read()).toBe(pool.getSnapshot().find(({ id }) => id === "a"));
});

it("keeps portal subscription callbacks stable across updates without the compiler", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const pool = new TranscriptPool();
  const host = document.createElement("div");
  const root = createRoot(document.createElement("div"));
  const blocks = [] as Block[];
  pool.show("a", host, createElement(Transcript, { blocks }));
  const getEntryStore = pool.getEntryStore.bind(pool);
  const subscribe = vi.fn(getEntryStore("a").subscribe);
  const accessor = vi.spyOn(pool, "getEntryStore").mockImplementation((id) => ({
    ...getEntryStore(id),
    subscribe,
  }));
  try {
    act(() => root.render(createElement(TranscriptPoolOutlet, { pool })));
    for (let i = 0; i < 3; i++)
      act(() => pool.show("a", host, createElement(Transcript, { blocks: [...blocks] })));
    expect(accessor).toHaveBeenCalledTimes(1);
    expect(subscribe).toHaveBeenCalledTimes(1);
    const replacement = new TranscriptPool();
    replacement.show("a", host, createElement(Transcript, { blocks }));
    act(() => root.render(createElement(TranscriptPoolOutlet, { pool: replacement })));
    const stores = (pool as unknown as { entryStores: Map<string, unknown> }).entryStores;
    expect(stores.size).toBe(0);
  } finally {
    act(() => root.unmount());
    accessor.mockRestore();
    vi.unstubAllGlobals();
  }
});
