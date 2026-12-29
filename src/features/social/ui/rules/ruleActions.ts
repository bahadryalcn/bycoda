/** The Host calls behind a rule's switch, its fix button and Delete. React-free. */
import { setAiLevel, type SocialRequest, type StepWait } from "../../model/aiPermissions";
import {
  canChangeRule,
  missingAccess,
  neededAccess,
  replyActivation,
  replyPermissions,
  reviewed,
  seriesActivation,
  seriesPermissions,
  writeRule,
  type LeftBehind,
  type RuleActivation,
} from "../../model/ruleForms";
import type { BoostRule, SocialFeed } from "../../model/publishingKit";
import type { SocialAccount, SocialPermission } from "../../model/social";

import { FEED_NEEDS, FOLLOW_UP_NEEDS, REPEAT_NEEDS, type RuleRow } from "./ruleRows";

import { activationSample, type ProgramDetail } from "../../model/socialProgram";

type Accounts = readonly Pick<SocialAccount, "id" | "grants">[];

/**
 * Runs a write and then reads the rules again, whether it worked or not: a failure can come after
 * a part was stored, or be only a lost answer, so the screen shows what the Host holds.
 */
export async function thenReload<T>(
  work: () => Promise<T>,
  reload: () => Promise<void>,
): Promise<T> {
  try {
    return await work();
  } finally {
    await reload();
  }
}

/** What a rule's project must hold on each of its accounts; a series has its own table. */
function rowPermissions(row: RuleRow): readonly SocialPermission[] {
  switch (row.kind) {
    case "reply":
      return replyPermissions(row.rule.mode);
    case "repeat":
      return REPEAT_NEEDS;
    case "feed":
      return FEED_NEEDS;
    case "follow-up":
      return FOLLOW_UP_NEEDS;
    default:
      return [];
  }
}

function knownAccess(row: RuleRow, accounts: Accounts) {
  if (!row.projectId) return [];
  const needed =
    row.kind === "series"
      ? seriesPermissions(row.rule.steps)
      : new Map(row.accountIds.map((id) => [id, rowPermissions(row)]));
  return missingAccess(accounts, row.projectId, needed);
}

/** The call that turns this rule on, naming the version on screen. */
export function ruleActivation(row: RuleRow): RuleActivation {
  const { id } = row;
  switch (row.kind) {
    case "reply":
      return replyActivation(row.rule);
    case "collect":
      return {
        action: "captureRules.setEnabled",
        input: { id, enabled: true, ...reviewed(row.rule) },
      };
    case "series":
      return seriesActivation(row.rule);
    case "repeat":
      return {
        action: "programs.activate",
        input: { id, expectedRevision: row.rule.revision, confirm: true },
      };
    case "feed":
      return {
        action: "feeds.setEnabled",
        input: { id, enabled: true, expectedUpdatedAt: row.rule.updatedAt },
      };
    case "follow-up":
      return followUpActivation(row.rule);
  }
}

export const followUpActivation = ({
  id,
  updatedAt,
}: Pick<BoostRule, "id" | "updatedAt">): RuleActivation => ({
  action: "boosts.setEnabled",
  input: {
    id,
    enabled: true,
    confirm: "ENABLE_AUTOMATIC_FOLLOW_UPS",
    expectedUpdatedAt: updatedAt,
  },
});

/** What the rule's project may not do yet, for the person to allow before the rule is turned on. */
export async function ruleAccess(request: SocialRequest, row: RuleRow, accounts: Accounts) {
  const activation = ruleActivation(row);
  if (row.kind === "repeat") {
    const detail = await request<ProgramDetail>("programs.status", { id: row.id });
    if (detail.program.revision !== row.rule.revision)
      throw new Error("The repeating post changed. Open it again.");
    const first =
      detail.firstSample ??
      detail.occurrences.find((item) => item.programRevision === row.rule.revision);
    Object.assign(activation.input, activationSample(first));
  }
  const access = await neededAccess(request, activation, knownAccess(row, accounts));
  return { access, activation };
}

/** Turns a rule on, and in the same call allows what the person saw it needs. */
export async function turnRuleOn(
  request: SocialRequest,
  row: RuleRow,
  review: Awaited<ReturnType<typeof ruleAccess>>,
  left?: LeftBehind,
): Promise<void> {
  const {
    access,
    activation: { action, input },
  } = review;
  if (input.id !== undefined && input.id !== row.id) throw new Error("The rule changed.");
  await writeRule(request, action, input, { access, left });
}

export async function turnRuleOff(request: SocialRequest, row: RuleRow): Promise<void> {
  const { id } = row;
  switch (row.kind) {
    case "reply":
      await request("automations.pause", { id, ...reviewed(row.rule) });
      return;
    case "collect":
      await request("captureRules.setEnabled", { id, enabled: false, ...reviewed(row.rule) });
      return;
    case "series":
      await request("sequences.pause", { sequenceId: id, ...reviewed(row.rule) });
      return;
    case "repeat":
      await request("programs.pause", { id });
      return;
    case "feed":
      await turnFeedOff(request, row.rule);
      return;
    case "follow-up":
      await request("boosts.setEnabled", { id, enabled: false });
  }
}

async function turnFeedOff(request: SocialRequest, feed: SocialFeed): Promise<void> {
  const { id, updatedAt } = feed;
  try {
    await request("feeds.setEnabled", { id, enabled: false, expectedUpdatedAt: updatedAt });
  } catch (error) {
    if (!String(error).includes("Unsupported social operation.")) throw error;
    // An older Host has only the whole save. Stopping a feed must work there too.
    const { name, url, projectId, accountIds, mode, template, instructions, signatureId } = feed;
    await request("feeds.save", {
      id,
      name,
      url,
      projectId,
      accountIds,
      mode,
      template,
      ...(instructions ? { instructions } : {}),
      ...(signatureId ? { signatureId } : {}),
      enabled: false,
    });
  }
}

/** Whether this Host can delete the rule; asked before the person confirms anything. */
export const canDeleteRule = (row: RuleRow): boolean =>
  row.kind === "reply" || row.kind === "collect" || row.kind === "series"
    ? canChangeRule(row.rule)
    : true;

/** One write per kind, also for a series that is running. A refusal changed nothing. */
export async function deleteRule(request: SocialRequest, row: RuleRow): Promise<void> {
  switch (row.kind) {
    case "reply":
      await request("automations.delete", { id: row.id, ...reviewed(row.rule) });
      return;
    case "collect":
      await request("captureRules.delete", { id: row.id, ...reviewed(row.rule) });
      return;
    case "series":
      await request("sequences.delete", { sequenceId: row.id, ...reviewed(row.rule) });
      return;
    case "repeat":
      await request("programs.cancel", { id: row.id });
      return;
    case "feed":
      await request("feeds.delete", { id: row.id });
      return;
    case "follow-up":
      await request("boosts.delete", { id: row.id });
  }
}

/** Raises exactly the levels the row names. Access is a reason of its own, with its own button. */
export async function letSeriesSend(
  request: SocialRequest,
  waits: readonly StepWait[],
): Promise<void> {
  for (const { accountId, action } of waits) {
    const result = await setAiLevel(request, {
      accountId,
      action,
      level: "autonomous",
      projectIds: [],
    });
    if (result.error) throw result.error;
  }
}
