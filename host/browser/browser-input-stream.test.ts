import { expect, it, vi } from "vitest";
import { applyBrowserInput, browserInputLane } from "./browser-input";

const message = (seq: number, input: Record<string, unknown>, extra = {}) =>
  JSON.stringify({ type: "input", seq, leaseId: "lease", documentId: "doc", input, ...extra });
const move = (x: number) => ({ kind: "pointer", action: "move", x, y: 1 });

function harness(apply: (params: Record<string, unknown>) => Promise<unknown>) {
  const sent: Record<string, unknown>[] = [];
  const applied: Record<string, unknown>[] = [];
  const lane = browserInputLane({
    apply: async (params) => {
      const rest = { ...params };
      delete rest.onCursor;
      applied.push(rest);
      return apply(params);
    },
    authorized: async () => true,
    send: (value) => sent.push(value),
  });
  return { lane, sent, applied };
}

it("applies input in order and merges the moves and scrolls that wait behind a slow one", async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => (release = resolve));
  let first = true;
  const { lane, sent, applied } = harness(async () => {
    if (first) {
      first = false;
      await slow;
    }
  });
  lane.push(message(1, { kind: "click", x: 1, y: 1 }));
  lane.push(message(2, move(2)));
  lane.push(message(3, move(3)));
  lane.push(message(4, { kind: "scroll", x: 0, y: 1500 }));
  lane.push(message(5, { kind: "scroll", x: 5, y: 900 }));
  lane.push(message(6, move(6)));
  release();
  await vi.waitFor(() => expect(applied).toHaveLength(4));
  expect(applied.map(({ kind, x, y }) => [kind, x, y])).toEqual([
    ["click", 1, 1],
    ["pointer", 3, 1],
    ["scroll", 5, 2000],
    ["pointer", 6, 1],
  ]);
  expect(sent).toEqual([]);
});

it("lets a message choose neither the browser, the files nor an element", async () => {
  const { lane, applied } = harness(async () => {});
  lane.push(
    message(1, {
      kind: "key",
      key: "Enter",
      projectId: "other",
      ownerPresentationScope: "x",
      uploadRoot: "/",
      ref: "e1",
      leaseId: "other",
    }),
  );
  await vi.waitFor(() => expect(applied).toHaveLength(1));
  expect(applied[0]).toEqual({ kind: "key", key: "Enter", leaseId: "lease", documentId: "doc" });
  expect(lane.push("not json")).toBe(false);
  expect(lane.push(JSON.stringify({ type: "input", seq: 1, input: {} }))).toBe(false);
});

it("drops the input behind a refusal but still releases a pressed button", async () => {
  let refuse = false;
  const { lane, sent, applied } = harness(async (params) => {
    if (refuse && params.kind === "text")
      throw new Error("Browser document changed. Refresh before interacting.");
  });
  refuse = true;
  lane.push(message(1, { kind: "text", text: "a" }));
  lane.push(message(2, { kind: "text", text: "b" }));
  lane.push(message(3, { kind: "pointer", action: "up", x: 1, y: 1 }));
  await vi.waitFor(() => expect(applied).toHaveLength(2));
  expect(applied[1]).toMatchObject({ kind: "pointer", action: "up" });
  expect(sent).toEqual([
    {
      type: "inputFailed",
      seq: 1,
      message: "Browser document changed. Refresh before interacting.",
    },
  ]);
});

it("waits out a busy page and reports a dialog", async () => {
  let busy = 2;
  const { lane, sent, applied } = harness(async () => {
    if (busy-- > 0) throw Object.assign(new Error("busy"), { code: "BROWSER_BUSY" });
    return { dialog: { id: "d" } };
  });
  lane.push(message(7, { kind: "click", x: 1, y: 1 }));
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  expect(applied).toHaveLength(3);
  expect(sent[0]).toEqual({ type: "inputFailed", seq: 7, message: "BROWSER_DIALOG_PENDING" });
});

it("releases a button the viewer left pressed when the socket closes", async () => {
  const { lane, applied } = harness(async () => {});
  lane.push(message(1, { kind: "pointer", action: "down", x: 4, y: 5 }));
  await vi.waitFor(() => expect(applied).toHaveLength(1));
  lane.close();
  await vi.waitFor(() => expect(applied).toHaveLength(2));
  expect(applied[1]).toMatchObject({ kind: "pointer", action: "up", x: 4, y: 5 });
});

it("does not hold the next input for a cursor lookup and looks up only the newest point", async () => {
  const lookups: { x: number; resolve: (cursor: string) => void }[] = [];
  const page = {
    mouse: { click: vi.fn(), wheel: vi.fn(), move: vi.fn(async () => {}) },
    keyboard: { type: vi.fn(), press: vi.fn() },
    evaluate: vi.fn(
      (_callback: unknown, point: { x: number }) =>
        new Promise<string>((resolve) => lookups.push({ x: point.x, resolve })),
    ),
  };
  const cursors: string[] = [];
  for (const x of [1, 2, 3])
    await applyBrowserInput(
      page as never,
      { kind: "hover", x, y: 1, onCursor: (cursor: string) => cursors.push(cursor) },
      { width: 100, height: 100 },
    );
  expect(page.mouse.move).toHaveBeenCalledTimes(3);
  expect(lookups.map(({ x }) => x)).toEqual([1]);
  lookups[0]!.resolve("pointer");
  await vi.waitFor(() => expect(lookups.map(({ x }) => x)).toEqual([1, 3]));
  lookups[1]!.resolve("text");
  await vi.waitFor(() => expect(cursors).toEqual(["pointer", "text"]));
});
