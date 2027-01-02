import { operatorWindow, sameTargetArea } from "./operator-target";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import type { DesktopControlResponse } from "../../src/shared/model/host-contracts/desktop-control";
import {
  DESKTOP_DRAG_BUTTONS,
  DESKTOP_POINTER_MODIFIERS,
} from "../../src/shared/model/host-contracts/desktop-control";
import type { WorkflowCall } from "./bypilot-workflow";
import { foldOcrText, parseByPilotKeys } from "./bypilot-windows";
import { sameDesktopApp } from "./desktop-control-permission";
import { voiceDesktopSignal, withDesktopSignal } from "./desktop-voice-interruption";
import { isRedacted, maskFields, maskText } from "./privacy/text";
import { documentText } from "./rich-text/write";

const label = z.string().trim().min(1).max(200);
const unit = z.number().min(0).max(1);
const point = z.strictObject({ frameId: label, x: unit, y: unit });
const visible = z.strictObject({
  text: label,
  occurrence: z.number().int().min(1).max(500).optional(),
});
const element = z.strictObject({ role: label, name: label });
const location = z.union([point, visible, element]);
const focus = z.strictObject({ focus: z.literal(true) });
const target = z.union([location, focus]);
const expect = z.union([
  z.strictObject({ text: label }),
  z.strictObject({ gone: label }),
  z.strictObject({ title: label }),
  z.strictObject({ changed: z.boolean() }),
]);
const selector = {
  app: label.optional(),
  title: label.optional(),
  windowId: label.optional(),
  expect: expect.optional(),
};
const key = z.string().trim().min(1).max(100);
const modifiers = z.array(z.enum(DESKTOP_POINTER_MODIFIERS)).min(1).max(4).optional();
const holdMs = z.number().int().min(50).max(8000).optional();
const step = z.union([
  z.strictObject({ kind: z.literal("launch"), app: label, expect: expect.optional() }),
  z.strictObject({ ...selector, kind: z.literal("focus"), app: label }),
  z.strictObject({
    ...selector,
    kind: z.enum(["click", "right-click", "middle-click"]),
    target: location,
    modifiers,
    holdMs,
  }),
  z.strictObject({ ...selector, kind: z.literal("double-click"), target: location, modifiers }),
  z.strictObject({ ...selector, kind: z.literal("move"), target: location }),
  z.strictObject({
    ...selector,
    kind: z.literal("drag"),
    target: location,
    to: location,
    via: z
      .array(z.strictObject({ x: unit, y: unit }))
      .min(1)
      .max(200)
      .optional(),
    button: z.enum(DESKTOP_DRAG_BUTTONS).optional(),
    modifiers,
    holdMs,
  }),
  z.strictObject({
    ...selector,
    kind: z.literal("scroll"),
    target: location.optional(),
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(50).optional(),
    modifiers,
  }),
  z.strictObject({
    ...selector,
    kind: z.literal("press"),
    target: focus.optional(),
    keys: z.union([key, z.array(key).min(1).max(32)]),
    holdMs,
  }),
  z.strictObject({
    ...selector,
    kind: z.literal("type"),
    target: target.optional(),
    text: documentText,
  }),
  z.strictObject({ ...selector, kind: z.literal("read"), target: target.optional() }),
  z.strictObject({
    ...selector,
    kind: z.literal("wait"),
    timeoutMs: z.number().int().min(1).max(5000),
  }),
]);
export const operateInput = z.strictObject({
  action: z.literal("operate"),
  requestId: label,
  steps: z
    .array(step)
    .min(1)
    .max(20)
    .refine(
      (steps) => steps.reduce((n, s) => n + (s.kind === "type" ? s.text.length : 0), 0) <= 10000,
    ),
});
type Step = z.infer<typeof step>;
type Window = NonNullable<DesktopControlResponse["windows"]>[number];
type Delivery = "delivered_verified" | "delivered_unverified" | "not_delivered" | "unknown";
type RecordStep = { kind: Step["kind"]; delivery: Delivery; changes: string[]; elapsedMs: number };
export type OperatorRequest = z.infer<typeof operateInput>;
type OperatorReceipt = {
  state: "completed" | "delivered_unverified" | "stopped" | "unknown";
  verified: boolean;
  reason?: string;
  steps?: RecordStep[];
  retry: "unsafe";
  elapsedMs?: number;
};
/** The image travels separately in DesktopControlResponse.screenshot. */
export type OperatorResult = Omit<OperatorReceipt, "steps"> & {
  windows?: Window[];
  steps?: (RecordStep & { text?: string })[];
  observation:
    | { unavailable: true }
    | {
        app: string;
        windowId: string;
        title: string;
        frameId?: string;
        accessibilityText: string;
        ocrText: string;
      };
  limitation?: string;
};
type Context = {
  call: WorkflowCall;
  platform: NodeJS.Platform;
  owner: string;
  check: () => Promise<void>;
  approveApp: (app: string) => Promise<void>;
};
const hash = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const same = (a: Window, b: Window) => a.id === b.id && a.pid === b.pid && a.app === b.app;
const sameBounds = (a: Window, b: Window) => JSON.stringify(a.bounds) === JSON.stringify(b.bounds);
const unchanged = (a: Window, b: Window) =>
  same(a, b) && a.foreground === b.foreground && a.title === b.title && sameBounds(a, b);
