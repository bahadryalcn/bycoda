import type { SocialPrincipal } from "../social";
import type { SocialServiceInternals } from "../core/social-internals";
import type { SocialProjectProfile } from "../../../src/features/social/model/social";
import { readSocialRecord } from "../store/social-audience-store";
import { str, exact } from "../core/social-helpers";

/** Persist the revocation even for readers that do not understand rule versions. */
export async function invalidateAnswers(s: SocialServiceInternals, id: string) {
  const reason = "The reply rule changed or stopped. Review this answer before sending.";
  await s.store.db
    .prepare(`UPDATE social_jobs SET status='cancelled',
    value=json_set(value,'$.status','cancelled','$.error',?)
    WHERE (json_extract(value,'$.ruleId')=? OR json_extract(value,'$.draftId') IN (
      SELECT id FROM social_records WHERE kind='draft'
        AND (json_extract(value,'$.sourceRuleId')=? OR json_extract(value,'$.generation.ruleId')=?)
    )) AND status IN ('queued','review','running')
    AND json_extract(value,'$.dispatchedAt') IS NULL`)
    .run(reason, id, id, id);
  await s.store.db
    .prepare(`UPDATE social_records SET value=CASE WHEN json_extract(value,'$.generation') IS NULL
     THEN json_set(value,'$.reviewReason',?) ELSE json_set(value,'$.generation.status','review','$.reviewReason',?) END
    WHERE kind='draft' AND (json_extract(value,'$.ruleId')=? OR json_extract(value,'$.generation.ruleId')=?)
      AND (json_extract(value,'$.ruleId') IS NOT NULL OR json_extract(value,'$.generation.status') IN ('queued','running'))
      AND NOT EXISTS(SELECT 1 FROM social_jobs_all j WHERE json_extract(j.value,'$.draftId')=social_records.id AND (j.status='succeeded' OR json_extract(j.value,'$.dispatchedAt') IS NOT NULL))`)
    .run(reason, reason, id, id);
}

export async function mergeRuleFacts(
  s: SocialServiceInternals,
  p: SocialPrincipal,
  projectId: string,
  raw: unknown,
) {
  s.owner(p);
  if (!Array.isArray(raw) || raw.length > 100) throw new Error("Invalid public facts.");
  if (!raw.length) return;
  const project = await s.project(p, projectId);
  const current = await readSocialRecord<SocialProjectProfile>(s.store, "profile", projectId);
  const facts = [...(current?.facts ?? [])];
  for (const fact of raw) {
    if (!fact || typeof fact !== "object") throw new Error("Invalid fact.");
    const id = str(fact.id, "fact ID", 200);
    const previous = facts.find((item) => item.id === id);
    if (previous) {
      if (
        previous.text !== fact.text ||
        previous.topic !== fact.topic ||
        previous.source !== fact.source
      )
        throw new Error("This fact changed. Review the current project knowledge.");
    } else facts.push(fact);
  }
  return {
    projectId,
    productName: current?.productName ?? project.name,
    brandVoice: current?.brandVoice ?? "Clear and friendly",
    facts,
  };
}

/** One eligible answer per conversation across all pages, including archived send evidence. */
export async function waitingAnswers(
  s: SocialServiceInternals,
  p: SocialPrincipal,
  input: Record<string, unknown>,
) {
  s.owner(p);
  exact(input, ["projectId", "dismissed"]);
  const dismissed = input.dismissed ?? [];
  if (!Array.isArray(dismissed) || dismissed.some((id) => typeof id !== "string"))
    throw new Error("Invalid dismissed draft IDs.");
  const project = input.projectId === undefined ? p.projectId : str(input.projectId, "project");
  if (project) await s.project(p, project);
  const rows = await s.store.db
    .prepare(`
    WITH eligible AS (
      SELECT coalesce(d.value->>'sourceRuleId',d.value->>'$.generation.ruleId') AS rule,
        row_number() OVER(PARTITION BY t.id ORDER BY d.value->>'createdAt' DESC,d.rowid DESC) AS pos
      FROM social_records d JOIN social_records t ON t.kind='thread' AND t.id=d.value->>'threadId'
      JOIN social_records r ON r.kind='rule' AND r.id=coalesce(d.value->>'sourceRuleId',d.value->>'$.generation.ruleId')
      WHERE d.kind='draft' AND d.value->>'kind'='reply'
        AND r.value->>'enabled'=1
        AND ((d.value->>'ruleVersion' IS NULL AND d.value->>'$.generation.ruleId' IS NULL)
          OR (coalesce(d.value->>'ruleVersion',0)=coalesce(r.value->>'version',0)
          AND (d.value->>'ruleVersion' IS NOT NULL OR r.value->>'updatedAt' IS NULL)))
        AND (? IS NULL OR d.value->>'projectId'=?)
        AND d.value->>'accountId'=t.value->>'accountId' AND d.value->>'projectId' IS t.value->>'projectId'
        AND d.value->>'contactId'=t.value->>'contactId'
        AND d.value->>'inboundEventId'=(SELECT value->>'id' FROM json_each(t.value,'$.events')
          WHERE value->>'direction'='inbound' ORDER BY key DESC LIMIT 1)
        AND d.value->>'approvedAt' IS NULL AND d.value->>'approval' IS NULL AND d.value->>'ruleId' IS NULL
        AND d.value->>'reviewReason' IS NULL AND coalesce(d.value->>'$.generation.status','completed')='completed'
        AND coalesce(json_array_length(d.value,'$.media'),0)=0 AND trim(d.value->>'text')!=''
        AND d.value->>'facebookPrivateReply' IS NULL AND d.value->>'instagramPrivateReply' IS NULL
        AND d.id NOT IN (SELECT value FROM json_each(?))
        AND NOT EXISTS(SELECT 1 FROM social_jobs_all j WHERE json_extract(j.value,'$.draftId')=d.id)
        AND NOT EXISTS(SELECT 1 FROM social_jobs_all j WHERE j.dedupe_key='reply:'||t.id||':'||(d.value->>'inboundEventId'))
    ) SELECT rule,count(*) AS total FROM eligible WHERE pos=1 AND rule IS NOT NULL GROUP BY rule
  `)
    .all(project ?? null, project ?? null, JSON.stringify(dismissed));
  return Object.fromEntries(rows.map((row) => [String(row.rule), Number(row.total)]));
}
