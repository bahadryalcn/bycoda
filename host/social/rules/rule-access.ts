import type { SocialPermission } from "../../../src/features/social/model/social";
import type { SocialActionContext } from "../core/social-actions";
import { array, str } from "../core/social-helpers";
import { parseCaptureSource } from "../audience/audience-validation";
import { checkVersion } from "./rule-authority";

type Context = Pick<SocialActionContext, "principal" | "service" | "store">;
type Input = Record<string, unknown>;
type Target = { projectId: string; accountIds: string[]; revision: number };
type Grant = { projectId: string; accountId: string; add: SocialPermission[] };

export function accessChanged(): never {
  throw Object.assign(
    new Error("RULE_ACCESS_CHANGED: This rule or its access changed. Review it again."),
    { code: "RULE_ACCESS_CHANGED" },
  );
}

/** Read the target again inside the writer's transaction. Only missing grants are reviewable. */
export async function ruleAccess(
  { service, principal, store }: Context,
  action: string,
  input: Input,
  program?: Target,
): Promise<Grant[]> {
  const needs = new Map<string, Set<SocialPermission>>();
  let projectId: string | undefined;
  function need(accountId: string, ...permissions: SocialPermission[]) {
    const set = needs.get(accountId) ?? new Set<SocialPermission>();
    for (const permission of permissions) set.add(permission);
    needs.set(accountId, set);
  }
  const id = () => str(input.id, "rule", 300);
  switch (action) {
    case "automations.activate": {
      const rule = (await service.replyRules()).find((item) => item.id === id());
      if (!rule) return accessChanged();
      checkVersion(rule, input.expectedVersion);
      projectId = rule.projectId;
      need(rule.accountId, "read", "draft");
      if (rule.mode === "automatic") need(rule.accountId, "reply");
      break;
    }
    case "sequences.start":
    case "sequences.resume": {
      const series = await store.getRecord(
        "sequence",
        str(input.sequenceId, "message series", 200),
      );
      if (!series) return accessChanged();
      checkVersion(series, input.expectedVersion);
      const list = await store.getList(series.listId);
      if (!list?.projectIds.length)
        throw new Error("Assign the list to a project before starting outreach.");
      projectId = list.projectIds[0];
      for (const step of series.steps) {
        if (step.channel === "email") continue;
        need(
          str(step.accountId, "account", 200),
          "read",
          "draft",
          step.channel === "comment" || step.channel === "mention" ? "comment" : "message",
        );
      }
      break;
    }
    case "captureRules.save":
    case "captureRules.setEnabled": {
      const rule = input.id === undefined ? undefined : await store.getRecord("capture-rule", id());
      checkVersion(rule ?? {}, input.expectedVersion);
      const save = action === "captureRules.save";
      if (!save && !rule) return accessChanged();
      if (input.enabled !== true || rule?.system) return [];
      const source = save ? parseCaptureSource(input.source) : rule?.source;
      const list = await store.getList(
        save ? str(input.targetListId, "list", 300) : rule!.targetListId,
      );
      if (!list) return accessChanged();
      projectId = list.projectIds[0];
      if (!projectId || !source?.accountId) return [];
      need(source.accountId, "read");
      break;
    }
    case "programs.activate": {
      if (!program || program.revision !== input.expectedRevision) return accessChanged();
      projectId = program.projectId;
      for (const accountId of program.accountIds) need(accountId, "draft", "publish");
      break;
    }
    case "boosts.setEnabled": {
      const rule = await store.getRecord("boost-rule", id());
      if (input.enabled !== true) return [];
      if (!rule || rule.updatedAt !== input.expectedUpdatedAt) return accessChanged();
      projectId = rule.projectId;
      need(rule.accountId, "publish", "comment");
      break;
    }
    case "feeds.save":
    case "feeds.setEnabled": {
      const feed = input.id === undefined ? undefined : await store.getRecord("feed", id());
      const toggle = action === "feeds.setEnabled";
      if (
        (toggle || input.expectedUpdatedAt !== undefined) &&
        (!feed || feed.updatedAt !== input.expectedUpdatedAt)
      )
        return accessChanged();
      if (!(input.enabled ?? feed?.enabled ?? true)) return [];
      projectId = toggle ? feed!.projectId : str(input.projectId, "project", 300);
      for (const accountId of toggle ? feed!.accountIds : array(input.accountIds, "accounts"))
        need(accountId, "draft");
      break;
    }
    case "sequences.save":
    case "automations.create":
    case "automations.update":
      return [];
    default:
      throw new Error("Unsupported rule operation.");
  }
  await service.project(principal, projectId);
  const changes: Grant[] = [];
  for (const [accountId, required] of needs) {
    const held = (await service.account(accountId)).grants[projectId] ?? [];
    const add = [...required].filter((permission) => !held.includes(permission));
    if (add.length) changes.push({ projectId, accountId, add });
  }
  return changes;
}

/** Compare as sets, reject duplicate entries and apply only values computed by the Host. */
export async function applyRuleAccess(
  ctx: Context,
  action: string,
  input: Input,
  program?: Target,
) {
  if (input.access !== undefined) ctx.service.owner(ctx.principal);
  const changes = await ruleAccess(ctx, action, input, program);
  checkReviewedAccess(changes, input.access);
  for (const change of changes)
    await ctx.service.call(ctx.principal, "accounts.changeAccess", change);
}

/** Give the agent the exact missing delta before it can open a question. */
export async function checkProposedAccess(
  ctx: Context,
  action: string,
  input: Input,
  program?: Target,
) {
  const needed = await ruleAccess(ctx, action, input, program);
  if (needed.length && input.access === undefined)
    throw new Error(
      "Propose the required access before asking for approval: " + JSON.stringify(needed),
    );
  checkReviewedAccess(needed, input.access);
}

function checkReviewedAccess(changes: Grant[], access: unknown) {
  const reviewed = access === undefined ? [] : access;
  if (!Array.isArray(reviewed) || reviewed.length !== changes.length) return accessChanged();
  const remaining = new Map(changes.map((item) => [item.accountId, item]));
  for (const item of reviewed) {
    const change = remaining.get(item?.accountId);
    if (
      !change ||
      item.projectId !== change.projectId ||
      Object.keys(item).some((key) => !["accountId", "projectId", "add"].includes(key)) ||
      !Array.isArray(item.add) ||
      item.add.length !== change.add.length ||
      !change.add.every((p) => item.add.includes(p))
    )
      return accessChanged();
    remaining.delete(item.accountId);
  }
}
