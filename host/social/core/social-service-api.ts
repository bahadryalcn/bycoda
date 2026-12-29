import type { AiAction, AutonomyAction } from "../../../src/features/social/model/autonomy";
import type { OutreachChannel } from "../../../src/features/social/model/outreach";
import type {
  SocialAccount,
  SocialAudit,
  SocialContact,
  SocialDraft,
  SocialJob,
  SocialOperation,
  SocialPermission,
  SocialPolicy,
  SocialRule,
  SocialThread,
} from "../../../src/features/social/model/social";
import type {
  CalendarWindowInput,
  CalendarWindowResult,
  CampaignRescheduleInput,
  CampaignRescheduleResult,
} from "../../../src/features/social/model/publishingKit";
import type { HostProject } from "../../../src/features/connections/model/protocol";
import type { SocialAdapter, SocialInbound } from "../../../src/integrations/social/adapter";
import type { AutonomyDecision } from "../autonomy/autonomy-gate";
import type { OwnerChatApproval } from "../autonomy/owner-chat-operations";
import type { SendTarget } from "../autonomy/suppression";
import type { SocialPrincipal } from "../social";
import type { SocialCredential } from "../social-credentials";
import type { SocialTextGenerator } from "../social-generation";

/** A send without a draft asks the autonomy gate for its decision (see autonomy-gate.ts). */
export type AutonomousRequest = {
  accountId: string;
  action: AutonomyAction;
  principal: SocialPrincipal;
};

export type SocialIngestOptions = { draftOnly?: true };

/** An action by the publishing account on its own published post, sent through the job queue. */
export type OwnPostFollowUp = {
  /** The published job the follow-up belongs to. */
  parentJobId: string;
  action: { kind: "comment"; text: string } | { kind: "repost" };
  /** The authority, re-read before dispatch: the approved post, or an enabled rule. */
  source: { kind: "first-comment" } | { kind: "boost-rule"; ruleId: string };
};

/**
 * Narrow Host surface for Social action modules. SocialService implements it with the
 * same signatures and behavior as its methods; new modules must not reach past it.
 * sendDraft applies the autonomy and suppression gates itself (P3-3); optOut suppresses the person.
 */
export interface SocialServiceApi {
  account(id: string): Promise<SocialAccount>;
  /** The stored contact, or undefined. Carries no principal: callers check access themselves. */
  contact(id: string): Promise<SocialContact | undefined>;
  /** The stored thread, or undefined. Carries no principal: callers check access themselves. */
  thread(id: string): Promise<SocialThread | undefined>;
  /** Runs any registered or built-in operation through the same gates as the UI and AI tools. */
  call(
    principal: SocialPrincipal,
    method: string,
    input: Record<string, unknown>,
    requestId?: string,
  ): Promise<unknown>;
  /** Asks the owner about operations proposed from a conversation; set by the server composition. */
  ownerChatApproval?: OwnerChatApproval;
  /** True while the principal's session, thread, project and grant are all still valid. */
  principalCurrent(p: SocialPrincipal): Promise<boolean>;
  /** Every reply rule. Carries no principal: callers check access themselves. */
  replyRules(): Promise<SocialRule[]>;
  /** Every project's ID and name, to match accounts with projects. Callers authorize. */
  projectNames(): Promise<{ id: string; name: string }[]>;
  /** The effective policy (agent, limits) for an account, optionally with a rule override. */
  policy(account: SocialAccount, rule?: SocialRule): Promise<SocialPolicy>;
  /** Model access for AI text. Absent when no text model is configured on this host. */
  generateText?: SocialTextGenerator;
  /** Throws before anything leaves the Host when the target is suppressed on this channel. */
  assertSendable(target: SendTarget, channel: OutreachChannel): Promise<void>;
  /** Queue-time autonomy decision for a send without a draft (see autonomy-gate.ts). */
  authorizeAutonomous(input: AutonomousRequest): Promise<AutonomyDecision>;
  recordAiAction(action: AiAction): Promise<void>;
  accounts(p: SocialPrincipal): Promise<SocialAccount[]>;
  access(
    p: SocialPrincipal,
    accountId: string,
    permission: SocialPermission,
  ): Promise<SocialAccount>;
  owner(p: SocialPrincipal): void;
  /** The registered project; refuses another project's data for a non-owner principal. */
  project(p: SocialPrincipal, projectId: string): Promise<HostProject>;
  adapterFor(account: SocialAccount): SocialAdapter;
  credentialFor(accountId: string): Promise<SocialCredential | undefined>;
  // Snapchat browser owner review
  snapchatBrowserProfile?: (
    principal: SocialPrincipal,
    accountId: string,
    action: "read" | "update" | "create" | "monetization" | "delete-story" | "friends",
    input: Record<string, unknown>,
  ) => Promise<unknown>;
  // Facebook Page photo uploads reuse owner-only media custody.
  readOwnerMedia(p: SocialPrincipal, id: string): Promise<Uint8Array>;
  capability(account: SocialAccount, operation: SocialOperation): void;
  createDraft(
    p: SocialPrincipal,
    action: string,
    input: Record<string, unknown>,
  ): Promise<SocialDraft>;
  sendDraft(
    p: SocialPrincipal,
    id: string,
    plural: string,
    operationId: string,
    outreach?: SocialJob["outreach"],
  ): Promise<SocialJob>;
  upsertContact(p: SocialPrincipal, input: Record<string, unknown>): Promise<SocialContact>;
  optOut(contact: SocialContact): Promise<SocialContact>;
  /** Clears name, tags, profile URL, language and history of a contact. Owner-only callers check first. */
  eraseContact(contact: SocialContact): Promise<SocialContact>;
  /** Owner only. Moves a job waiting for a person (review, needs_human) back to the queue. */
  requeueForHuman(p: SocialPrincipal, jobId: string): Promise<SocialJob>;
  ingest(
    accountId: string,
    events: SocialInbound[],
    options?: SocialIngestOptions,
  ): Promise<number>;
  writeJob(job: SocialJob): Promise<SocialJob>;
  /**
   * Posts that became public from `since` until now, newest first, without a principal. A post the
   * platform itself holds until later is not listed yet.
   */
  publishedJobs(input: { since: number; accountId?: string; limit: number }): Promise<SocialJob[]>;
  /**
   * Times from `from` to `to` at which one account still has a post to publish, including posts
   * waiting for approval. Carries no principal: only times leave, whatever project queued them.
   */
  pendingPostTimes(input: { accountId: string; from: number; to: number }): Promise<number[]>;
  /** Queues at most one follow-up per parent job and source; a repeat returns the first job. */
  enqueueOwnPostFollowUp(input: OwnPostFollowUp): Promise<SocialJob>;
  /** Owner only. Moves the still-queued targets of a post; approved content stays approved. */
  rescheduleCampaign(
    p: SocialPrincipal,
    input: CampaignRescheduleInput,
  ): Promise<CampaignRescheduleResult>;
  /** Posts without a job in a time window, limited to what the principal may read. */
  calendarWindow(p: SocialPrincipal, input: CalendarWindowInput): Promise<CalendarWindowResult>;
  audit(
    principal: SocialPrincipal,
    action: string,
    operationId: string,
    accountId?: string,
    outcome?: SocialAudit["outcome"],
    value?: unknown,
  ): Promise<void>;
  setting(key: string): Promise<string | undefined>;
  setSetting(key: string, value: string): Promise<void>;
  /** Keys that start with `prefix`, for retention sweeps over one settings family. */
  settingKeys(prefix: string): Promise<string[]>;
  deleteSetting(key: string): Promise<void>;
}
