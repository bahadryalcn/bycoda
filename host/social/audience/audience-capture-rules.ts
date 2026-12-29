import { checkVersion } from "../rules/rule-authority";
import { applyRuleAccess } from "../rules/rule-access";
import { randomUUID } from "node:crypto";
import type { CaptureRule } from "../../../src/features/social/model/audience";
import { exact, str } from "../core/social-helpers";
import type { SocialActionContext } from "../core/social-actions";
import {
  assertListVisible,
  chargeAutonomy,
  readableAccountIds,
  requireAutonomy,
} from "./audience-access";
import {
  parseCaptureAction,
  parseCaptureFilter,
  parseCaptureSource,
  parseCursor,
  parseLimit,
} from "./audience-validation";

/** Accounts a rule reads from: its own account, or every readable account for the system rule. */
async function ruleAccounts(ctx: SocialActionContext, rule: CaptureRule): Promise<string[]> {
  if (!rule.source.accountId) return await readableAccountIds(ctx);
  await ctx.service.access(ctx.principal, rule.source.accountId, "read");
  return [rule.source.accountId];
}

/** captureRules.list: rules of accounts the principal can read. */
export async function listRules(ctx: SocialActionContext, input: Record<string, unknown>) {
  exact(input, ["cursor", "limit"]);
  const page = await ctx.store.listRecords("capture-rule", {
    cursor: parseCursor(input.cursor),
    limit: parseLimit(input.limit, 200, 50),
  });
  const readable = new Set(await readableAccountIds(ctx));
  const items =
    ctx.principal.kind === "owner"
      ? page.items
      : page.items.filter((rule) => !rule.source.accountId || readable.has(rule.source.accountId));
  for (const item of items) {
    await describePost(ctx, item);
    const source = item.source;
    if (source.kind === "own_post_comments" && source.accountId && source.postRef)
      item.postLabel = await ctx.store.capturePostLabel(source.accountId, source.postRef);
  }
  return { items, ...(page.next ? { next: page.next } : {}) };
}

/**
 * captureRules.save: a rule fills one static list from one account. Only the owner or autonomy
 * "audience" can save. The system Commenters rule may only be switched on or off.
 */
async function saveRuleInTransaction(ctx: SocialActionContext, input: Record<string, unknown>) {
  exact(input, [
    "expectedVersion",
    "access",
    "id",
    "name",
    "enabled",
    "source",
    "filter",
    "targetListId",
    "action",
  ]);
  const id = input.id === undefined ? randomUUID() : str(input.id, "rule", 300);
  const previous = await ctx.store.getRecord("capture-rule", id);
  if (
    input.id !== undefined &&
    !previous &&
    (input.expectedVersion !== undefined || (await ctx.store.getSetting("capture.deleted:" + id)))
  )
    throw new Error("Collect rule not found.");
  checkVersion(previous ?? {}, input.expectedVersion);
  if (previous?.system) {
    if (
      Object.keys(input).some(
        (key) => key !== "id" && key !== "enabled" && key !== "expectedVersion",
      )
    )
      throw new Error("The system Commenters rule can only be turned on or off.");
    return await setEnabledOf(ctx, previous, input.enabled === true);
  }
  if (previous) await requireAutonomy(ctx, await ruleAccounts(ctx, previous), "audience");
  const source = parseCaptureSource(input.source);
  await ctx.service.access(ctx.principal, source.accountId, "read");
  const targetListId = str(input.targetListId, "list", 300);
  const list = await ctx.store.getList(targetListId);
  if (!list) throw new Error("List not found.");
  if (list.kind !== "static") throw new Error("Choose a static list for this collect rule.");
  assertListVisible(ctx, list);
  const action = parseCaptureAction(input.action);
  await checkSequenceList(ctx, { action, targetListId });
  await applyRuleAccess(ctx, "captureRules.save", input);
  const enabled = input.enabled === true;
  await requireAutonomy(ctx, [source.accountId], "audience");
  const rule: CaptureRule = {
    version: (previous?.version ?? 0) + 1,
    ...(enabled ? { activatedAt: ctx.now() } : {}),
    id,
    name: str(input.name, "rule name", 120),
    enabled,
    source,
    filter: parseCaptureFilter(input.filter),
    targetListId,
    ...(action ? { action } : {}),
    createdAt: previous?.createdAt ?? ctx.now(),
  };
  await describePost(ctx, rule);
  const saved = await ctx.store.putRecord("capture-rule", id, rule);
  await chargeAutonomy(ctx, [source.accountId], "audience", 1);
  return saved;
}

