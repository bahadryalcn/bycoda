import type { SocialAccount, SocialContact } from "../../../src/features/social/model/social";
import type { SocialInbound } from "../../../src/integrations/social/adapter";
import type { DecisionService } from "../../decision-models/decision-types";
import { identityBlocked, ensurePerson, interactionId, type PersonOrigin } from "./audience-person";
import {
  applyRule,
  enabledRulesFor,
  inboundRuleKind,
  ruleMatches,
  type RuleContext,
} from "./audience-rules";
import type { SocialAudienceStore } from "../store/social-audience-store";

type IngestContext = RuleContext & {
  collect?: boolean;
  store: SocialAudienceStore;
  decisions?: DecisionService;
};

/** How a person who wrote to or commented on this account became known. */
export function inboundOrigin(kind: SocialInbound["kind"]): PersonOrigin {
  return { source: kind === "message" ? "dm" : "comment", basis: "inbound" };
}

/**
 * Links inbound senders to people. Called once per inbound event after it commits. Each event
 * gets its person (created with the handle when new), one interaction, and the enabled capture
 * rules of its source. Suppressed people are linked but never added to lists or enrolled.
 * The host ingest passes no decision service yet, so sentiment filters are skipped there.
 */
export async function linkInboundToPeople(
  ctx: IngestContext,
  account: SocialAccount,
  events: SocialInbound[],
  contacts: SocialContact[],
): Promise<void> {
  const rules = ctx.collect === false ? [] : await enabledRulesFor(ctx.store, account.id);
  for (const event of events) {
    // An event names its sender by the platform's id; `contact.id` is this Host's own record id.
    const contact = contacts.find(
      (item) => item.accountId === account.id && item.platformId === event.contactId,
    );
    if (!contact) continue;
    const isMessage = event.kind === "message";
    let { person } = await ensurePerson(
      ctx.store,
      account,
      contact,
      inboundOrigin(event.kind),
      ctx.now,
    );
    if (isMessage && (person.stage === "new" || person.stage === "contacted"))
      person = await ctx.store.putPerson({ ...person, stage: "replied", updatedAt: ctx.now });
    await ctx.store.addInteraction({
      id: interactionId(["inbound", account.id, event.eventId]),
      personId: person.id,
      accountId: account.id,
      platform: account.platform,
      kind: isMessage ? "dm" : "comment",
      ref: event.postId ?? event.threadId,
      text: event.text.slice(0, 2000),
      at: event.at,
      direction: "inbound",
    });
    const kind = inboundRuleKind(event.kind);
    if (!kind || (await identityBlocked(ctx.store, person.handles, person.id))) continue;
    for (const rule of rules) {
      if (rule.source.kind !== kind || !(event.at > (rule.activatedAt ?? rule.createdAt))) continue;
      if (rule.source.kind === "own_post_comments" && rule.source.postRef) {
        const post = await ctx.store.resolveCapturePost(account.id, rule.source.postRef);
        if (!post || event.postId !== post) continue;
      }
      if (!(await ruleMatches(rule, contact, event.text, ctx.decisions))) continue;
      person = await ctx.store.transaction(async () => {
        const current = await ctx.store.getRecord("capture-rule", rule.id);
        if (
          !current?.enabled ||
          current.version !== rule.version ||
          (await identityBlocked(ctx.store, person.handles, person.id))
        )
          return person;
        return applyRule(ctx, current, person, event.at);
      });
    }
  }
}