const foreground = (list: Window[]) => list.find((w) => w.foreground);
const elapsed = (start: number) => Math.round(elapsedSince(start));
async function bounded<T>(signal: AbortSignal, run: () => Promise<T>) {
  signal.throwIfAborted();
  let interrupt!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    interrupt = () => reject(signal.reason);
    signal.addEventListener("abort", interrupt, { once: true });
  });
  try {
    return await Promise.race([withDesktopSignal(signal, run), cancelled]);
  } finally {
    signal.removeEventListener("abort", interrupt);
  }
}
class Stop extends Error {}
function stop(reason: string): never {
  throw new Stop(reason);
}
const rows = z.object({
  role: z.string().optional(),
  name: z.string().optional(),
  value: z.union([z.string(), z.number(), z.boolean()]).nullish(),
  states: z.array(z.string()).optional(),
  ref_id: z.string().nullish(),
  point: z.object({ x: unit, y: unit }).optional(),
});
function accessible(tree: string) {
  const nodes: z.infer<typeof rows>[] = [];
  for (const line of tree.split("\n")) {
    if (!line.trim()) continue;
    try {
      const queue: unknown[] = [maskFields(JSON.parse(line))];
      for (const item of queue) {
        const parsed = rows.safeParse(item);
        if (parsed.success) nodes.push(parsed.data);
        const children = (item as { children?: unknown[] })?.children;
        if (Array.isArray(children)) queue.push(...children);
      }
    } catch {
      /* A malformed page cannot supply a target. */
    }
  }
  const text = maskText(
    nodes
      .map((n) => [n.role, n.name, n.value, ...(n.states ?? [])].filter((v) => v != null).join(" "))
      .join("\n"),
  );
  return { nodes, text };
}

function needsVisual(s: Step) {
  return (
    !!s.expect ||
    (s.kind === "read" && !!s.target && !("role" in s.target || "focus" in s.target)) ||
    (s.kind !== "read" && "target" in s && !!s.target && !("focus" in s.target)) ||
    s.kind === "scroll"
  );
}

