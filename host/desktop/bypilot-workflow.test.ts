import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { HostStore } from "../store";
import { ConversationDesktopControlTools } from "../conversation/conversation-desktop-control-tools";
import { validateConversationTool } from "../conversation/conversation-tools";
import type { DesktopControlResponse } from "../../src/shared/model/host-contracts/desktop-control";
import { runWorkflowStep, type WorkflowCall } from "./bypilot-workflow";

const editor = {
  id: "1",
  pid: 12,
  app: "Editor",
  title: "Report",
  foreground: false,
  bounds: { x: 0, y: 0, width: 500, height: 800 },
};
const source = { id: "2", pid: 13, app: "Reader", title: "Invoice", foreground: true };
const bounds = { x: 0, y: 0, width: 1000, height: 800 };
const monitor = { index: 0, primary: true, bounds, workArea: bounds };
const delivered = {
  operation: {
    ok: true,
    state: "settled",
    requestId: "one",
    delivery: "delivered_unverified",
    retry: "unsafe",
  },
} as const;
const ocr = (fullText: string): DesktopControlResponse => ({
  ocr: { engine: "native", fullText, width: 500, height: 800, matches: [], scope: "window" },
});
function found(name: string, value: string, ambiguous = false) {
  const field = { role: "Edit", name, value, interactive: true, ref_id: "@s:1", states: [] };
  return {
    snapshot: {
      snapshotId: "s",
      windowId: editor.id,
      app: editor.app,
      complete: true,
      treeJson: JSON.stringify({ children: ambiguous ? [field, field] : [field] }),
    },
  };
}
const layout = {
  kind: "layout",
  app: editor.app,
  title: editor.title,
  monitor: 0,
  position: "left",
} as const;
const wait = {
  kind: "wait",
  app: editor.app,
  title: editor.title,
  query: "Saved",
  timeoutMs: 100,
} as const;

it.each([layout, wait])(
  "does not verify a different tab in the same window for $kind",
  async (step) => {
    let inventories = 0,
      effects = 0;
    const call: WorkflowCall = async (tool) => {
      if (tool === "desktop.windows.list")
        return { windows: [inventories++ ? { ...editor, title: "Wrong tab" } : editor] };
      if (tool === "desktop.ocr") return ocr("Saved");
      if (tool === "desktop.monitors.list") return { monitors: [monitor] };
      effects++;
      return delivered;
    };
    await expect(runWorkflowStep(step, "one", call, "win32")).rejects.toThrow(/changed/);
    expect(effects).toBe(0);
  },
);

it("rechecks exact text, falls back to a visible accessibility label and observes a later screen change", async () => {
  let accessible = false,
    changed = false;
  const call: WorkflowCall = async (tool) => {
    if (tool === "desktop.windows.list") return { windows: [editor] };
    if (tool === "desktop.ocr") return ocr(changed ? "Done" : "Not saved");
    if (tool === "desktop.find") return found(accessible ? "Saved" : "Not saved", "");
    throw new Error("unexpected effect");
  };
  expect((await runWorkflowStep(wait, "one", call, "win32")).verified).toBe(false);
  accessible = true;
  expect(await runWorkflowStep(wait, "two", call, "win32")).toEqual({
    verified: true,
    evidence: "accessibility-label",
  });
  let observations = 0;
  const change: WorkflowCall = async (tool, args) => {
    if (tool === "desktop.ocr" && observations++ === 1) changed = true;
    return call(tool, args);
  };
  expect(
    (await runWorkflowStep({ kind: "watch", app: "Editor" }, "watch", change, "win32")).verified,
  ).toBe(true);
});

it("moves to the specified monitor, verifies geometry and confirms a changed virtual desktop id", async () => {
  const calls: unknown[] = [];
  const call: WorkflowCall = async (tool, args) => {
    if (tool === "desktop.windows.list") return { windows: [editor] };
    if (tool === "desktop.monitors.list")
      return { monitors: [monitor], virtualDesktopId: calls.length === 2 ? "after" : "before" };
    calls.push(args);
    return delivered;
  };
  expect((await runWorkflowStep(layout, "layout", call, "win32")).verified).toBe(true);
  expect(
    (await runWorkflowStep({ kind: "space", direction: "next" }, "space", call, "win32")).verified,
  ).toBe(true);
  expect(calls).toMatchObject([
    { monitor: 0, position: "left", action: "move-to-monitor" },
    { keys: "ctrl+win+right" },
  ]);
  await expect(
    runWorkflowStep({ kind: "space", direction: "create" }, "space", call, "darwin"),
  ).rejects.toThrow("Windows");
});

