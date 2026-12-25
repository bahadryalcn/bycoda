import { createHash } from "node:crypto";
import { z } from "zod";
import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { DESKTOP_SNAP_POSITIONS } from "../../src/shared/model/host-contracts/desktop-control";
import type { HostStore } from "../store";
import { writeModes } from "./rich-text/write";
import {
  runWorkflowStep,
  workflowSteps,
  type WorkflowCall,
  type WorkflowStep,
} from "./bypilot-workflow";

const text = { type: "string", minLength: 1, maxLength: 200 };
export const workflowTool = {
  type: "object",
  additionalProperties: false,
  required: ["action"],
  properties: {
    action: { type: "string", enum: ["run", "history", "replay", "forget"] },
    requestId: {
      ...text,
      description: "Required for run and replay. Use one new id per intended execution.",
    },
    name: {
      ...text,
      description: "Optional label for a new routine. Do not put document contents here.",
    },
    workflowId: {
      ...text,
      description: "Use the id from a verified history entry for replay or forget.",
    },
    steps: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind"],
        properties: {
          kind: {
            type: "string",
            enum: ["focus", "layout", "space", "wait", "watch", "transfer", "write"],
          },
          text: {
            ...text,
            maxLength: 10000,
            description:
              "Required for write. Plain document text only. Never supply credentials. Runs containing write cannot be replayed.",
          },
          app: {
            ...text,
            description:
              "Exact app, required except for space. For transfer this is the destination with an editable field ready.",
          },
          title: { ...text, description: "Unique window title or title fragment." },
          monitor: {
            type: "integer",
            minimum: 0,
            maximum: 15,
            description: "Required for layout with position.",
          },
          position: { type: "string", enum: DESKTOP_SNAP_POSITIONS },
          direction: {
            type: "string",
            enum: ["previous", "next", "create"],
            description: "Virtual desktop navigation. Create is Windows only.",
          },
          sourceApp: text,
          sourceTitle: text,
          field: {
            ...text,
            description:
              "Required for transfer. Exact accessible name of the destination text field.",
          },
          mode: {
            type: "string",
            enum: ["replace", ...writeModes],
            description:
              "Write defaults to insert-at-caret. Use append for the end or replace-all only on explicit request. Transfer uses append or replace.",
          },
          query: {
            ...text,
            description:
              "wait: text to appear. transfer: exact starting label of one visible source line.",
          },
          timeoutMs: { type: "integer", minimum: 100, maximum: 15000 },
        },
      },
    },
  },
};

const id = z.string().trim().min(1).max(200);
const workflowId = z.string().regex(/^[0-9a-f]{64}$/);
const inputSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("history"), workflowId: workflowId.optional() }),
  z.strictObject({ action: z.literal("forget"), workflowId }),
  z.strictObject({
    action: z.literal("run"),
    requestId: id,
    name: id.optional(),
    steps: workflowSteps,
  }),
  z.strictObject({ action: z.literal("replay"), requestId: id, workflowId }),
]);
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const elapsed = (start: number) => Math.max(0, Math.round(elapsedSince(start)));
const result = (data: unknown) => ({ dataJson: JSON.stringify(data) });
type RunContext = {
  store: HostStore;
  owner: string;
  call: WorkflowCall;
  check: () => Promise<void>;
  approveApp: (app: string) => Promise<void>;
  platform: NodeJS.Platform;
};

/** A task id reserves a run before the first input. A crash or revoked grant
 * never turns an unresolved run into permission to replay it. Only selectors
 * from successful runs are reusable, never captured text, handles or grants. */