async function observe(ctx: Context, win: Window, full = true) {
  const windowArgs = { app: win.app, windowId: win.id };
  const read = async (tool: string, options: object = {}) => {
    voiceDesktopSignal()?.throwIfAborted();
    try {
      return await operatorWindow.run(win, () => ctx.call(tool, { ...windowArgs, ...options }));
    } catch {
      return {} as DesktopControlResponse;
    }
  };
  const snapshotRead = bounded(AbortSignal.timeout(2500), () =>
    read("desktop.snapshot", { maxChars: 20000 }),
  ).catch((): DesktopControlResponse => ({}));
  const visuals = () =>
    Promise.all([
      read("desktop.ocr", { scope: "window" }),
      read("desktop.screenshot", { scope: "window" }),
    ]);
  // Queue independent reads together. A serial driver still owns its own execution order.
  const pending = full ? visuals() : undefined;
  const { snapshot } = await snapshotRead;
  voiceDesktopSignal()?.throwIfAborted();
  const { nodes, text } = accessible(snapshot?.treeJson ?? "");
  const thin = nodes.filter((n) => n.name || n.value != null).length < 3;
  const visual = await (pending ?? (thin ? visuals() : undefined));
  voiceDesktopSignal()?.throwIfAborted();
  const ocr = visual?.[0].ocr;
  const screenshot = visual?.[1].screenshot;
  const ocrText = maskText(ocr?.fullText ?? "");
  const frameId = screenshot
    ? hash(
        ctx.owner,
        win.app,
        win.pid,
        win.id,
        win.bounds,
        screenshot.width,
        screenshot.height,
        screenshot.data,
      )
    : undefined;
  const live = (await ctx.call("desktop.windows.list", {})).windows?.find((w) => same(w, win));
  if (!live || live.foreground !== win.foreground) stop("target_changed");
  return {
    win: live,
    captured: win,
    text,
    nodes,
    snapshot,
    ocrText,
    boxes: ocr?.matches ?? [],
    screenshot,
    frameId: sameBounds(live, win) ? frameId : undefined,
    visual: !!visual,
  };
}
type View = Awaited<ReturnType<typeof observe>>;
// Only returned masked frames can be referenced across turns. Bind each to
// the observing conversation and geometry. Never persist screenshots in receipts.
const recentFrames = new Map<string, { identity: string; data: string; at: number }>();
function identity(owner: string, view: View) {
  const { app, pid, id, bounds } = view.win;
  return hash(owner, app, pid, id, bounds, view.screenshot?.width, view.screenshot?.height);
}
function rememberFrame(owner: string, view: View) {
  if (!view.frameId || !view.screenshot) return;
  recentFrames.delete(view.frameId);
  recentFrames.set(view.frameId, {
    identity: identity(owner, view),
    data: view.screenshot.data,
    at: monotonicNow(),
  });
  for (const [id, frame] of recentFrames) {
    if (recentFrames.size > 16 || elapsed(frame.at) > 300000) recentFrames.delete(id);
  }
}
type FramePoint = z.infer<typeof point>;
async function validatePoint(owner: string, view: View, point: FramePoint, scroll: boolean) {
  if (view.frameId === point.frameId) return;
  const saved = recentFrames.get(point.frameId);
  if (
    !saved ||
    !view.frameId ||
    !view.screenshot ||
    elapsed(saved.at) > 300000 ||
    saved.identity !== identity(owner, view) ||
    (!scroll && !(await sameTargetArea(saved.data, view.screenshot.data, [point])))
  )
    stop("stale_frame");
}
function focused(view: View) {
  return view.nodes.findLast((n) => n.states?.includes("focused"));
}
function focusIdentity(view: View) {
  const field = focused(view);
  return JSON.stringify([field?.name, field?.role, field?.value, field?.states, field?.point]);
}
function checkField(view: View, target: ReadTarget | undefined, platform: NodeJS.Platform) {
  const field = focused(view);
  if (
    field &&
    (isRedacted(JSON.stringify(field)) ||
      /password|secure|protected/i.test(
        [field.role, field.name, ...(field.states ?? [])].join(" "),
      ))
  )
    stop("protected_field");
  if (target && "role" in target && (!field || !matching(view, target).hits.includes(field)))
    stop("target_changed");
  if (platform === "linux" && !field?.ref_id) stop("linux_focused_field_required");
  return platform !== "linux" && /^(ax)?document$/i.test(field?.role ?? "");
}
function matching(view: View, target: z.infer<typeof element> | z.infer<typeof visible>) {
  const name = "name" in target ? target.name : target.text;
  const matches = (value?: string) =>
    !!value && !isRedacted(value) && foldOcrText(value.trim()) === foldOcrText(name);
  const hits = view.nodes.filter(
    (n) =>
      matches(n.name) &&
      ("role" in target ? foldOcrText(n.role ?? "") === foldOcrText(target.role) : true),
  );
  // Windows may report a one-word line and the word itself at the same place.
  // Count that as one visible occurrence.
  const boxes = view.boxes
    .filter((b) => matches(maskText(b.text)))
    .filter(
      (box, i, all) =>
        !all
          .slice(0, i)
          .some(
            (other) =>
              Math.abs(other.x - box.x) < Math.min(other.width, box.width) / 3 &&
              Math.abs(other.y - box.y) < Math.min(other.height, box.height) / 3,
          ),
    )
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const occurrence = "occurrence" in target ? target.occurrence : undefined;
  const box = occurrence ? boxes[occurrence - 1] : boxes.length === 1 ? boxes[0] : undefined;
  return { box, hits, occurrence };
}
type ReadTarget = z.infer<typeof target>;
/** A ref is `@<snapshot>:<element>`, and every new look at the window is a new snapshot. */
const elementOf = (ref: string) => ref.slice(ref.indexOf(":") + 1);
function targetText(view: View, target: ReadTarget) {
  const value = (node: View["nodes"][number]) => maskText(String(node.value ?? node.name ?? ""));
  if ("focus" in target) {
    const node = view.nodes.findLast((n) => n.states?.includes("focused"));
    return node ? value(node) : stop("target_unavailable");
  }
  if ("frameId" in target) {
    const box = view.boxes
      .filter(
        (b) => Math.abs(b.x - target.x) <= b.width / 2 && Math.abs(b.y - target.y) <= b.height / 2,
      )
      .sort((a, b) => a.width * a.height - b.width * b.height)[0];
    return (box && maskText(box.text)) || stop("target_unavailable");
  }
  const { hits, box, occurrence } = matching(view, target);
  if ("text" in target && box) return maskText(box.text);
  return !occurrence && hits.length === 1 ? value(hits[0]) : stop("target_unavailable");
}
function locate(view: View, target: z.infer<typeof location>) {
  if ("frameId" in target) {
    return { x: target.x, y: target.y };
  }
  const { hits, box, occurrence } = matching(view, target);
  if ("role" in target) {
    if (hits.length !== 1 || hits[0].states?.includes("disabled")) stop("target_unavailable");
    if (hits[0].point) return hits[0].point;
  }
  if (box) return { x: box.x, y: box.y };
  if (
    !occurrence &&
    hits.length === 1 &&
    !hits[0].states?.includes("disabled") &&
    hits[0].ref_id &&
    view.snapshot
  )
    return { ref: hits[0].ref_id, snapshotId: view.snapshot.snapshotId };
  return stop("target_unavailable");
}
function changes(before: View | undefined, after: View) {
  const changed: string[] = [];
  if (!before || !same(before.win, after.win)) changed.push("window");
  if (before?.win.foreground !== after.win.foreground) changed.push("focus");
  if (before?.win.title !== after.win.title) changed.push("title");
  if (before && !sameBounds(before.win, after.win)) changed.push("bounds");
  if (before?.text !== after.text && after.text) changed.push("accessibility");
  if ((!before || before.visual) && before?.ocrText !== after.ocrText && after.ocrText)
    changed.push("ocr");
  if (before?.frameId && after.frameId && before.frameId !== after.frameId) changed.push("image");
  return changed;
}
function satisfies(view: View, wanted: z.infer<typeof expect>, changed: string[]) {
  if ("changed" in wanted) return changed.length > 0 === wanted.changed;
  if ("title" in wanted) return view.win.title === wanted.title;
  // Text is gone only from a window that could be read at all.
  if ("gone" in wanted)
    return (
      !!(view.text || view.ocrText) &&
      ![view.text, view.ocrText].some((text) => text.includes(wanted.gone))
    );
  return [view.text, view.ocrText].some((text) => text.includes(wanted.text));
}
// A different tab can occupy the very same native window. A title alone cannot
// prove continuity of the focused document. Compare its content after refreshing.
function sameContent(a: View, b: View) {
  const body = (view: View) =>
    view.nodes
      .filter(
        (n) =>
          n.role?.toLowerCase() !== "window" &&
          (n.states?.includes("focused") ||
            n.value != null ||
            (n.name && ["text", "statictext", "document"].includes(n.role?.toLowerCase() ?? ""))),
      )
      .map((n) => [n.role, n.name, n.value]);
  const old = body(a),
    fresh = body(b);
  if (JSON.stringify(old) !== JSON.stringify(fresh)) return false;
  if (old.some(([, , v]) => v != null && v !== "" && !isRedacted(String(v)))) return true;
  const visibleBody = (view: View) =>
    view.ocrText
      .split("\n")
      .filter((line) => line.trim() !== view.win.title)
      .join("\n")
      .trim();
  const text = visibleBody(a);
  if (text || visibleBody(b)) return !!text && !isRedacted(text) && text === visibleBody(b);
  return old.some(
    ([role, name]) =>
      !!name &&
      !isRedacted(String(name)) &&
      ["text", "statictext", "document"].includes(String(role).toLowerCase()),
  );
}
function confirmed(s: Step, before: View | undefined, after: View, changed: string[]) {
  if (s.kind !== "type") return changed.length > 0;
  const count = (text: string) => text.split(s.text).length - 1;
  return (
    !!before &&
    (count(after.text) > count(before.text) ||
      (before.visual && count(after.ocrText) > count(before.ocrText)))
  );
}
function select(ctx: Context, list: Window[], s: Step, previous?: Window) {
  if (previous && s.kind !== "focus" && s.kind !== "launch") {
    const live = foreground(list);
    if (!live || !same(live, previous)) stop("target_changed");
  }
  let candidates = list.filter((w) => !s.app || sameDesktopApp(w.app, s.app, ctx.platform));
  if ("windowId" in s && s.windowId) candidates = candidates.filter((w) => w.id === s.windowId);
  if ("title" in s && s.title) candidates = candidates.filter((w) => w.title === s.title);
  if (s.kind !== "focus") candidates = candidates.filter((w) => w.foreground);
  if (candidates.length !== 1) stop("target_unavailable");
  return candidates[0];
}

