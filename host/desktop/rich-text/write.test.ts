import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { HostStore } from "../../store";
import { runWorkflowStep, workflowSteps, type WorkflowCall } from "../bypilot-workflow";
import { byPilotWorkflow } from "../bypilot-workflow-history";
import { assertWriteInput } from "./write";

const win = { app: "Editor", id: "42", pid: 7, title: "Draft", foreground: true };
const step = { kind: "write", app: win.app, text: "Türkiye", timeoutMs: 100 } as const;
const settled = {
  state: "settled",
  requestId: "id",
  retry: "unsafe",
  ok: true,
  delivery: "delivered_unverified",
} as const;
const ocr = (fullText: string) =>
  ({
    ocr: { engine: "native", scope: "window", fullText, matches: [], width: 800, height: 800 },
  }) as const;

it("bounds writes, preserves whitespace and separates transfer from destructive write modes", () => {
  expect(workflowSteps.parse([{ ...step, text: " ".repeat(10000) }])[0]).toHaveProperty(
    "text",
    " ".repeat(10000),
  );
  for (const change of [
    { text: "" },
    { text: "\0" },
    { text: "a".repeat(10001) },
    { mode: "replace" },
  ])
    expect(workflowSteps.safeParse([{ ...step, ...change }]).success).toBe(false);
});

it("requires the native window identity and forbids coordinate writes", () => {
  const input = {
    action: "write",
    app: win.app,
    windowId: win.id,
    pid: win.pid,
    expectedTitle: win.title,
    target: "window",
    writeMode: "append",
    text: step.text,
  };
  expect(() => assertWriteInput(input)).not.toThrow();
  for (const change of [
    { pid: undefined },
    { expectedTitle: "" },
    { x: 0 },
    { target: "screen" },
    { writeMode: "replace" },
  ])
    expect(() => assertWriteInput({ ...input, ...change })).toThrow("Invalid");
});

it.each(["win32", "darwin"] as const)(
  "focuses once, pins native identity and trusts only the document's own text on %s",
  async (platform) => {
    const effects: unknown[] = [];
    const call: WorkflowCall = async (tool, args) => {
      if (tool === "desktop.windows.list")
        return { windows: [{ ...win, foreground: effects.length > 0 }] };
      if (tool === "desktop.ocr")
        return { ocr: { ...ocr(effects.length === 2 ? "A Türkiye" : "A").ocr, matches: [] } };
      effects.push(args);
      return { operation: { ...settled, delivery: "delivered_verified" } };
    };
    expect(await runWorkflowStep(step, "id", call, platform)).toMatchObject({
      verified: true,
      delivery: "delivered_verified",
      evidence: "accessibility-text",
    });
    expect(effects).toEqual([
      { app: "Editor", windowId: "42", action: "focus", requestId: "id-focus" },
      {
        app: "Editor",
        windowId: "42",
        action: "write",
        requestId: "id",
        target: "window",
        expectedTitle: "Draft",
        pid: 7,
        writeMode: "insert-at-caret",
        text: step.text,
      },
    ]);
  },
);

it.each(["insert-at-caret", "append", "replace-all"] as const)(
  "never verifies %s from text seen on screen",
  async (mode) => {
    let writes = 0;
    const call: WorkflowCall = async (tool) => {
      if (tool === "desktop.windows.list") return { windows: [win] };
      if (tool === "desktop.ocr")
        return { ocr: { ...ocr(writes ? "aTürkiyeb" : "ab").ocr, matches: [] } };
      writes++;
      return { operation: settled };
    };
    expect(await runWorkflowStep({ ...step, mode }, "id", call, "darwin")).toMatchObject({
      verified: false,
      delivery: "delivered_unverified",
    });
    expect(writes).toBe(1);
  },
);

it("tells the assistant to report an append whose position is unknown", async () => {
  const call: WorkflowCall = async (tool) =>
    tool === "desktop.windows.list"
      ? { windows: [win] }
      : { operation: { ...settled, errorCode: "append_position_unconfirmed" } };
  expect(await runWorkflowStep({ ...step, mode: "append" }, "id", call, "darwin")).toMatchObject({
    verified: false,
    delivery: "delivered_unverified",
    evidence: "append-position-unconfirmed",
    message: expect.stringContaining("Tell the owner"),
  });
});

it.each([{ pid: 8 }, { id: "51" }, { title: "Other" }, { foreground: false }])(
  "stops before replacement on changed target %o",
  async (change) => {
    let reads = 0,
      writes = 0;
    const call: WorkflowCall = async (tool) => {
      if (tool === "desktop.windows.list")
        return { windows: [++reads < 3 ? win : { ...win, ...change }] };
      writes++;
      return {};
    };
    expect(
      await runWorkflowStep({ ...step, mode: "replace-all" }, "id", call, "darwin"),
    ).toMatchObject({ delivery: "not_delivered" });
    expect(writes).toBe(0);
  },
);

it.each([
  "duplicate",
  "unknown",
  "refused",
  "replace-all",
  "failed-restore",
  "changed-after",
  "unsettled",
])("never retries or overstates delivery (%s)", async (scenario) => {
  let writes = 0;
  const call: WorkflowCall = async (tool) => {
    if (tool === "desktop.windows.list")
      return {
        windows: [scenario === "changed-after" && writes ? { ...win, title: "Other" } : win],
      };
    if (tool === "desktop.ocr") return { ocr: { ...ocr(step.text).ocr, matches: [] } };
    writes++;
    if (scenario === "unknown") throw new Error(step.text);
    if (scenario === "unsettled") return {};
    if (scenario === "refused")
      return {
        operation: {
          ...settled,
          ok: false,
          delivery: "not_delivered",
          errorCode: "clipboard_preserved",
        },
      };
    if (scenario === "failed-restore")
      return { operation: { ...settled, ok: false, errorCode: "clipboard_restore_failed" } };
    return { operation: settled };
  };
  const report = await runWorkflowStep(
    { ...step, mode: scenario === "replace-all" ? "replace-all" : "append" },
    "id",
    call,
    "win32",
  );
  expect(report).toMatchObject({
    verified: false,
    delivery: scenario === "refused" ? "not_delivered" : "delivered_unverified",
  });
  expect(JSON.stringify(report)).not.toContain(step.text);
  expect(writes).toBe(1);
});

it("journals write retries and never saves document text as a replayable routine", async () => {
  const dir = await mkdtemp(join(tmpdir(), "write-workflow-"));
  const store = new HostStore(join(dir, "host.db"));
  let writes = 0;
  const call: WorkflowCall = async (tool) => {
    if (tool === "desktop.windows.list") return { windows: [win] };
    if (tool === "desktop.ocr") throw new Error("no capture permission");
    writes++;
    return { operation: { ...settled, delivery: "delivered_verified" } };
  };
  const run = async (input: unknown) =>
    JSON.parse(
      (
        await byPilotWorkflow(input, {
          store,
          owner: "owner",
          call,
          platform: "win32",
          approveApp: async () => {},
          check: async () => {},
        })
      ).dataJson,
    );
  try {
    const input = { action: "run", requestId: "id", steps: [step] };
    const first = await run(input);
    expect(first).toMatchObject({ verified: true, steps: [{ evidence: "accessibility-text" }] });
    expect(JSON.stringify(first)).not.toContain(step.text);
    expect(await run(input)).toEqual(first);
    await expect(run({ ...input, steps: [{ ...step, text: "changed" }] })).rejects.toThrow(
      "original",
    );
    expect(writes).toBe(1);
    expect((await run({ action: "history" })).routines).toEqual([]);
  } finally {
    await store.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  }
});
