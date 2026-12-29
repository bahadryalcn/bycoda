import { checkVersion } from "../rules/rule-authority";
import { applyRuleAccess } from "../rules/rule-access";
import type { Sequence } from "../../../src/features/social/model/outreach";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { exact, str } from "../core/social-helpers";
import { HOUR_MS, pageInput } from "./outreach-input";
import { readStats, type OutreachStatMetric } from "./outreach-pacing";
import {
  enrollMembers,
  parseSequence,
  recordStart,
  requireEmailStepAccount,
} from "./outreach-sequences";

async function requireSequence(ctx: SocialActionContext, id: string): Promise<Sequence> {
  const sequence = await ctx.store.getRecord("sequence", id);
  if (!sequence) throw new Error("Message series not found.");
  return sequence;
}

/** Every sequence, page by page. Used for the overview totals only. */
async function allSequences(ctx: SocialActionContext): Promise<Sequence[]> {
  const all: Sequence[] = [];
  let cursor: string | undefined;
  do {
    const page = await ctx.store.listRecords("sequence", { cursor, limit: 200 });
    all.push(...page.items);
    cursor = page.next;
  } while (cursor);
  return all;
}

function resolveHold(ctx: SocialActionContext, input: Record<string, unknown>, remove: boolean) {
  return ctx.store.transaction(async () => {
    exact(input, remove ? ["id", "reviewId"] : ["id", "reviewId", "confirm"]);
    const row = await ctx.store.getEnrollment(str(input.id, "enrollment", 500));
    if (row?.status !== "failed" || row.reviewId !== str(input.reviewId, "review", 200))
      throw new Error("This review changed. Refresh the series.");
    const series = await requireSequence(ctx, row.sequenceId);
    const step = series.steps[row.stepIndex - (row.deliveryUncertain ? 1 : 0)];
    if (
      row.reviewVersion !== (series.version ?? 0) ||
      (row.reviewState === "missing" ? !remove : !step || step.id !== row.reviewStepId)
    )
      throw new Error("This review changed. Refresh the series.");
    if (!remove && row.deliveryUncertain && input.confirm !== true)
      throw new Error(
        "Confirm skipping this step. Delivery is uncertain and it will not be sent again.",
      );
    const next = remove ? undefined : series.steps[row.stepIndex];
    const now = ctx.now();
    return ctx.store.putEnrollment({
      ...row,
      reviewId: undefined,
      reviewStepId: undefined,
      reviewVersion: undefined,
      reviewMessage: undefined,
      reviewState: undefined,
      reviewPersonalize: undefined,
      dispatchMessage: undefined,
      reviewReason: undefined,
      deliveryUncertain: undefined,
      lastJobId: undefined,
      status: remove ? "stopped" : next ? "active" : "done",
      nextAt: next ? now + (row.deliveryUncertain ? next.delayHours * HOUR_MS : 0) : undefined,
      updatedAt: now,
    });
  });
}

