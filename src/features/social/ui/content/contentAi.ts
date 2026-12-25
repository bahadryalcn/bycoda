import type { SocialClient } from "../../model/socialClient";
import type { AiPlan } from "../../model/socialActions";

export type AiPostDraft = { text: string; name?: string; link?: string };

/**
 * Asks the Host AI for one post. The Host returns a plan, not a send: the post's text is taken
 * from its `campaigns.create` step and loaded into the editor. Nothing is saved or scheduled here.
 */
export async function askAiForPost(
  client: Pick<SocialClient, "request">,
  input: { instruction: string; projectId: string },
): Promise<AiPostDraft | undefined> {
  const plan = await client.request<AiPlan>("ai.command", {
    text: input.instruction,
    projectId: input.projectId,
  });
  return draftFromAiPlan(plan);
}

export type AdaptResult = {
  variants: { accountId: string; text: string }[];
  failed: { accountId: string; reason: string }[];
};

/**
 * Asks the Host AI for one text per account. Answers for accounts that were not asked for are
 * ignored, and an asked account without a text counts as failed, so none goes missing unseen.
 */
export async function adaptForChannels(
  client: Pick<SocialClient, "request">,
  input: { projectId: string; accountIds: string[]; text: string; link?: string },
): Promise<AdaptResult> {
  const { link, ...rest } = input;
  const answer = await client.request<Partial<AdaptResult> | undefined>("campaigns.adapt", {
    ...rest,
    ...(link ? { link } : {}),
  });
  const variants = (answer?.variants ?? []).filter(
    (variant) => input.accountIds.includes(variant.accountId) && !!variant.text?.trim(),
  );
  const answered = new Set(variants.map((variant) => variant.accountId));
  return {
    variants,
    failed: input.accountIds
      .filter((id) => !answered.has(id))
      .map((accountId) => ({
        accountId,
        reason: answer?.failed?.find((item) => item.accountId === accountId)?.reason ?? "",
      })),
  };
}

/** Pure: the first `campaigns.create` variant of the plan, or undefined when the plan has none. */
export function draftFromAiPlan(plan: AiPlan): AiPostDraft | undefined {
  const step = plan.steps.find((item) => item.action === "campaigns.create");
  const input = step?.input as
    | { name?: unknown; variants?: { text?: unknown; link?: unknown }[] }
    | undefined;
  const variant = input?.variants?.[0];
  const text = typeof variant?.text === "string" ? variant.text.trim() : "";
  if (!text) return undefined;
  return {
    text,
    ...(typeof input?.name === "string" && input.name.trim() ? { name: input.name.trim() } : {}),
    ...(typeof variant?.link === "string" && variant.link.trim()
      ? { link: variant.link.trim() }
      : {}),
  };
}
