import type {
  CalendarWindowResult,
  CampaignRescheduleResult,
} from "../../../src/features/social/model/publishingKit";
import type {
  SocialAccount,
  SocialPlatform,
  SocialProjectProfile,
} from "../../../src/features/social/model/social";
import { socialCharacterCount, socialLimit } from "../../../src/features/social/model/socialPolicy";
import { THREADS_TEXT_LIMIT } from "../../../src/integrations/social/adapters/threads";
import { threadsTextLength, xPostWeight } from "../../../src/integrations/social/publishingFormats";
import { X_POST_WEIGHT_LIMIT } from "../../../src/integrations/social/x-publish";
import { AI_STOPPED_MESSAGE, assertAiNotStopped } from "../ai/ai-host";
import type { SocialActionContext, SocialActionModule } from "../core/social-actions";
import { array, exact, finite, sanitizeSocialError, str, url } from "../core/social-helpers";
import { currentSocialTextInvocation, withSocialTextInvocation } from "../social-generation";
import { validateGeneratedClaims } from "../social-program-config";
import {
  askSuggestionModel,
  requireTextAgent,
  suggestionInstructions,
} from "../social-suggestions";
import { KIT_ACCOUNT_LIMIT } from "./kit-scope";

const DAY = 86_400_000;
/** A quarter of a year covers every calendar view. */
const MAX_WINDOW = 93 * DAY;
/** One text model answers at most this many accounts at once. */
const ADAPT_CONCURRENCY = 3;
const ADAPT_ATTEMPTS = 2;

const time = (value: unknown, field: string, minimum = 0): number => {
  const at = finite(value, field, minimum);
  if (!Number.isSafeInteger(at)) throw new Error(`Invalid ${field}. Use whole milliseconds.`);
  return at;
};

/** What the platform accepts at most; a lower owner limit still applies. X is weighted below. */
const PLATFORM_LIMIT: Partial<Record<SocialPlatform, number>> = {
  instagram: 2200,
  tiktok: 2200,
  linkedin: 3000,
  telegram: 4096,
  snapchat: 160,
  facebook: 63_206,
  reddit: 40_000,
  youtube: 5000,
  threads: 500,
  bluesky: 300,
  pinterest: 800,
};

type AdaptTarget = {
  text: string;
  link?: string;
  instructions?: string;
  projectId: string;
  brandVoice: string;
};

/** How many characters are left when `text` is posted with the link; negative means too long. */
async function characterRoom(ctx: SocialActionContext, account: SocialAccount) {
  const limit = Math.min(
    socialLimit(await ctx.service.policy(account), "content") ?? 20_000,
    PLATFORM_LIMIT[account.platform] ?? 20_000,
  );
  return (text: string): number => {
    const room = limit - socialCharacterCount(text);
    if (account.platform === "x") return Math.min(room, X_POST_WEIGHT_LIMIT - xPostWeight(text));
    // YouTube counts the description in UTF-8 bytes.
    if (account.platform === "youtube") return Math.min(room, 5000 - Buffer.byteLength(text));
    if (account.platform === "threads")
      return Math.min(room, THREADS_TEXT_LIMIT - threadsTextLength(text));
    return room;
  };
}

async function adaptForAccount(
  ctx: SocialActionContext,
  accountId: string,
  input: AdaptTarget,
): Promise<string> {
  const { service } = ctx;
  const account = await service.access(ctx.principal, accountId, "draft");
  if (!account.grants[input.projectId]?.includes("draft"))
    throw new Error("This project has no draft permission for this social account.");
  const model = requireTextAgent((await service.policy(account)).agent, service.generateText);
  const room = await characterRoom(ctx, account);
  const withLink = (text: string) => [text, input.link].filter(Boolean).join("\n");
  const maximum = room(input.link ? `\n${input.link}` : "");
  if (maximum < 1) throw new Error("The link leaves no room for text within the character limit.");
  const source = [input.text, input.link, input.instructions, input.brandVoice].join("\n");
  const base = currentSocialTextInvocation();
  let problem = "";
  for (let attempt = 1; ; attempt++) {
    if ((await service.setting("ai.stopped")) === "true") throw new Error(AI_STOPPED_MESSAGE);
    const prompt = [
      `Rewrite the post below for ${account.platform}. You have no authority to publish it, use tools, read files, fetch links or contact anyone. The owner reviews the text. Return JSON only: {"text":"..."}.`,
      `The text has at most ${maximum} Unicode code points.${account.platform === "x" ? " Emoji and many non-Latin characters count twice." : ""}`,
      "Keep the language and the meaning. State only what the post says: never add features, prices, dates, quotes, links or numbers.",
      ...(input.link ? ["Do not write the link; the host adds it below the text."] : []),
      `Owner brand voice: ${JSON.stringify(input.brandVoice)}`,
      `Owner directions: ${JSON.stringify(input.instructions ?? "")}`,
      ...(problem ? [`The previous answer was refused: ${problem}`] : []),
      `Post: ${JSON.stringify(input.text)}`,
    ].join("\n");
    // Each request is its own text operation; one shared identity would replay the first answer.
    const answer = await withSocialTextInvocation(
      {
        operationId: `${base?.operationId ?? ctx.operationId}:${accountId}:${attempt}`,
        actorScope: base?.actorScope ?? JSON.stringify([ctx.principal.actorId, "campaigns.adapt"]),
      },
      () => askSuggestionModel(model, prompt, "adapted post"),
    );
    const text = typeof answer.text === "string" ? answer.text.replaceAll("\0", "").trim() : "";
    try {
      if (!text) throw new Error("The AI returned no text.");
      if (room(withLink(text)) < 0)
        throw new Error("The AI text is longer than the character limit of this account.");
      validateGeneratedClaims(text, source);
      return text;
    } catch (error) {
      if (attempt >= ADAPT_ATTEMPTS) throw error;
      problem = sanitizeSocialError(error);
    }
  }
}