async function requireAgentOutreach(ctx: SocialActionContext, sequence: Sequence) {
  if (ctx.principal.kind === "owner") return;
  const list = await ctx.store.getList(sequence.listId);
  if (!ctx.principal.projectId || list?.projectIds[0] !== ctx.principal.projectId)
    throw new Error("This project does not own the list.");
  for (const step of sequence.steps) {
    const accountId = str(step.accountId, "account", 200);
    if (step.channel !== "email") await ctx.service.access(ctx.principal, accountId, "read");
    const decision = await ctx.service.authorizeAutonomous({
      accountId,
      action: "outreach",
      principal: ctx.principal,
    });
    if (decision.mode !== "autonomous")
      throw new Error(
        "Outreach must be set to autonomous for every account in this message series.",
      );
  }
}
function startSequence(ctx: SocialActionContext, input: Record<string, unknown>, resume = false) {
  return ctx.store.transaction(async () => {
    exact(input, ["sequenceId", "expectedVersion", "access"]);
    const sequence = await requireSequence(ctx, str(input.sequenceId, "message series", 200));
    checkVersion(sequence, input.expectedVersion);
    await applyRuleAccess(ctx, resume ? "sequences.resume" : "sequences.start", input);
    if (sequence.status === "active") return { sequence, enrolled: 0 };
    if (resume && sequence.status !== "paused")
      throw new Error("Only paused message series can resume.");
    if (sequence.status === "done") throw new Error("This message series is finished.");
    const list = await ctx.store.getList(sequence.listId);
    if (!list) throw new Error("List not found.");
    if (!list.projectIds.length)
      throw new Error("Assign the list to a project before starting outreach.");
    // Older email accounts may lack an unsubscribe link; such a sequence never starts.
    for (const step of sequence.steps)
      if (step.channel === "email") await requireEmailStepAccount(ctx.store, step.accountId);
    await requireAgentOutreach(ctx, sequence);
    const now = ctx.now();
    const enrolled = resume ? 0 : await enrollMembers({ store: ctx.store, now }, sequence, list);
    await recordStart(ctx.store, sequence.id, now);
    const active: Sequence = {
      ...sequence,
      version: (sequence.version ?? 0) + 1,
      activatedAt: now,
      status: "active",
    };
    await ctx.store.putRecord("sequence", active.id, active);
    return { sequence: active, enrolled };
  });
}
export const sequenceActions: SocialActionModule = {
  "sequences.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["cursor", "limit"]);
      return await ctx.store.listRecords("sequence", pageInput(input));
    },
  },
  "sequences.save": {
    readOnly: false,
    ownerOnly: false,
    tool: true,
    run: (ctx, input) =>
      ctx.store.transaction(async () => {
        exact(input, [
          "id",
          "name",
          "listId",
          "steps",
          "pacing",
          "status",
          "expectedVersion",
          "access",
        ]);
        const existing =
          input.id === undefined
            ? undefined
            : await requireSequence(ctx, str(input.id, "message series", 200));
        checkVersion(existing ?? {}, input.expectedVersion);
        await applyRuleAccess(ctx, "sequences.save", input);
        const sequence = await parseSequence(input, {
          store: ctx.store,
          service: ctx.service,
          principal: ctx.principal,
          now: ctx.now(),
          ...(existing ? { existing } : {}),
        });
        if (existing) await requireAgentOutreach(ctx, existing);
        await requireAgentOutreach(ctx, sequence);
        if (existing && existing.listId !== sequence.listId)
          await ctx.store.stopEnrollments(sequence.id, ctx.now());
        return await ctx.store.putRecord("sequence", sequence.id, sequence);
      }),
  },
  "sequences.start": {
    readOnly: false,
    ownerOnly: false,
    tool: true,
    run: (ctx, input) => startSequence(ctx, input),
  },
  "sequences.resume": {
    readOnly: false,
    ownerOnly: false,
    tool: true,
    run: (ctx, input) => startSequence(ctx, input, true),
  },
  "sequences.pause": {
    readOnly: false,
    ownerOnly: false,
    tool: true,
    run: (ctx, input) =>
      ctx.store.transaction(async () => {
        exact(input, ["sequenceId", "expectedVersion"]);
        const sequence = await requireSequence(ctx, str(input.sequenceId, "message series", 200));
        checkVersion(sequence, input.expectedVersion);
        if (sequence.status !== "active") return sequence;
        await ctx.store.pauseEnrollments(sequence.id, ctx.now());
        return ctx.store.putRecord("sequence", sequence.id, {
          ...sequence,
          version: (sequence.version ?? 0) + 1,
          status: "paused",
        });
      }),
  },
  "sequences.delete": {
    readOnly: false,
    ownerOnly: true,
    run: (ctx, input) =>
      ctx.store.transaction(async () => {
        exact(input, ["sequenceId", "expectedVersion"]);
        const id = str(input.sequenceId, "message series", 200);
        const sequence = await ctx.store.getRecord("sequence", id);
        if (!sequence) return { deleted: false };
        checkVersion(sequence, input.expectedVersion);
        let cursor: string | undefined;
        do {
          const page = await ctx.store.listRecords("capture-rule", { cursor, limit: 200 });
          const rule = page.items.find(
            (item) => item.action?.kind === "enroll" && item.action.sequenceId === id,
          );
          if (rule) throw new Error(`The rule "${rule.name}" adds people to this message series.`);
          cursor = page.next;
        } while (cursor);
        await ctx.store.stopEnrollments(id, ctx.now());
        return { deleted: await ctx.store.deleteRecord("sequence", id) };
      }),
  },
  "sequences.stats": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["sequenceId"]);
      if (input.sequenceId !== undefined) {
        const sequence = await requireSequence(ctx, str(input.sequenceId, "message series", 200));
        return { sequenceId: sequence.id, ...(await readStats(ctx.store, sequence.id)) };
      }
      const totals: Record<OutreachStatMetric, number> = {
        sent: 0,
        replied: 0,
        positive: 0,
        optedOut: 0,
        failed: 0,
      };
      for (const sequence of await allSequences(ctx)) {
        const stats = await readStats(ctx.store, sequence.id);
        for (const metric of Object.keys(totals) as OutreachStatMetric[])
          totals[metric] += stats[metric];
      }
      return totals;
    },
  },
  "enrollments.continue": {
    readOnly: false,
    ownerOnly: true,
    run: (ctx, input) => resolveHold(ctx, input, false),
  },
  "enrollments.remove": {
    readOnly: false,
    ownerOnly: true,
    run: (ctx, input) => resolveHold(ctx, input, true),
  },
  "enrollments.list": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    run: async (ctx, input) => {
      exact(input, ["sequenceId", "cursor", "limit"]);
      const sequenceId = str(input.sequenceId, "message series", 200);
      return await ctx.store.listEnrollments({ sequenceId, ...pageInput(input) });
    },
  },
};
