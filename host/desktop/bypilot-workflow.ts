import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import {
  DESKTOP_SNAP_POSITIONS,
  type DesktopControlResponse,
} from "../../src/shared/model/host-contracts/desktop-control";
import { sameDesktopApp } from "./desktop-control-permission";
import { computeSnapBounds, foldOcrText } from "./bypilot-windows";
import { findResultSchema } from "./desktop-snapshot-pages";
import { documentText, writeDocument, writeModes } from "./rich-text/write";
import { isRedacted } from "./privacy/text";

const label = z.string().trim().min(1).max(200);
const target = { app: label, title: label.optional() };
const wait = z.number().int().min(100).max(15000).optional();
export const workflowSteps = z
  .array(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("focus"), ...target }),
      z.strictObject({
        kind: z.literal("write"),
        ...target,
        text: documentText,
        mode: z.enum(writeModes).optional(),
        timeoutMs: wait,
      }),
      z.strictObject({
        kind: z.literal("layout"),
        ...target,
        monitor: z.number().int().min(0).max(15),
        position: z.enum(DESKTOP_SNAP_POSITIONS),
      }),
      z.strictObject({
        kind: z.literal("space"),
        direction: z.enum(["previous", "next", "create"]),
        timeoutMs: wait,
      }),
      z.strictObject({ kind: z.literal("watch"), ...target, timeoutMs: wait }),
      z.strictObject({
        kind: z.literal("wait"),
        ...target,
        query: label.optional(),
        timeoutMs: wait,
      }),
      z.strictObject({
        kind: z.literal("transfer"),
        ...target,
        sourceApp: label,
        sourceTitle: label.optional(),
        query: label,
        field: label,
        mode: z.enum(["append", "replace"]).optional(),
        timeoutMs: wait,
      }),
    ]),
  )
  .min(1)
  .max(20);

export type WorkflowStep = z.infer<typeof workflowSteps>[number];
export type WorkflowCall = (
  tool: string,
  args: Record<string, unknown>,
) => Promise<DesktopControlResponse>;
type Window = NonNullable<DesktopControlResponse["windows"]>[number];
type Select = { app: string; title?: string };
const isSame = (a: Window, b: Window) => a.id === b.id && a.pid === b.pid && a.app === b.app;
const windowInput = (w: Window) => ({ app: w.app, windowId: w.id });
const duration = (start: number) => Math.max(0, Math.round(elapsedSince(start)));

function select(windows: Window[], selector: Select, platform: NodeJS.Platform) {
  const matches = windows.filter((w) => sameDesktopApp(w.app, selector.app, platform));
  const title = selector.title && foldOcrText(selector.title);
  const exact = title ? matches.filter((w) => foldOcrText(w.title) === title) : [];
  const candidates = exact.length
    ? exact
    : title
      ? matches.filter((w) => foldOcrText(w.title).includes(title))
      : matches;
  if (candidates.length > 1)
    throw new Error("Multiple matching windows. Specify a unique title before continuing.");
  return candidates[0];
}

/** Every subcall uses the conversation gateway with its current grants. Only
 * observations may fall back to another provider. An effect is never retried. */
