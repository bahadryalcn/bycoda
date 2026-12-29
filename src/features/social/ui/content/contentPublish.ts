import { activationSample } from "../../model/socialProgram";
import { neededAccess, writeRule, isChanged } from "../../model/ruleForms";
import type { RuleAccess } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import type { CampaignVariant, Capability, SocialCampaign, SocialMedia } from "../../model/social";
import {
  defaultProgram,
  type ProgramConfig,
  type ProgramDetail,
  type SocialProgram,
} from "../../model/socialProgram";
import type { RepeatDraft } from "./contentDraft";
import { repeatSchedule } from "./contentRepeat";

/** The Host operations this screen calls. Every write carries its own request id. */
export type PublishClient = Pick<SocialClient, "request">;

/** The selected Host predates revision-bound scheduling. */
export class ReviewedScheduleUnavailable extends Error {}

export type PreviewTarget = {
  accountId: string;
  contentError?: string;
  capability?: Pick<Capability, "status" | "reason" | "reasonCode">;
  approved?: boolean;
};

export type PublishResult = {
  campaign: SocialCampaign;
  /** Targets the Host refused on preview. Nothing was approved or scheduled when non-empty. */
  blocked: PreviewTarget[];
  scheduled: boolean;
};

type CampaignInput = {
  campaignId?: string;
  revision?: number;
  name: string;
  projectIds: string[];
  variants: CampaignVariant[];
};

/** Saves the campaign as a draft. Editing sends the revision the owner last saw. */
export function saveCampaign(client: PublishClient, input: CampaignInput): Promise<SocialCampaign> {
  return client.request<SocialCampaign>("campaigns.create", {
    ...(input.campaignId ? { id: input.campaignId, expectedRevision: input.revision } : {}),
    name: input.name,
    projectIds: input.projectIds,
    variants: input.variants,
  });
}

/**
 * The owner's one-click path: save, check the exact saved revision, approve that revision, then
 * schedule. A preview refusal stops before approval, so nothing is queued. `onSaved` runs as soon
 * as the Host has the campaign, so a later failure leaves the owner's draft pointing at it.
 */
export async function publishCampaign(
  client: PublishClient,
  input: CampaignInput,
  onSaved?: (campaign: SocialCampaign) => void,
): Promise<PublishResult> {
  const campaign = await saveCampaign(client, input);
  onSaved?.(campaign);
  const preview = await client.request<{ campaign: SocialCampaign; targets: PreviewTarget[] }>(
    "campaigns.preview",
    { id: campaign.id },
  );
  if (preview.campaign?.id !== campaign.id || preview.campaign.revision !== campaign.revision)
    throw new Error("Post preview changed. Review the current post before approving.");
  const accounts = new Set(input.variants.map((variant) => variant.accountId));
  if (
    !Array.isArray(preview.targets) ||
    !preview.targets.length ||
    preview.targets.some((target) => !accounts.delete(target.accountId)) ||
    accounts.size
  )
    throw new Error("The preview did not include the expected target accounts.");
  const blocked = preview.targets.filter(
    (target) => target.contentError || target.capability?.status !== "available",
  );
  if (blocked.length) return { campaign, blocked, scheduled: false };
  await client.request("campaigns.approveReviewed", {
    id: campaign.id,
    expectedRevision: campaign.revision,
  });
  try {
    await client.request("campaigns.scheduleReviewed", {
      id: campaign.id,
      expectedRevision: campaign.revision,
    });
  } catch (error) {
    if (String(error).includes("Unsupported social operation."))
      throw new ReviewedScheduleUnavailable();
    throw error;
  }
  return { campaign, blocked: [], scheduled: true };
}

/** The saved repeating post: the Host accepts later steps for exactly this revision. */
export type SavedRepeat = { id: string; revision: number };

/** Saves a repeating post turned off. `program` revises the one an earlier attempt saved. */
export function saveRepeatProgram(
  client: PublishClient,
  input: {
    projectId: string;
    name: string;
    text: string;
    link?: string;
    accountIds: string[];
    factIds: string[];
    media: SocialMedia[];
    repeat: RepeatDraft;
    youtube?: ProgramConfig["youtube"];
    startsAt: number;
    language: string;
    program?: SavedRepeat;
  },
): Promise<SavedRepeat> {
  const base = defaultProgram(input.projectId, input.startsAt);
  const youtube = input.youtube;
  const declarations = youtube && {
    title: youtube.title,
    privacy: youtube.privacy,
    madeForKids: youtube.madeForKids,
    containsSyntheticMedia: youtube.containsSyntheticMedia,
    ...(youtube.format ? { format: youtube.format } : {}),
  };
  const config: ProgramConfig = {
    ...base,
    name: input.name,
    accountIds: input.accountIds,
    brief: {
      ...base.brief,
      topic: input.name,
      title: input.name,
      description: input.text,
      language: input.language,
      cta: "",
      ...(input.link ? { link: input.link } : {}),
      factIds: input.factIds,
    },
    image: {
      ...base.image,
      mode: input.media.length ? "existing" : "none",
      media: input.media,
    },
    strategy: "repeat",
    ...(declarations ? { youtube: declarations } : {}),
    totalPosts: input.repeat.totalPosts,
    schedule: repeatSchedule(base.schedule, input.repeat, input.startsAt),
  };
  const { program } = input;
  return client.request<SocialProgram>("programs.configure", {
    config,
    ...(program ? { id: program.id, expectedRevision: program.revision } : {}),
  });
}