it("transfers a unique source line only to a freshly resolved field and verifies its new value", async () => {
  let invoice = "Invoice\nAra toplam 100\nToplamlar 90\nKDV 20";
  let content = "Draft",
    effects = 0,
    ambiguous = true;
  const call: WorkflowCall = async (tool, args) => {
    if (tool === "desktop.windows.list") return { windows: [editor, source] };
    if (tool === "desktop.ocr") return ocr(invoice);
    if (tool === "desktop.find") return found("Body", content, ambiguous);
    if (tool === "desktop.act") {
      expect(args).toMatchObject({
        action: "set-value",
        ref: "@s:1",
        snapshotId: "s",
        headed: true,
      });
      effects++;
      content = String(args.text);
      return delivered;
    }
    throw new Error("No coordinate paste expected.");
  };
  const step = {
    kind: "transfer",
    app: "Editor",
    field: "Body",
    sourceApp: "Reader",
    query: "Toplam",
  } as const;
  await expect(runWorkflowStep(step, "subtotal", call, "win32")).rejects.toThrow(
    "unique visible source",
  );
  invoice += "\nToplam 124,30";
  await expect(runWorkflowStep(step, "transfer", call, "win32")).rejects.toThrow("one visible");
  expect(effects).toBe(0);
  ambiguous = false;
  expect((await runWorkflowStep(step, "transfer2", call, "win32")).verified).toBe(true);
  expect(content).toBe("Draft\nToplam 124,30");
  expect(effects).toBe(1);
  // The app holds the real text behind a masked value. Appending would overwrite it.
  content = "[redacted:password]";
  await expect(runWorkflowStep(step, "private", call, "win32")).rejects.toThrow("private text");
  expect(effects).toBe(1);
});

it("persists verified routines by conversation, re-resolves windows, journals retries and counts failures", async () => {
  const dir = await mkdtemp(join(tmpdir(), "workflow-"));
  const db = join(dir, "host.db");
  let store = new HostStore(db);
  let front = false,
    duplicate = false,
    approved = true,
    windowId = editor.id;
  const effects: string[] = [];
  const principal = {
    kind: "assistant-thread",
    threadId: "thread",
    projectId: "project",
    provider: "assistant",
  } as const;
  const desktop = {
    actReceipt: vi.fn(),
    permission: async () => ({ mode: "full" as const, allowAllApps: true }),
    request: vi.fn(async (raw: unknown): Promise<DesktopControlResponse> => {
      const input = raw as { op: string; requestId: string; windowId: string };
      if (input.op === "status")
        return {
          status: { enabled: true, stopped: false, capabilities: { byPilot: true, ready: true } },
        } as DesktopControlResponse;
      if (input.op === "windows.list")
        return {
          windows: duplicate
            ? [editor, { ...editor, id: "5" }]
            : [{ ...editor, id: windowId, foreground: front }],
        };
      if (input.op === "window") {
        effects.push(input.windowId);
        front = true;
        return delivered;
      }
      throw new Error("unexpected");
    }),
  };
  const run = async (input: Record<string, unknown>, thread = principal.threadId as string) => {
    validateConversationTool("desktop.workflow", input);
    const tools = new ConversationDesktopControlTools({
      store,
      platform: "win32",
      desktop,
      environmentId: "host",
      presence: async () => ({ supported: true, locked: false, ownerPresent: true }),
    });
    const response = await tools.call(
      "desktop.workflow",
      input,
      { ...principal, threadId: thread },
      dir,
      () => approved,
    );
    return JSON.parse(response.dataJson!);
  };
  try {
    const input = {
      action: "run",
      requestId: "one",
      name: "Report",
      steps: [{ kind: "focus", app: "Editor" }],
    };
    const first = await run(input);
    expect(first).toMatchObject({ verified: true, elapsedMs: expect.any(Number) });
    await store.close();
    store = new HostStore(db);
    await store.ready;
    expect(await run(input)).toEqual(first);
    await expect(run({ ...input, name: "Other" })).rejects.toThrow("original");
    expect(effects).toEqual(["1"]);
    expect((await run({ action: "history" }, "another")).attempts).toBe(0);
    const replay = { action: "replay", workflowId: first.workflowId, requestId: "two" };
    approved = false;
    await expect(run(replay)).rejects.toThrow("revoked");
    approved = true;
    front = false;
    windowId = "3";
    expect((await run(replay)).verified).toBe(true);
    expect(effects).toEqual(["1", "3"]);
    duplicate = true;
    const failed = await run({ ...input, requestId: "ambiguous", steps: [...input.steps, layout] });
    expect(failed.verified).toBe(false);
    expect(failed.steps).toHaveLength(1);
    expect(effects).toHaveLength(2);
    const history = await run({ action: "history" });
    expect(history).toMatchObject({
      attempts: 3,
      successRate: 2 / 3,
      routines: [{ workflowId: first.workflowId, name: "Report", verifiedRuns: 2 }],
    });
    expect(await run({ action: "history", workflowId: first.workflowId })).toMatchObject({
      latestRun: {
        verified: true,
        steps: [{ kind: "focus", verified: true, elapsedMs: expect.any(Number) }],
      },
    });
    await run({ action: "forget", workflowId: first.workflowId });
    await expect(run({ ...replay, requestId: "three" })).rejects.toThrow("Unknown workflow");
  } finally {
    await store.close();
    await rm(dir, { force: true, recursive: true, maxRetries: 5 });
  }
});
