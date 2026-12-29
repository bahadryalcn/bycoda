import type { SocialDraft, SocialRule } from "../../../src/features/social/model/social";
import type { SocialServiceInternals } from "../core/social-internals";

export function checkVersion(record: { version?: number }, expected: unknown) {
  if (expected !== undefined && expected !== (record.version ?? 0))
    throw new Error("This rule or message series changed. Refresh and review it again.");
}

/** Version zero is reserved for untouched records created by older Hosts. */
export function matchesRule(draft: SocialDraft, rule: SocialRule) {
  return (
    (draft.ruleVersion ?? 0) === (rule.version ?? 0) &&
    (draft.ruleVersion !== undefined || rule.updatedAt === undefined)
  );
}

export async function assertRuleAuthority(s: SocialServiceInternals, draft: SocialDraft) {
  const id =
    draft.ruleId ??
    draft.generation?.ruleId ??
    (draft.ruleVersion === undefined ? undefined : draft.sourceRuleId);
  if (!id) return;
  const rule = await s.get<SocialRule>("rule", id);
  if (!rule.enabled || !matchesRule(draft, rule))
    throw new Error("Automatic rule was paused or changed.");
}