const DRAFT_STOP_ATTEMPTS = 40;
const DRAFT_STOP_REFUSALS = 5;
const DRAFT_STOP_MS = 250;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The first post of exactly this revision; its content is what the Host repeats. */
function firstPost({ program, occurrences, firstSample }: ProgramDetail, revision: number) {
  const first =
    firstSample ?? occurrences.find((occurrence) => occurrence.programRevision === revision);
  if (program.revision !== revision || !first || first.programRevision !== revision)
    throw new Error("The repeating post changed. Open it again.");
  return first;
}

/**
 * Stores the owner's exact content, with every platform option, as the first post of a saved
 * repeating post. The settings of the post itself hold only its text and files. The Host would
 * let AI write that first post, so its draft is stopped and replaced. This approves nothing and
 * turns nothing on.
 */
export async function storeRepeatPost(
  client: PublishClient,
  program: SavedRepeat,
  variants: CampaignVariant[],
  delay = wait,
): Promise<ProgramDetail> {
  const { id, revision } = program;
  let detail = await client.request<ProgramDetail>("programs.generate", { id });
  firstPost(detail, revision);
  let refusals = 0;
  for (let attempt = 0; ; attempt += 1) {
    // Stopping again also catches a draft that began for the next account in the meantime.
    try {
      await client.request("programs.pause", { id });
    } catch (error) {
      // The Host refuses while its own draft writes to the same record.
      refusals += 1;
      if (refusals > DRAFT_STOP_REFUSALS) throw error;
      await delay(DRAFT_STOP_MS);
      continue;
    }
    detail = await client.request<ProgramDetail>("programs.status", { id });
    const { targets } = firstPost(detail, revision);
    if (!targets.some((target) => target.status === "generating")) break;
    if (attempt >= DRAFT_STOP_ATTEMPTS) throw new Error("The Host is still preparing a draft.");
    await delay(DRAFT_STOP_MS);
  }
  for (const { accountId } of firstPost(detail, revision).targets) {
    const variant = variants.find((item) => item.accountId === accountId);
    if (!variant) throw new Error("The repeating post has another account than this one.");
    const first = firstPost(detail, revision);
    detail = await client.request<ProgramDetail>("programs.edit", {
      id,
      occurrenceId: first.id,
      accountId,
      expectedRevision: first.revision,
      variant,
    });
  }
  firstPost(detail, revision);
  return detail;
}

type ConfirmAccess = (access: readonly RuleAccess[]) => Promise<boolean>;

export const repeatRevisionChanged = (error: unknown) =>
  /The first sample changed|Repeating post was changed|Review and confirm the exact repeating post revision|Occurrence belongs to another repeating post revision|The repeating post changed\. Open it again/.test(
    String(error),
  );

export const repeatChanged = (error: unknown) => isChanged(error) || repeatRevisionChanged(error);

/** The Host validates this exact set again in the transaction that turns the post on. */
export async function activateRepeatProgram(
  client: PublishClient,
  program: SavedRepeat,
  confirmAccess: ConfirmAccess,
  sample?: ProgramDetail["firstSample"],
  approveSample?: () => Promise<void>,
): Promise<boolean> {
  const action = "programs.activate";
  const input = {
    id: program.id,
    expectedRevision: program.revision,
    ...activationSample(sample),
    confirm: true,
  };
  const access = await neededAccess(client.request, { action, input }, []);
  if (access.length && !(await confirmAccess(access))) return false;
  await approveSample?.();
  await writeRule(client.request, action, input, { access });
  return true;
}

/**
 * Turns a saved repeating post on in the owner's one step: stores the owner's exact content,
 * approves exactly that and activates it. Nothing AI wrote is ever approved here.
 */
export async function startRepeatProgram(
  client: PublishClient,
  program: SavedRepeat,
  variants: CampaignVariant[],
  {
    delay = wait,
    confirmAccess = async () => false,
  }: { delay?: typeof wait; confirmAccess?: ConfirmAccess } = {},
): Promise<boolean> {
  const { id, revision } = program;
  let detail = await storeRepeatPost(client, program, variants, delay);
  return activateRepeatProgram(
    client,
    program,
    confirmAccess,
    firstPost(detail, revision),
    async () => {
      for (const { accountId } of firstPost(detail, revision).targets) {
        const first = firstPost(detail, revision);
        detail = await client.request<ProgramDetail>("programs.approve", {
          id,
          occurrenceId: first.id,
          accountId,
          expectedRevision: first.revision,
          steps: detail.program.approval.steps,
          confirm: true,
        });
      }
      firstPost(detail, revision);
    },
  );
}