export async function byPilotWorkflow(raw: unknown, ctx: RunContext) {
  const input = inputSchema.parse(raw);
  const { store, owner, check } = ctx;
  await check();
  await store.ready;
  await store.db.scope(() =>
    store.db.exec(
      "CREATE TABLE IF NOT EXISTS bypilot_runs(owner TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL, routine TEXT NOT NULL, report TEXT, PRIMARY KEY(owner,request));" +
        "CREATE TABLE IF NOT EXISTS bypilot_routines(owner TEXT NOT NULL, routine TEXT NOT NULL, name TEXT, steps TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY(owner,routine));",
    ),
  );
  if (input.action === "history") {
    if (input.workflowId) {
      const row = await store.db
        .prepare(
          "SELECT name,steps,(SELECT report FROM bypilot_runs WHERE owner=r.owner AND routine=r.routine ORDER BY rowid DESC LIMIT 1) AS latest FROM bypilot_routines r WHERE owner=? AND routine=?",
        )
        .get(owner, input.workflowId);
      await check();
      if (!row) throw new Error("Unknown workflow for this conversation.");
      return result({
        workflowId: input.workflowId,
        name: row.name,
        steps: workflowSteps.parse(JSON.parse(String(row.steps))),
        latestRun: row.latest
          ? JSON.parse(String(row.latest))
          : { state: "unknown", verified: false },
      });
    }
    const list = await store.db
      .prepare(
        "SELECT routine,name,steps,updated FROM bypilot_routines WHERE owner=? ORDER BY updated DESC LIMIT 20",
      )
      .all(owner);
    const recent = await store.db
      .prepare(
        "SELECT routine,report FROM bypilot_runs WHERE owner=? ORDER BY rowid DESC LIMIT 100",
      )
      .all(owner);
    const reports = recent.map((row) =>
      row.report
        ? (JSON.parse(String(row.report)) as { verified: boolean; elapsedMs: number })
        : undefined,
    );
    const completed = reports.filter((r) => r?.verified).length;
    await check();
    return result({
      attempts: reports.length,
      verified: completed,
      unresolved: reports.filter((r) => !r).length,
      successRate: reports.length ? completed / reports.length : null,
      recent: reports.slice(0, 10).map((r, i) => ({
        workflowId: recent[i].routine,
        verified: r?.verified ?? false,
        elapsedMs: r?.elapsedMs,
      })),
      routines: list.map((row) => ({
        workflowId: row.routine,
        name: row.name,
        updatedAt: row.updated,
        steps: workflowSteps.parse(JSON.parse(String(row.steps))).map((step) => step.kind),
        verifiedRuns: recent.filter((r, i) => r.routine === row.routine && reports[i]?.verified)
          .length,
      })),
    });
  }
  if (input.action === "forget") {
    await check();
    await store.transaction(
      () =>
        store.db
          .prepare("DELETE FROM bypilot_routines WHERE owner=? AND routine=?")
          .run(owner, input.workflowId),
      "critical",
    );
    return result({ forgotten: input.workflowId });
  }
  const fingerprint = digest(input);
  const request = input.requestId;
  const reserved = await store.transaction(async () => {
    const existing = await store.db
      .prepare("SELECT fingerprint,report FROM bypilot_runs WHERE owner=? AND request=?")
      .get(owner, request);
    if (existing) {
      if (existing.fingerprint !== fingerprint)
        throw new Error("A workflow retry must preserve the original request.");
      return {
        prior: existing.report
          ? String(existing.report)
          : JSON.stringify({ state: "unknown", verified: false, retry: "unsafe" }),
      };
    }
    let steps: WorkflowStep[];
    if (input.action === "run") steps = input.steps;
    else {
      const row = await store.db
        .prepare("SELECT steps FROM bypilot_routines WHERE owner=? AND routine=?")
        .get(owner, input.workflowId);
      if (!row) throw new Error("Unknown workflow for this conversation.");
      steps = workflowSteps.parse(JSON.parse(String(row.steps)));
      if (digest(steps) !== input.workflowId) throw new Error("Saved workflow identity changed.");
    }
    const routine = digest(steps);
    await store.db
      .prepare("INSERT INTO bypilot_runs(owner,request,fingerprint,routine) VALUES(?,?,?,?)")
      .run(owner, request, fingerprint, routine);
    return { steps, routine };
  }, "critical");
  await check();
  if (reserved.prior !== undefined) return { dataJson: reserved.prior };
  const { steps, routine } = reserved;
  const start = monotonicNow();
  const records: { kind: string; verified: boolean; elapsedMs: number; evidence: string }[] = [];
  const call: WorkflowCall = async (tool, args) => {
    await check();
    const response = await ctx.call(tool, args);
    await check();
    return response;
  };
  let error: string | undefined;
  for (const [index, step] of steps.entries()) {
    const at = monotonicNow();
    try {
      await check();
      if ("app" in step) await ctx.approveApp(step.app);
      if ("sourceApp" in step) await ctx.approveApp(step.sourceApp);
      const receipt = await runWorkflowStep(
        step,
        "workflow-" + digest([owner, request, index]),
        call,
        ctx.platform,
      );
      records.push({ kind: step.kind, elapsedMs: elapsed(at), ...receipt });
      if (!receipt.verified) break;
    } catch (reason) {
      records.push({
        kind: step.kind,
        verified: false,
        evidence: "stopped",
        elapsedMs: elapsed(at),
      });
      error =
        step.kind !== "write" && reason instanceof Error
          ? reason.message.slice(0, 300)
          : "Desktop task stopped.";
      break;
    }
  }
  const verified = records.length === steps.length && records.every((step) => step.verified);
  const report = {
    workflowId: routine,
    verified,
    elapsedMs: elapsed(start),
    steps: records,
    retry: "unsafe",
  };
  await check();
  await store.transaction(async () => {
    await store.db
      .prepare("UPDATE bypilot_runs SET report=? WHERE owner=? AND request=?")
      .run(JSON.stringify(report), owner, request);
    if (verified && input.action === "run" && !steps.some((step) => step.kind === "write")) {
      await store.db
        .prepare(
          "INSERT INTO bypilot_routines(owner,routine,name,steps,updated) VALUES(?,?,?,?,?) ON CONFLICT(owner,routine) DO UPDATE SET updated=excluded.updated,name=COALESCE(excluded.name,bypilot_routines.name)",
        )
        .run(owner, routine, input.name ?? null, JSON.stringify(steps), Date.now());
    }
  }, "critical");
  await check();
  return result({ ...report, error });
}