export async function runOperator(
  input: OperatorRequest,
  ctx: Context,
  ownerSignal: AbortSignal,
  prior?: string,
) {
  const started = monotonicNow();
  // Reserve the last six seconds of the 45-second budget for a final observation.
  const deadline = AbortSignal.timeout(39000);
  const signal = AbortSignal.any([
    ownerSignal,
    deadline,
    ...(voiceDesktopSignal() ? [voiceDesktopSignal()!] : []),
  ]);
  const records: RecordStep[] = [];
  const readbacks = new Map<number, string>();
  let pending: { index: number; before: View; win: Window } | undefined;
  let reason: string | undefined;
  let bound: Window | undefined;
  let choices: Window[] | undefined;
  const choose = (open: Window[]) => {
    if (open.length > 1) {
      choices = open.map((w) => ({ ...w, title: maskText(w.title) }));
      stop("multiple_windows");
    }
  };
  let after: View | undefined;
  const windows = async () => (await ctx.call("desktop.windows.list", {})).windows ?? [];
  const check = async () => {
    signal.throwIfAborted();
    await ctx.check();
    signal.throwIfAborted();
  };
  const execute = async () => {
    for (const [index, s] of input.steps.entries()) {
      const stepStart = monotonicNow();
      const record: RecordStep = {
        kind: s.kind,
        delivery: "not_delivered",
        changes: [],
        elapsedMs: 0,
      };
      records.push(record);
      try {
        await check();
        if (s.app) await ctx.approveApp(s.app);
        const list = s.kind === "launch" ? [] : await windows();
        let start = s.kind === "launch" ? undefined : select(ctx, list, s, bound);
        const last = index === input.steps.length - 1;
        const visual = needsVisual(s) || (last && s.kind === "read");
        const previous = after;
        const targets = [
          ...("target" in s && s.target && !("focus" in s.target) ? [s.target] : []),
          ...(s.kind === "drag" ? [s.to] : []),
        ];
        let before =
          start &&
          previous &&
          !targets.length &&
          unchanged(start, previous.win) &&
          unchanged(previous.win, previous.captured) &&
          (!visual || previous.visual) &&
          !(s.kind === "read" && pending)
            ? previous
            : start
              ? await observe(ctx, start, visual)
              : undefined;
        if (start && before) {
          const original = before;
          if (!unchanged(start, before.win)) before = await observe(ctx, before.win, visual);
          // Re-resolve named controls and frame points below. Implicit keyboard
          // targets also need evidence that the document did not switch.
          const reference = previous ?? original;
          if (
            (s.kind === "press" || s.kind === "type") &&
            (!s.target || "focus" in s.target) &&
            (reference.captured.title !== before.win.title || start.title !== before.win.title) &&
            !sameContent(reference, before)
          )
            stop("target_changed");
          if ("title" in s && s.title && s.title !== before.win.title) stop("target_changed");
          start = before.win;
        }
        bound = start;
        if (before) {
          for (const target of targets)
            if ("frameId" in target)
              await validatePoint(ctx.owner, before, target, s.kind === "scroll");
        }
        let serial = 0;
        let sent = false;
        let nativeVerified = false;
        const dispatch = async (tool: string, args: Record<string, unknown>) => {
          await check();
          if (bound && (serial > 0 || args.action === "write" || args.action === "type")) {
            let current = (await windows()).find((w) => same(w, bound!));
            if (!current || (!current.foreground && tool !== "desktop.window"))
              stop("target_changed");
            if (s.kind === "type" && before && !unchanged(current, bound)) {
              const fresh = await observe(ctx, current, true);
              if (fresh.win.title !== bound.title && !sameContent(before, fresh))
                stop("target_changed");
              if (s.title && fresh.win.title !== s.title) stop("target_changed");
              before = fresh;
              current = fresh.win;
            }
            bound = current;
            if (args.action === "write") args.expectedTitle = current.title;
          }
          const requestId = "operate-" + hash(ctx.owner, input.requestId, index, serial++);
          await check();
          const call = () => ctx.call(tool, { ...args, requestId });
          const keyboard =
            args.action === "type" || args.action === "write" || args.action === "press";
          const points =
            keyboard || args.action === "scroll"
              ? []
              : targets.filter((target): target is FramePoint => "frameId" in target);
          const frameData = points.length ? before?.screenshot?.data : undefined;
          if (points.length && !frameData) stop("frame_unavailable");
          let refused: string | undefined;
          let approvalView = before;
          const beforeApproval = async () => {
            if (args.action !== "press" || !sent || !bound) return;
            await check();
            // Earlier keys may have changed the value, focus or document.
            approvalView = await observe(ctx, bound, false);
          };
          const recheck = async (approved: boolean) => {
            if (!approved && (keyboard || targets.every((target) => "frameId" in target))) return;
            await check();
            if (!before || !approvalView || !bound) return;
            try {
              const current = (await windows()).find((w) => same(w, bound!));
              if (!current || !unchanged(current, bound)) stop("target_changed");
              const fresh = await observe(ctx, current, true);
              if (!unchanged(fresh.win, bound)) stop("target_changed");
              if (keyboard) {
                if (focusIdentity(approvalView) !== focusIdentity(fresh)) stop("target_changed");
                if (s.kind === "type") checkField(fresh, s.target, ctx.platform);
              } else {
                for (const target of targets) {
                  if ("frameId" in target) continue;
                  const a = locate(before, target),
                    b = locate(fresh, target);
                  if (
                    "ref" in a
                      ? !("ref" in b) || elementOf(a.ref) !== elementOf(b.ref)
                      : !("x" in b) || a.x !== b.x || a.y !== b.y
                  )
                    stop("target_changed");
                }
              }
              await check();
            } catch (error) {
              refused = error instanceof Stop ? error.message : "target_changed";
              throw error;
            }
          };
          record.delivery = "unknown";
          const { operation, windows: launched } = await (
            bound
              ? operatorWindow.run({ ...bound, frameData, points, beforeApproval, recheck }, call)
              : call()
          ).catch((error: unknown) => {
            if (refused || (error instanceof Error && "preEffect" in error && error.preEffect))
              record.delivery = sent ? "delivered_unverified" : "not_delivered";
            if (refused) stop(refused);
            throw error;
          });
          if (s.kind === "launch" && operation?.ok && operation.outcome === "window_reused") {
            record.delivery = "not_delivered";
            if (launched) choose(launched);
            return;
          }
          if (operation?.delivery === "not_delivered") {
            record.delivery = sent ? "delivered_unverified" : "not_delivered";
            stop(operation.errorCode ?? "refused");
          }
          if (
            !operation ||
            operation.state !== "settled" ||
            !operation.delivery ||
            operation.delivery === "unknown"
          )
            stop("uncertain");
          sent = true;
          record.delivery = "delivered_unverified";
          if (!operation.ok) stop(operation.errorCode ?? "uncertain");
          nativeVerified = operation.delivery === "delivered_verified";
          await check();
          if (s.kind === "launch" && launched) choose(launched);
          return launched?.[0];
        };
        if (s.kind === "launch") {
          const reported = await dispatch("desktop.launch", { app: s.app });
          const at = monotonicNow();
          while (!bound) {
            await check();
            const candidates = (await windows()).filter((w) =>
              sameDesktopApp(w.app, s.app, ctx.platform),
            );
            choose(candidates);
            const open = candidates.filter(
              (w) => !reported || (w.id === reported.id && w.pid === reported.pid),
            );
            const live = foreground(open);
            if (live) bound = live;
            else if (open.length === 1) {
              bound = open[0];
              await dispatch("desktop.window", {
                action: "focus",
                app: bound.app,
                windowId: bound.id,
              });
            } else if (elapsed(at) >= 4000) stop("launch_unconfirmed");
            else await delay(100, undefined, { signal });
          }
        } else if (before && start) {
          const windowArgs = { app: start.app, windowId: start.id };
          const pointer = (action: string, args: object = {}) =>
            dispatch("desktop.pointer", { ...windowArgs, target: "window", action, ...args });
          const at =
            s.kind !== "read" && "target" in s && s.target && !("focus" in s.target)
              ? locate(before, s.target)
              : undefined;
          const click = async () => {
            if (!at) stop("target_unavailable");
            const gesture = s.kind === "click" ? { modifiers: s.modifiers, holdMs: s.holdMs } : {};
            if (!("ref" in at)) await pointer("click", { ...at, ...gesture });
            else if (gesture.modifiers || gesture.holdMs) stop("coordinates_unavailable");
            else await dispatch("desktop.click", { ...at, headed: true });
          };
          switch (s.kind) {
            case "focus":
              if (!start.foreground)
                await dispatch("desktop.window", { ...windowArgs, action: "focus" });
              break;
            case "read": {
              if (!before.screenshot && !before.text && !before.ocrText)
                stop("observation_unavailable");
              if (s.target) readbacks.set(index, targetText(before, s.target));
              record.changes = previous ? changes(previous, before) : [];
              if (
                s.expect &&
                !(s.target && "text" in s.expect
                  ? readbacks.get(index)!.includes(s.expect.text)
                  : satisfies(before, s.expect, record.changes))
              )
                stop("expectation_mismatch");
              if (
                pending &&
                same(pending.win, before.win) &&
                pending.win.title === before.win.title
              ) {
                const delta = changes(pending.before, before);
                if (confirmed(input.steps[pending.index], pending.before, before, delta)) {
                  records[pending.index].delivery = "delivered_verified";
                  records[pending.index].changes = delta;
                  pending = undefined;
                }
              }
              after = before;
              await check();
              record.delivery = "delivered_verified";
              continue;
            }
            case "wait":
              if (!s.expect) await delay(s.timeoutMs, undefined, { signal });
              break;
            case "press": {
              const keys = typeof s.keys === "string" ? [s.keys] : s.keys;
              for (const combo of keys) parseByPilotKeys(combo, ctx.platform);
              for (const combo of keys) await pointer("press", { keys: combo, holdMs: s.holdMs });
              break;
            }
            case "type":
              if (isRedacted(maskText(s.text))) stop("protected_text");
              if (at) {
                await click();
                const current = foreground(await windows());
                if (!current || !same(current, start)) stop("target_changed");
                before = await observe(ctx, current);
                bound = before.win;
              }
              if (!checkField(before, s.target, ctx.platform)) {
                await pointer("type", { text: s.text });
              } else
                await pointer("write", {
                  text: s.text,
                  pid: start.pid,
                  expectedTitle: start.title,
                  writeMode: "insert-at-caret",
                });
              break;
            case "click":
              await click();
              break;
            case "drag": {
              const end = locate(before, s.to);
              if (!at || "ref" in at || "ref" in end) stop("coordinates_unavailable");
              await pointer(s.kind, {
                ...at,
                toX: end.x,
                toY: end.y,
                via: s.via,
                button: s.button,
                modifiers: s.modifiers,
                holdMs: s.holdMs,
              });
              break;
            }
            default:
              if (at && "ref" in at) stop("coordinates_unavailable");
              await pointer(s.kind, {
                ...(at ?? { x: 0.5, y: 0.5 }),
                ...(s.kind === "scroll" ? { direction: s.direction, amount: s.amount } : {}),
                ...("modifiers" in s ? { modifiers: s.modifiers } : {}),
                ...("holdMs" in s ? { holdMs: s.holdMs } : {}),
              });
          }
        }
        if (!bound) stop("target_unavailable");
        const began = monotonicNow();
        for (;;) {
          await check();
          const live: Window | undefined =
            s.kind === "launch" && bound.foreground ? bound : foreground(await windows());
          if (!live) stop("target_changed");
          if (!same(live, bound)) {
            if (
              !sent ||
              live.pid !== bound.pid ||
              live.app !== bound.app ||
              !(
                (live.transientFor === bound.id && !list.some((w) => same(w, live))) ||
                bound.transientFor === live.id
              )
            )
              stop("target_changed");
          }
          if (s.kind === "type" && !same(live, bound)) stop("target_changed");
          const next = input.steps[index + 1];
          after = await observe(
            ctx,
            live,
            last ||
              !!s.expect ||
              needsVisual(next) ||
              (next.kind === "read" && index + 2 === input.steps.length),
          );
          bound = after.win;
          record.changes = changes(before, after);
          if (
            s.kind !== "wait" ||
            !s.expect ||
            satisfies(after, s.expect, record.changes) ||
            elapsed(began) >= s.timeoutMs
          )
            break;
          await delay(100, undefined, { signal });
        }
        await check();
        if (!after.screenshot && !after.text && !after.ocrText) stop("observation_unavailable");
        if (s.expect && !satisfies(after, s.expect, record.changes)) stop("expectation_mismatch");
        if (s.kind !== "wait") pending = undefined;
        if (
          sent &&
          before &&
          !nativeVerified &&
          !s.expect &&
          !confirmed(s, before, after, record.changes)
        ) {
          pending = { index, before, win: after.win };
        } else record.delivery = "delivered_verified";
      } finally {
        record.elapsedMs = elapsed(stepStart);
      }
    }
  };
  if (!prior) {
    try {
      await bounded(signal, execute);
    } catch (error) {
      reason = ownerSignal.aborted
        ? String(ownerSignal.reason)
        : deadline.aborted
          ? "timeout"
          : signal.aborted
            ? "cancelled"
            : error instanceof Stop
              ? error.message
              : "operation_stopped";
    }
  }
  const unverified = records.findIndex((r) => r.delivery === "delivered_unverified");
  const verified = !reason && unverified === -1 && records.length === input.steps.length;
  const report: OperatorReceipt = prior
    ? JSON.parse(prior)
    : {
        state: verified
          ? "completed"
          : !reason || records.at(-1)?.delivery === "delivered_unverified"
            ? "delivered_unverified"
            : "stopped",
        verified,
        reason: reason ?? (unverified === -1 ? undefined : "unverified_step_" + (unverified + 1)),
        steps: structuredClone(records),
        retry: "unsafe",
        elapsedMs: elapsed(started),
      };
  // Never persist observed content or reuse an earlier frame on retries and stops.
  if (prior || reason) {
    after = undefined;
    try {
      if (
        signal.aborted ||
        choices ||
        reason === "target_changed" ||
        /^(owner_|cancelled)/.test(report.reason ?? "")
      )
        stop("cancelled");
      after = await bounded(AbortSignal.any([signal, AbortSignal.timeout(6000)]), async () => {
        const live = foreground(await windows());
        if (live && (!bound || same(live, bound))) return observe(ctx, live);
      });
    } catch {
      /* A locked or revoked desktop cannot disclose a new observation. */
    }
  }
  if (after) rememberFrame(ctx.owner, after);
  const observation: OperatorResult["observation"] = after
    ? {
        app: after.win.app,
        windowId: after.win.id,
        title: maskText(after.win.title),
        frameId: after.frameId,
        accessibilityText: after.text,
        ocrText: after.ocrText,
      }
    : { unavailable: true };
  const limitation =
    ctx.platform === "linux"
      ? "Linux has no hardware takeover monitor. Typing requires a focused accessible field."
      : undefined;
  return {
    report,
    response: {
      dataJson: JSON.stringify({
        ...report,
        windows: choices,
        steps: report.steps?.map((step, i) => ({ ...step, text: readbacks.get(i) })),
        observation,
        limitation,
      } satisfies OperatorResult),
      screenshot: after?.screenshot,
    },
  };
}