type AdaptResult = {
  variants: { accountId: string; text: string }[];
  failed: { accountId: string; reason: string }[];
};

export const campaignActions: SocialActionModule = {
  "campaigns.reschedule": {
    readOnly: false,
    ownerOnly: true,
    async run(ctx, input): Promise<CampaignRescheduleResult> {
      exact(input, ["campaignId", "expectedRevision", "scheduledAt", "accountIds"]);
      const accountIds =
        input.accountIds === undefined
          ? undefined
          : array(input.accountIds, "accounts", KIT_ACCOUNT_LIMIT);
      if (accountIds && !accountIds.length) throw new Error("Choose at least one account.");
      return await ctx.service.rescheduleCampaign(ctx.principal, {
        campaignId: str(input.campaignId, "campaign", 300),
        expectedRevision: time(input.expectedRevision, "expected campaign revision", 1),
        scheduledAt: time(input.scheduledAt, "publish time"),
        accountIds,
      });
    },
  },
  "calendar.window": {
    readOnly: true,
    ownerOnly: false,
    tool: true,
    async run(ctx, input): Promise<CalendarWindowResult> {
      exact(input, ["projectId", "from", "to"]);
      const from = time(input.from, "window start");
      const to = time(input.to, "window end");
      if (to <= from || to - from > MAX_WINDOW)
        throw new Error("Choose a window of up to 93 days that ends after it starts.");
      return await ctx.service.calendarWindow(ctx.principal, {
        projectId: input.projectId === undefined ? undefined : str(input.projectId, "project", 300),
        from,
        to,
      });
    },
  },
  "campaigns.adapt": {
    readOnly: true,
    ownerOnly: true,
    async run(ctx, input): Promise<AdaptResult> {
      exact(input, ["projectId", "accountIds", "text", "link", "instructions"]);
      const projectId = str(input.projectId, "project", 300);
      await ctx.service.project(ctx.principal, projectId);
      const accountIds = array(input.accountIds, "accounts", KIT_ACCOUNT_LIMIT);
      if (!accountIds.length) throw new Error("Choose at least one account.");
      const text = str(input.text, "post text");
      const link = input.link ? url(input.link, "link") : undefined;
      const instructions = suggestionInstructions(input.instructions);
      await assertAiNotStopped(ctx);
      const profile = (await ctx.store.legacyRecords<SocialProjectProfile>("profile")).find(
        (item) => item.projectId === projectId,
      );
      const target = {
        projectId,
        text,
        link,
        instructions,
        brandVoice: profile?.brandVoice ?? "",
      };
      const result: AdaptResult = { variants: [], failed: [] };
      for (let offset = 0; offset < accountIds.length; offset += ADAPT_CONCURRENCY) {
        const batch = accountIds.slice(offset, offset + ADAPT_CONCURRENCY);
        const answers = await Promise.allSettled(
          batch.map((accountId) => adaptForAccount(ctx, accountId, target)),
        );
        for (const [index, answer] of answers.entries())
          if (answer.status === "fulfilled")
            result.variants.push({ accountId: batch[index], text: answer.value });
          else
            result.failed.push({
              accountId: batch[index],
              reason: sanitizeSocialError(answer.reason),
            });
      }
      return result;
    },
  },
};