export async function runWorkflowStep(
  step: WorkflowStep,
  requestId: string,
  call: WorkflowCall,
  platform: NodeJS.Platform,
) {
  const windows = async () => (await call("desktop.windows.list", {})).windows ?? [];
  const resolve = async (selector: Select) => {
    const win = select(await windows(), selector, platform);
    if (!win) throw new Error("The target window is not open or not approved.");
    return win;
  };
  const fresh = async (w: Window) => {
    const current = (await windows()).find((item) => isSame(w, item));
    if (!current || (step.kind !== "watch" && current.title !== w.title))
      throw new Error("The selected window or document changed.");
    return current;
  };
  const observe = async (predicate: () => Promise<boolean>, timeout = 1800) => {
    const start = monotonicNow();
    for (;;) {
      if (await predicate()) return true;
      const remaining = timeout - duration(start);
      if (remaining <= 0) return false;
      await delay(Math.min(180, remaining));
    }
  };
  const effect = async (tool: string, args: Record<string, unknown>) => {
    const { operation } = await call(tool, { ...args, requestId });
    if (!operation?.ok || operation.state !== "settled") {
      throw new Error(
        operation?.errorCode ??
          "The action could not be confirmed. Inspect the result before repeating it.",
      );
    }
  };
  const ocr = async (win: Window) => {
    const { ocr } = await call("desktop.ocr", { scope: "window", ...windowInput(win) });
    if (!ocr) throw new Error("No readable text observation was returned.");
    return ocr;
  };
  const find = async (win: Window, name: string) => {
    const { snapshot } = await call("desktop.find", {
      ...windowInput(win),
      query: { name, exact: true },
    });
    if (
      !snapshot?.complete ||
      snapshot.windowId !== win.id ||
      !sameDesktopApp(snapshot.app, win.app, platform)
    )
      return;
    const { matches } = findResultSchema.parse({
      matches: JSON.parse(snapshot.treeJson).children,
      truncated: false,
    });
    const current = await fresh(win);
    if (current.title !== win.title)
      throw new Error("The document changed while locating a control.");
    return {
      id: snapshot.snapshotId,
      items: matches.filter(
        (item) =>
          item.name === name &&
          !item.states.some((s) => /invisible|hidden|offscreen|unavailable/i.test(s)),
      ),
    };
  };
  if (step.kind === "space") {
    if (platform !== "win32" && platform !== "darwin")
      throw new Error("Virtual desktop navigation requires Windows or macOS.");
    if (step.direction === "create" && platform !== "win32")
      throw new Error(
        "Create requires Windows. The macOS adapter cannot create and verify a new Mission Control Space. Use previous or next for existing Spaces.",
      );
    const desktopId = async () => (await call("desktop.monitors.list", {})).virtualDesktopId;
    const before = await desktopId();
    const key =
      step.direction === "create" ? "d" : step.direction === "previous" ? "left" : "right";
    await effect("desktop.pointer", {
      target: "screen",
      action: "press",
      keys: (platform === "win32" ? "ctrl+win+" : "ctrl+") + key,
    });
    if (!before) return { verified: false, evidence: "shortcut-sent" };
    const verified = await observe(async () => {
      const id = await desktopId();
      return !!id && id !== before;
    }, step.timeoutMs);
    return { verified, evidence: verified ? "desktop-changed" : "no-desktop-change" };
  }
  if (step.kind === "wait") {
    if (!step.query) {
      const verified = await observe(
        async () => !!select(await windows(), step, platform),
        step.timeoutMs ?? 5000,
      );
      return { verified, evidence: verified ? "window-present" : "window-timeout" };
    }
    const win = await resolve(step);
    const query = step.query;
    const needle = foldOcrText(query);
    const seen = await observe(async () => {
      const current = await fresh(win);
      const observation = await ocr(current);
      await fresh(win);
      return observation.fullText
        .split(/\r?\n/)
        .some((line) => foldOcrText(line.trim()) === needle);
    }, step.timeoutMs ?? 3000);
    if (seen) return { verified: true, evidence: "text-present" };
    // A custom font may be unreadable to OCR even though the app exposes a label.
    const verified = !!(await find(win, query))?.items.length;
    return { verified, evidence: verified ? "accessibility-label" : "text-timeout" };
  }
  if (step.kind === "write")
    return writeDocument(step, requestId, call, platform, () => resolve(step), observe);
  const win = await resolve(step);
  if (step.kind === "watch") {
    const before = (await ocr(win)).fullText;
    const verified = await observe(async () => {
      const current = await fresh(win);
      return current.title !== win.title || (await ocr(current)).fullText !== before;
    }, step.timeoutMs ?? 5000);
    return { verified, evidence: verified ? "title-or-text-changed" : "no-change" };
  }
  if (step.kind === "focus") {
    await fresh(win);
    if (!win.foreground) await effect("desktop.window", { ...windowInput(win), action: "focus" });
    const verified = await observe(async () => !!(await fresh(win)).foreground);
    return { verified, evidence: verified ? "foreground" : "focus-unconfirmed" };
  }
  if (step.kind === "layout") {
    const { monitors } = await call("desktop.monitors.list", {});
    const monitor = monitors?.find((m) => m.index === step.monitor);
    if (!monitor) throw new Error("The selected monitor is no longer available.");
    const expected = computeSnapBounds(monitor.workArea, step.position);
    await fresh(win);
    await effect("desktop.window", {
      ...windowInput(win),
      action: "move-to-monitor",
      monitor: step.monitor,
      position: step.position,
    });
    const verified = await observe(async () => {
      const { bounds } = await fresh(win);
      return (
        !!bounds &&
        (["x", "y", "width", "height"] as const).every(
          (k) => Math.abs(bounds[k] - expected[k]) <= 12,
        )
      );
    });
    return { verified, evidence: verified ? "window-bounds" : "bounds-unconfirmed" };
  }
  const source = await resolve({ app: step.sourceApp, title: step.sourceTitle });
  if (isSame(source, win)) throw new Error("Select distinct source and destination windows.");
  const sourceLine = async () => {
    const text = (await ocr(source)).fullText;
    const needle = foldOcrText(step.query);
    const matches = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => {
        const value = foldOcrText(line);
        // A total must not pick up "Subtotal", "Ara toplam" or "Toplamlar".
        return (
          needle.length > 0 &&
          value.startsWith(needle) &&
          (!/[\p{L}\p{N}]$/u.test(needle) || !/^[\p{L}\p{N}]/u.test(value.slice(needle.length)))
        );
      });
    if (matches.length !== 1 || matches[0].length > 10000)
      throw new Error("Select one unique visible source line.");
    return matches[0];
  };
  const line = await sourceLine();
  const field = async () => {
    const found = await find(win, step.field);
    const item = found?.items[0];
    if (
      !found ||
      found.items.length !== 1 ||
      !item?.interactive ||
      !item.ref_id?.startsWith("@" + found.id + ":") ||
      !/^(?:ax)?(?:edit|text[ _-]?(?:field|box|area)|entry|input)$/i.test(item.role) ||
      item.states.some((s) => /disabled|readonly|read-only|password|protected/i.test(s))
    )
      throw new Error(
        "Select one visible editable destination field by its exact accessible name.",
      );
    return { snapshotId: found.id, ref: item.ref_id, value: item.value };
  };
  const original = await field();
  if (step.mode !== "replace" && original.value === null)
    throw new Error("Cannot append without reading the current field value.");
  // A masked value is not what the app holds. Writing it back would destroy the owner's text.
  if (isRedacted(line) || (step.mode !== "replace" && isRedacted(original.value ?? "")))
    throw new Error("The source or destination holds private text, so it was not transferred.");
  if (
    !isSame(await resolve({ app: step.sourceApp, title: step.sourceTitle }), source) ||
    (await fresh(source)).title !== source.title ||
    (await sourceLine()) !== line ||
    !isSame(await resolve(step), win)
  )
    throw new Error("Transfer source or destination changed.");
  const current = await field();
  if (current.value !== original.value)
    throw new Error("Destination value changed before transfer.");
  const text = step.mode === "replace" || !current.value ? line : current.value + "\n" + line;
  if (current.value !== text)
    await effect("desktop.act", {
      snapshotId: current.snapshotId,
      ref: current.ref,
      action: "set-value",
      text,
      headed: true,
    });
  const verified = await observe(
    async () => (await field()).value?.replace(/\r\n/g, "\n") === text.replace(/\r\n/g, "\n"),
    step.timeoutMs,
  );
  return { verified, evidence: verified ? "destination-value" : "transfer-unconfirmed" };
}