async function checkSequenceList(
  ctx: SocialActionContext,
  rule: Pick<CaptureRule, "action" | "targetListId">,
) {
  if (rule.action?.kind !== "enroll") return;
  const sequence = await ctx.store.getRecord("sequence", rule.action.sequenceId);
  if (!sequence) throw new Error("Message series not found.");
  if (sequence.listId !== rule.targetListId)
    throw new Error("Choose a message series that uses the same list as this collect rule.");
}
/** Access check first (non-owners), then autonomy when switching on. */
async function setEnabledOf(ctx: SocialActionContext, rule: CaptureRule, enabled: boolean) {
  const accounts = await ruleAccounts(ctx, rule);
  if (enabled) {
    await checkSequenceList(ctx, rule);
    await requireAutonomy(ctx, accounts, "audience");
  }
  await describePost(ctx, rule);
  return await ctx.store.putRecord("capture-rule", rule.id, {
    ...rule,
    enabled,
    version: (rule.version ?? 0) + 1,
    ...(enabled && !rule.enabled ? { activatedAt: ctx.now() } : {}),
  });
}

/** captureRules.setEnabled: turning a rule on needs owner or autonomy "audience"; turning it off does not. */
async function toggleInTransaction(ctx: SocialActionContext, input: Record<string, unknown>) {
  exact(input, ["id", "enabled", "expectedVersion", "access"]);
  if (typeof input.enabled !== "boolean") throw new Error("Invalid enabled flag.");
  const rule = await ctx.store.getRecord("capture-rule", str(input.id, "rule", 300));
  if (!rule) throw new Error("Collect rule not found.");
  checkVersion(rule, input.expectedVersion);
  await applyRuleAccess(ctx, "captureRules.setEnabled", input);
  return await setEnabledOf(ctx, rule, input.enabled);
}

/** captureRules.delete: the system Commenters rule cannot be deleted, only switched off. */
async function deleteInTransaction(ctx: SocialActionContext, input: Record<string, unknown>) {
  exact(input, ["id", "expectedVersion"]);
  const rule = await ctx.store.getRecord("capture-rule", str(input.id, "rule", 300));
  if (!rule) return { deleted: false };
  checkVersion(rule, input.expectedVersion);
  if (rule.system)
    throw new Error("The system Commenters rule cannot be deleted. Turn it off instead.");
  const accounts = await ruleAccounts(ctx, rule);
  await requireAutonomy(ctx, accounts, "audience");
  const deleted = await ctx.store.deleteRecord("capture-rule", rule.id);
  await ctx.store.putSetting("capture.deleted:" + rule.id, "1");
  await chargeAutonomy(ctx, accounts, "audience", 1);
  return { deleted };
}

async function describePost(ctx: SocialActionContext, rule: CaptureRule) {
  const source = rule.source;
  if (source.kind !== "own_post_comments" || !source.postRef) return;
  if (!source.accountId || !(await ctx.store.resolveCapturePost(source.accountId, source.postRef)))
    rule.statusReason = "Post could not be resolved. No one will be collected.";
  else delete rule.statusReason;
}
export function saveRule(ctx: SocialActionContext, input: Record<string, unknown>) {
  return ctx.store.transaction(() => saveRuleInTransaction(ctx, input));
}
export function setRuleEnabled(ctx: SocialActionContext, input: Record<string, unknown>) {
  return ctx.store.transaction(() => toggleInTransaction(ctx, input));
}
export function deleteRule(ctx: SocialActionContext, input: Record<string, unknown>) {
  return ctx.store.transaction(() => deleteInTransaction(ctx, input));
}
