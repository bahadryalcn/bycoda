import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { surfaceCaptureRules, surfaceSequences } from "./social-surface-data";
import { InstagramSurface } from "./instagram-surface";
import { snapchatFixtureAccounts, snapchatFixtureResult } from "./snapchat-data";
import { publishingFixture, publishingResult, seedPublishing } from "./publishing-data";
import { isRulesAction, rulesFixture, rulesResult, seedRules } from "./rules-data";
import { createRoot } from "react-dom/client";
import {
  LOCAL_MODEL_SOURCE,
  ModelSourceContext,
  type ModelSource,
} from "../../../src/features/sessions/ui/modelSource";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { setLanguagePreference, useLocale } from "../../../src/shared/i18n";
import { ToolNavigationContext, ToolPanel } from "../../../src/app/shell/ToolNavigation";
import type { PanelSessionPortal } from "../../../src/features/sessions/public/SessionDiscussionPanel";
import {
  getComposerDraft,
  setComposerDraft,
} from "../../../src/features/sessions/public/draftCache";
import { offerComposerIntake } from "../../../src/features/sessions/model/composerIntake";
// The app surface supplies the header chrome the Social shell requires.
import { SocialView } from "../../../src/app/workspace/surfaces/SocialSurface";
import { emptyDraft } from "../../../src/features/social/ui/content/contentDraft";
import { EditorComposer } from "../../../src/features/social/ui/content/EditorComposer";
// XMediaFixture renders the composer without the surrounding ContentEditor.
import "../../../src/features/social/ui/content/editor.css";
import { useComposerMedia } from "../../../src/features/social/ui/content/useComposerMedia";
import { useSocialMediaEditor } from "../../../src/features/social/hooks/useSocialMediaEditor";
import type { SocialClient } from "../../../src/features/social/model/socialClient";
import type {
  SocialJob,
  SocialMedia,
  SocialTelegramChannelReview,
} from "../../../src/features/social/model/social";
import type {
  SocialRegistrationProfile,
  SocialRegistrationProgress,
  SocialRegistrationReview,
} from "../../../src/features/social/model/socialBrowser";
import {
  accountCapabilities,
  X_BROWSER_SCOPES,
  platformRequirements,
} from "../../../src/integrations/social/capabilities";
import { browserScopes } from "../../../src/integrations/social/browserCapabilities";
import { contentSupport } from "../../../src/integrations/social/platformAdapters";
import {
  SOCIAL_ACCOUNT_TYPES,
  SOCIAL_API_ACCOUNT_TYPES,
  SOCIAL_BROWSER_ACCOUNT_TYPES,
} from "../../../src/features/social/model/social";
import {
  SOCIAL_COLLECTIONS,
  type SocialCollection,
  type SocialSnapshot,
  type SocialWorkspaceQuery,
  type SocialWorkspaceResponse,
} from "../../../src/features/social/model/social";
import { DEFAULT_AUTONOMY, type AiAction } from "../../../src/features/social/model/autonomy";
import type { SocialAccountRequest } from "../../../src/features/social/model/accountRequests";
import type { SocialList } from "../../../src/features/social/model/audience";
import type { EmailAccount } from "../../../src/features/social/model/outreach";
import "../../../src/styles/index.css";
import type {
  SocialOccurrence,
  SocialProgram,
} from "../../../src/features/social/model/socialProgram";
const programFixture = new URLSearchParams(location.search).has("programs");
const repeatAccess = new URLSearchParams(location.search).has("repeat-access");
const snapchatUiFixture = new URLSearchParams(location.search).has("snapchat-ui");
const telegramChannelFixture = new URLSearchParams(location.search).has("telegram-channel");
const programRecords: SocialProgram[] = [];
const programPosts: SocialOccurrence[] = [];
const browserWorkflows: import("../../../src/features/social/model/socialBrowser").SocialBrowserWorkflow[] =
  [];

function fixtureRegistrationProgress(
  platform: string,
  profile: SocialRegistrationProfile,
): SocialRegistrationProgress {
  const fields: SocialRegistrationProgress["requiredFields"] =
    platform === "snapchat" && snapchatUiFixture
      ? ["givenName", "familyName", "phone", "birthdate"]
      : platform === "tiktok"
        ? ["email", "birthdate"]
        : ["email"];
  const missing = fields.filter((field) => !profile[field]);
  const query = new URLSearchParams(location.search);
  if (platform === "x" && query.has("signup-x-welcome"))
    return {
      status: "awaiting_owner",
      step: "profile",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message: "Finish the welcome steps in X, then close the window to continue to sign-in.",
    };
  if (platform === "youtube" && query.has("signup-google-expired"))
    return {
      status: "awaiting_owner",
      step: "method",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message:
        "The Google signup session expired. Select Try again in the Google window, then continue here.",
    };
  if (
    (platform === "youtube" && query.has("signup-google-device")) ||
    (platform === "instagram" && query.has("signup-instagram-phone"))
  )
    return {
      status: "awaiting_owner",
      step: "verification",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message:
        platform === "youtube"
          ? "Scan the QR code with your phone and finish verification in the Google window."
          : "Enter a mobile number and confirm the SMS or WhatsApp code in Instagram.",
    };
  if (query.has("signup-provider-warning") && (platform === "x" || platform === "tiktok"))
    return {
      status: "awaiting_owner",
      step: platform === "x" ? "terms" : "rate_limit",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message:
        platform === "x"
          ? "X could not continue signup. Check the message in the X window, then select Continue here."
          : "TikTok reached its sign-up attempt limit. Try again later.",
    };
  if (platform === "reddit" && query.has("signup-network-block"))
    return {
      status: "awaiting_owner",
      step: "network_blocked",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message: "Reddit blocked browser access for network security. Try again later.",
    };
  if (platform === "reddit" && !missing.length && query.has("signup-limit"))
    return {
      status: "awaiting_owner",
      step: "rate_limit",
      blockers: [],
      requiredFields: [],
      filledFields: [],
      canAdvance: false,
      message: "Reddit reached its email sign-up limit. Try again later.",
    };
  return {
    status: missing.length ? "needs_fields" : "awaiting_owner",
    step: missing.length ? "profile" : "verification",
    blockers: missing.length ? [] : ["verification"],
    requiredFields: missing,
    filledFields: fields.filter((field) => !!profile[field]),
    canAdvance: false,
    message: missing.length
      ? "Provide the missing nonsecret owner registration fields."
      : "This step requires a password, verification or agreement action in the platform window. Resume afterwards; registration remains unverified.",
  };
}

// Deterministic host bridge: never reads live social accounts or sends content.
const snapshot: SocialSnapshot = {
  programsSupported: programFixture,
  executorId: "fixture",
  hostOnline: true,
  sendingEnabled: false,
  stopped: false,
  pollingEnabled: false,
  accounts: [
    {
      id: "x",
      platform: "x",
      platformId: "",
      name: "Demo account",
      accountType: "member",
      xApiProduct: "pay-per-use",
      scopes: [],
      connected: false,
      accessApproved: false,
      paused: false,
      executorId: "fixture",
      grants: { demo: ["read", "draft"] },
      createdAt: 1,
    },
  ],
  campaigns: [],
  contacts: [],
  threads: [],
  segments: [],
  rules: [],
  jobs: [],
  drafts: [],
  profiles: [],
  capabilities: {},
  publishingPlans: [],
  approvedCampaignIds: [],
};
// Capabilities come from the shared capability map, so every entry carries its reason code.
snapshot.capabilities = { x: accountCapabilities(snapshot.accounts[0]) };
if (rulesFixture) seedRules(snapshot);
if (new URLSearchParams(location.search).has("x-paid-fixture")) {
  const x = snapshot.accounts[0];
  Object.assign(x, {
    xApiProduct: "enterprise",
    connection: "oauth",
    connected: true,
    accessApproved: true,
    platformId: "12345",
    scopes: ["tweet.read", "tweet.write", "users.read", "media.write"],
    grants: { demo: ["read", "draft", "publish"] },
  });
  snapshot.capabilities = { x: accountCapabilities(x) };
}
if (new URLSearchParams(location.search).has("x-browser-delete")) {
  const x = snapshot.accounts[0];
  Object.assign(x, {
    xApiProduct: undefined,
    connection: "browser",
    connected: true,
    accessApproved: true,
    platformId: "12345",
  });
  snapshot.sendingEnabled = true;
  snapshot.capabilities = { x: accountCapabilities(x) };
}
const deleteParams = new URLSearchParams(location.search);
let redditConnectionChecks = 0;
const deleteFixture = deleteParams.has("telegram-delete")
  ? "telegram"
  : deleteParams.has("reddit-delete")
    ? "reddit"
    : undefined;
let deleteStatus: "review" | "deleted" | undefined;
if (deleteFixture) {
  const telegram = deleteFixture === "telegram";
  const publicationAccount = {
    ...snapshot.accounts[0]!,
    id: `fixture-${deleteFixture}`,
    name: telegram ? "Fixture Telegram" : "Fixture Reddit",
    platform: deleteFixture,
    accountType: telegram ? ("channel" as const) : ("member" as const),
    platformId: telegram ? "-1001234567890" : "web:reddit:t2_fixture",
    connection: telegram ? ("token" as const) : ("browser" as const),
    ...(telegram ? { telegramBotId: "123", scopes: ["channel.publish"] } : {}),
    connected: true,
    accessApproved: true,
    grants: { demo: ["read", "draft", "publish"] },
  };
  snapshot.accounts = [publicationAccount];
  snapshot.capabilities = { [publicationAccount.id]: accountCapabilities(publicationAccount) };
}
let youtubeStudioVideoDeleted = false;
if (new URLSearchParams(location.search).has("youtube-management")) {
  const scopes = [
    ...new Set(
      Object.values(platformRequirements("youtube", "channel")).flatMap(
        (item) => item?.scopes ?? [],
      ),
    ),
  ];
  for (const browser of [false, true]) {
    const account = {
      ...snapshot.accounts[0]!,
      id: browser ? "youtube-browser" : "youtube-api",
      platform: "youtube" as const,
      platformId: (browser ? "web:youtube:" : "") + "UC" + "a".repeat(22),
      accountType: "channel" as const,
      connection: browser ? ("browser" as const) : ("oauth" as const),
      name: browser ? "Studio fixture" : "YouTube fixture",
      scopes: browser ? [] : scopes,
      connected: true,
      accessApproved: true,
    };
    snapshot.accounts.push(account);
    snapshot.capabilities[account.id] = accountCapabilities(account);
  }
}
// Facebook Page controls, using synthetic Graph responses.
const facebookFixture = new URLSearchParams(location.search).has("facebook-page");
const facebookProfileFixture = new URLSearchParams(location.search).has(
  "facebook-profile-controls",
);
const facebookMemberFixture = new URLSearchParams(location.search).has("facebook-member");
if (facebookFixture) {
  const account = {
    ...snapshot.accounts[0],
    id: "fixture-facebook",
    platform: "facebook",
    platformId: "123",
    accountType: facebookMemberFixture ? "member" : "page",
    connection:
      facebookMemberFixture || new URLSearchParams(location.search).has("facebook-browser")
        ? "browser"
        : "oauth",
    name: facebookMemberFixture ? "Fixture Facebook Profile" : "Fixture Facebook Page",
    connected: true,
    accessApproved: true,
    scopes: [
      "pages_read_engagement",
      "pages_manage_posts",
      "pages_show_list",
      "pages_read_user_content",
      "pages_manage_metadata",
      "business_management",
      "pages_manage_engagement",
      "pages_messaging",
      "read_insights",
      "publish_video",
    ],
    grants: { demo: ["read", "draft", "publish", "comment", "reply", "message"] },
  } satisfies SocialSnapshot["accounts"][number];
  snapshot.accounts = [account];
  snapshot.capabilities = { [account.id]: accountCapabilities(account) };
  snapshot.sendingEnabled = true;
  const commentAt = Date.now() - 60_000;
  snapshot.threads = [
    {
      id: "facebook-comment",
      accountId: account.id,
      platformThreadId: "789_456",
      platformPostId: "123_789",
      contactId: "facebook-viewer",
      kind: "comment",
      lastInboundAt: commentAt,
      replyAllowed: true,
      events: [
        {
          id: "comment-1",
          direction: "inbound",
          text: "When is the next workshop?",
          at: commentAt,
          platformId: "789_456",
        },
      ],
    },
  ];
}
const calls: { command: string; args: Record<string, unknown> }[] = [];
let heldAction: string | undefined;
let releaseAction: ((reject: boolean) => void) | undefined;
let configured = false;
let oauthStatus = "idle";
let browserWrites = false;
if (facebookProfileFixture) browserWrites = true;
if (deleteFixture === "reddit" && new URLSearchParams(location.search).has("reddit-campaign")) {
  browserWrites = true;
  snapshot.sendingEnabled = true;
}
const browserFlows: Record<string, { status: "waiting" | "connected"; expiresAt?: number }> = {};
const mediaUploads = new Map<
  string,
  { kind: SocialMedia["kind"]; offset: number; base64?: string }
>();
let xProfileFixture = {
  name: "bycoda",
  bio: "Fixture bio",
  location: "",
  website: "https://example.test",
};
const pageProfileFixtures = new Map<string, typeof xProfileFixture>();
const finalRegistrationReviews = new Map<string, SocialRegistrationReview>();
const telegramChannelReviews = new Map<string, SocialTelegramChannelReview>();
if (snapchatUiFixture || new URLSearchParams(location.search).has("signup-create"))
  browserWrites = true;
if (telegramChannelFixture) {
  browserWrites = true;
  configured = true;
  snapshot.sendingEnabled = true;
  snapshot.accounts = [
    {
      id: "telegram-channel",
      platform: "telegram",
      platformId: "",
      name: "Fixture Telegram channel",
      accountType: "channel",
      connection: "token",
      scopes: [],
      connected: false,
      accessApproved: false,
      paused: false,
      executorId: "fixture",
      grants: { demo: ["read", "draft", "publish"] },
      createdAt: 1,
    },
  ];
  snapshot.capabilities = { "telegram-channel": accountCapabilities(snapshot.accounts[0]) };
  snapshot.policies = { global: {}, platforms: {} };
}
if (new URLSearchParams(location.search).has("linkedin-final-review")) {
  browserWrites = true;
  snapshot.accounts = [
    {
      ...snapshot.accounts[0],
      id: "linkedin-final",
      platform: "linkedin",
      name: "Fixture LinkedIn final Page",
      accountType: "organization",
      connection: "browser",
      connected: false,
      accessApproved: true,
    },
  ];
  browserWorkflows.push({
    id: "fixture-final-workflow",
    accountId: "linkedin-final",
    platform: "linkedin",
    intent: "signup",
    status: "awaiting_owner",
    createdAt: 1,
    updatedAt: 2,
    expiresAt: Date.now() + 1200000,
    outcome: "unverified",
    registration: {
      status: "awaiting_owner",
      step: "terms",
      blockers: ["terms"],
      requiredFields: [],
      filledFields: ["displayName", "username", "category"],
      canAdvance: false,
      message: "Review the observed final Page form before creating it.",
    },
  });
}
if (new URLSearchParams(location.search).has("instagram-profile")) {
  browserWrites = true;
  snapshot.accounts = ["one", "two"].map((suffix) => ({
    ...snapshot.accounts[0],
    id: `instagram-${suffix}`,
    platform: "instagram",
    platformId: `web:instagram:fixture_${suffix}`,
    name: `Fixture Instagram ${suffix}`,
    accountType: "member",
    connection: "browser",
    scopes: browserScopes("instagram"),
    connected: true,
    accessApproved: true,
  }));
  snapshot.accounts.forEach((account) => {
    snapshot.capabilities[account.id] = accountCapabilities(account);
    pageProfileFixtures.set(account.id, {
      name: account.name,
      bio: "Fixture Instagram bio",
      location: "",
      website: "",
    });
  });
}
if (new URLSearchParams(location.search).has("facebook-profile")) {
  browserWrites = true;
  snapshot.accounts = ["one", "two"].map((suffix) => ({
    ...snapshot.accounts[0],
    id: `facebook-page-${suffix}`,
    platform: "facebook",
    platformId: `web:facebook:${suffix === "one" ? "123" : "456"}`,
    name: `Fixture Facebook Page ${suffix}`,
    accountType: "page",
    connection: "browser",
    scopes: browserScopes("facebook"),
    connected: true,
    accessApproved: true,
  }));
  snapshot.accounts.forEach((account) => {
    snapshot.capabilities[account.id] = accountCapabilities(account);
    pageProfileFixtures.set(account.id, { name: account.name, bio: "", location: "", website: "" });
  });
}
if (new URLSearchParams(location.search).has("linkedin-profile")) {
  browserWrites = true;
  snapshot.accounts = ["one", "two"].map((suffix) => ({
    ...snapshot.accounts[0],
    id: `linkedin-page-${suffix}`,
    platform: "linkedin",
    platformId: `web:linkedin:company:${suffix === "one" ? "123" : "456"}`,
    name: `Fixture LinkedIn Page ${suffix}`,
    accountType: "organization",
    connection: "browser",
    scopes: browserScopes("linkedin"),
    connected: true,
    accessApproved: true,
  }));
  snapshot.accounts.forEach((account) => {
    snapshot.capabilities[account.id] = accountCapabilities(account);
    pageProfileFixtures.set(account.id, {
      name: account.name,
      bio: "Fixture Page tagline",
      location: "",
      website: "",
    });
  });
}
if (new URLSearchParams(location.search).has("linkedin-support")) {
  browserWrites = true;
  const base = snapshot.accounts[0]!;
  snapshot.accounts = [
    {
      ...base,
      id: "linkedin-api-fixture",
      platform: "linkedin",
      name: "Fixture LinkedIn API",
      platformId: "urn:li:person:fixture",
      accountType: "member",
      connection: "oauth",
      scopes: ["w_member_social", "r_member_postAnalytics"],
      connected: true,
      accessApproved: true,
    },
    {
      ...base,
      id: "linkedin-browser-fixture",
      platform: "linkedin",
      name: "Fixture LinkedIn Browser",
      platformId: "web:linkedin:in:fixture-owner",
      accountType: "member",
      connection: "browser",
      scopes: browserScopes("linkedin"),
      connected: true,
      accessApproved: true,
    },
  ];
  for (const account of snapshot.accounts)
    snapshot.capabilities[account.id] = accountCapabilities(account);
}
if (new URLSearchParams(location.search).has("linkedin-live-comments")) {
  snapshot.accounts = [
    {
      ...snapshot.accounts[0]!,
      id: "linkedin-live-page",
      platform: "linkedin",
      accountType: "organization",
      connection: "oauth",
      name: "Fixture LinkedIn Live Page",
      platformId: "urn:li:organization:42",
      connected: true,
      accessApproved: true,
      scopes: ["r_events", "r_organization_social_feed", "w_organization_social_feed"],
    },
  ];
  snapshot.capabilities["linkedin-live-page"] = accountCapabilities(snapshot.accounts[0]!);
}
if (new URLSearchParams(location.search).has("browser-monitor")) {
  snapshot.accounts[0].connected = true;
  snapshot.accounts[0].connection = "browser";
  snapshot.accounts[0].accessApproved = true;
  snapshot.accounts[0].platformId = "42";
  snapshot.accounts[0].scopes = [...X_BROWSER_SCOPES];
  snapshot.capabilities.x = accountCapabilities(snapshot.accounts[0]);
}
const fixtureTikTokBrowser = new URLSearchParams(location.search).has("tiktok-browser");
const fixtureTikTokProfile = {
  name: "Demo TikTok",
  username: "demo.creator",
  bio: "Kısa videolar ve ürün hikâyeleri.",
  website: "https://example.com",
  followers: 12400,
  following: 120,
  likes: 32800,
  posts: 83,
};
let fixtureTikTokReviews: {
  id: string;
  change: Record<string, unknown>;
  at: number;
  state: "pending" | "done";
}[] = [];
if (fixtureTikTokBrowser || new URLSearchParams(location.search).has("tiktok")) {
  snapshot.accounts.push({
    id: "tiktok",
    platform: "tiktok",
    platformId: fixtureTikTokBrowser ? "web:tiktok:demo.creator" : "creator",
    name: "Demo TikTok",
    accountType: "member",
    connection: fixtureTikTokBrowser ? "browser" : undefined,
    scopes: fixtureTikTokBrowser ? browserScopes("tiktok") : ["user.info.basic", "video.publish"],
    connected: true,
    accessApproved: true,
    paused: false,
    executorId: "fixture",
    grants: {
      demo: fixtureTikTokBrowser
        ? ["read", "draft", "publish", "message", "reply", "comment"]
        : ["read", "draft", "publish"],
    },
    createdAt: 1,
  });
  snapshot.capabilities.tiktok = accountCapabilities(
    snapshot.accounts[snapshot.accounts.length - 1],
  );
}
let projects = [{ id: "demo", cwd: "/demo", name: "Demo project" }];
// `?two-projects`: the second account belongs to two projects, so new access needs a choice.
if (new URLSearchParams(location.search).has("two-projects")) {
  projects.push({ id: "blog", cwd: "/blog", name: "Blog" });
  snapshot.accounts[1].grants.blog = ["read"];
}
let workflowWrites = false;
const emailAccounts: EmailAccount[] = new URLSearchParams(location.search).has("saved-email")
  ? [
      {
        id: "fixture-email",
        name: "Fixture Email",
        from: "sender@example.test",
        kind: "smtp",
        host: "smtp.example.test",
        port: 587,
        secure: false,
        unsubscribeUrl: "https://example.test/unsubscribe",
        createdAt: 0,
      },
    ]
  : [];
let emailConnectionTests = 0;
function fixtureCampaignState(campaign: SocialSnapshot["campaigns"][number]) {
  const jobs = snapshot.jobs.filter((job) => job.campaignId === campaign.id);
  for (const status of ["review", "failed", "running"] as const)
    if (jobs.some((job) => job.status === status)) return status;
  if (campaign.paused) return "paused";
  if (jobs.some((job) => job.status === "queued")) return "queued";
  if (jobs.some((job) => job.status === "succeeded"))
    return jobs.every((job) => job.status === "succeeded") ? "succeeded" : "partial";
  return jobs.length ? "cancelled" : "draft";
}
// Deterministic AI activity for the Command screen; nothing here is a live Host action.
const aiActions: AiAction[] = [
  {
    id: "fixture-ai-action",
    at: Date.now() - 60000,
    actor: "ai",
    accountId: "x",
    action: "drafts.create",
    summary: "Fixture draft prepared for review",
    status: "done",
    undo: { action: "drafts.delete", input: { id: "fixture-draft" } },
  },
];
const audienceLists: SocialList[] = [];
if (new URLSearchParams(location.search).has("automatic-list")) {
  audienceLists.push({
    id: "commenters",
    name: "Commenters",
    kind: "static",
    system: "commenters",
    projectIds: ["demo"],
    createdAt: 1,
  });
}
// Project account requests (?requests): the AI asked for accounts the project lacks.
const accountRequests: SocialAccountRequest[] = [
  {
    id: "request-linkedin",
    projectId: "demo",
    projectName: "Demo project",
    platform: "linkedin",
    accountType: "organization",
    reason: "Launch announcements need a company Page the project does not have yet.",
    suggestedName: "Demo Labs",
    requestedBy: { provider: "codex", actorId: "session:fixture" },
    status: "pending",
    createdAt: 2,
    updatedAt: 2,
  },
  {
    id: "request-x",
    projectId: "demo",
    projectName: "Demo project",
    platform: "x",
    accountType: "member",
    reason: "Product updates are announced on X.",
    suggestedUsername: "demolabs",
    requestedBy: { provider: "claude", actorId: "session:fixture-2" },
    status: "pending",
    createdAt: 1,
    updatedAt: 1,
  },
];
// Owner writes of the redesigned shell. None reaches a platform; each only changes fixture state.
const shellWrites: Record<string, (input: Record<string, unknown>) => unknown> = {
  "accounts.requests.approve": (input) => {
    const request = accountRequests.find((item) => item.id === input.id)!;
    request.status = "approved";
    const accountId = `fixture-account-${snapshot.accounts.length}`;
    snapshot.accounts.push({
      id: accountId,
      platform: request.platform,
      platformId: "",
      name: request.suggestedName ?? request.platform,
      accountType: request.accountType,
      connection: "browser",
      scopes: [],
      connected: false,
      accessApproved: false,
      paused: false,
      executorId: "fixture",
      grants: { [request.projectId]: ["read", "draft"] },
      createdAt: Date.now(),
    });
    return { request: structuredClone(request), accountId };
  },
  "accounts.requests.dismiss": (input) => {
    const request = accountRequests.find((item) => item.id === input.id)!;
    request.status = "dismissed";
    return structuredClone(request);
  },
  "ai.command": (input) => ({
    planId: "fixture-plan",
    steps: [
      {
        id: "fixture-step-read",
        action: "inbox.unified",
        input: {},
        summary: `Find questions for: ${String(input.text)}`,
        needsApproval: false,
      },
      {
        id: "fixture-step-reply",
        action: "replies.send",
        input: {},
        summary: "Reply to two pricing questions",
        needsApproval: true,
      },
    ],
  }),
  "ai.stop": () => {
    snapshot.aiStopped = true;
    return { aiStopped: true };
  },
  "ai.resume": () => {
    snapshot.aiStopped = false;
    return { aiStopped: false };
  },
  "execution.enable": () => {
    snapshot.sendingEnabled = true;
    return { enabled: true };
  },
  "execution.stop": (input) => {
    // `?stop-fails`: the computer refuses to stop sending.
    if (input.stopped && new URLSearchParams(location.search).has("stop-fails"))
      throw new Error("The database is locked.");
    snapshot.stopped = input.stopped === true;
    return { stopped: snapshot.stopped };
  },
  "lists.save": (input) => {
    const list: SocialList = {
      id: `fixture-list-${audienceLists.length + 1}`,
      name: String(input.name),
      kind: "static",
      projectIds: [],
      createdAt: Date.now(),
    };
    audienceLists.push(list);
    return structuredClone(list);
  },
  "inbox.settings": (input) => {
    snapshot.pollingEnabled = input.autoRefresh === true;
    return { autoRefresh: snapshot.pollingEnabled, intervals: {} };
  },
  "policy.saveReviewed": (input) => {
    if (input.confirm !== "UPDATE_SOCIAL_POLICY")
      throw new Error("Confirm the reviewed social policy change.");
    const current = snapshot.policies ?? { global: {}, platforms: {} };
    if (JSON.stringify(input.expectedPolicies) !== JSON.stringify(current))
      throw new Error("Social policy changed. Review the latest settings before saving.");
    snapshot.policies = structuredClone(input.policies as SocialSnapshot["policies"]);
    return structuredClone(snapshot.policies);
  },
};
const extraPerson = {
  id: "contact",
  name: "Demo kişi",
  handles: new URLSearchParams(location.search).has("audience-surfaces")
    ? [{ accountId: "x", platform: "x" as const, platformId: "demo", contactId: "contact" }]
    : [],
  emails: [],
  tags: ["ürün"],
  notes: "Demo not",
  stage: "new",
  source: "manual",
  projectIds: ["demo"],
  consent: { basis: "none" },
  createdAt: 1,
  updatedAt: 1,
};
// Read-only actions of the redesigned shell. Lists start empty unless a test seeds them.
const shellReads: Record<string, (input: Record<string, unknown>) => unknown> = {
  "ai.summary": () => ({
    sentToday: 3,
    pending: 1,
    newPeople: 2,
    replyRate: 0.25,
    waitingForYou: 0,
  }),
  "ai.actions.list": () => ({ items: structuredClone(aiActions) }),
  "ai.report": () =>
    new URLSearchParams(location.search).has("extra-empty")
      ? { done: [], results: [], suggestions: [] }
      : { done: ["Demo görev tamamlandı"], results: ["Demo sonuç"], suggestions: ["Demo öneri"] },
  "accounts.requests.list": () => ({
    items: new URLSearchParams(location.search).has("requests")
      ? structuredClone(accountRequests)
      : [],
  }),
  "browser.needsHuman.list": () => {
    if (new URLSearchParams(location.search).has("extra-error"))
      throw new Error("Fixture read failure");
    return {
      items: new URLSearchParams(location.search).has("account-states")
        ? [
            {
              id: "waiting-page",
              accountId: "state-waiting",
              platform: "instagram",
              reason: "verification",
              at: Date.now() - 120_000,
            },
          ]
        : [],
    };
  },
  "browser.recipeSuggestions.list": () => ({ items: [] }),
  "calendar.window": () => ({ drafts: [], occurrences: [] }),
  "browser.settings.get": (input) => ({
    accountId: input.accountId,
    visibility: "hidden",
    desktopControl: { allowed: false },
  }),
  "people.list": () => ({
    items: new URLSearchParams(location.search).has("extra-seeded") ? [extraPerson] : [],
  }),
  "people.matchSuggestions": () => ({ suggestions: [] }),
  "people.get": () => ({
    person: extraPerson,
    interactions: [],
    enrollments: [],
    suppressed: false,
  }),
  "lists.list": () => ({ items: structuredClone(audienceLists) }),
  "captureRules.list": () => ({
    items: new URLSearchParams(location.search).has("audience-surfaces") ? surfaceCaptureRules : [],
  }),
  "sequences.list": () => ({
    items: new URLSearchParams(location.search).has("audience-surfaces") ? surfaceSequences : [],
  }),
  "sequences.stats": () => ({ sent: 0, replied: 0, positive: 0, optedOut: 0, failed: 0 }),
  "enrollments.list": () => ({ items: [] }),
  "email.accounts.list": () => ({ items: structuredClone(emailAccounts) }),
  "accounts.list": () => structuredClone(snapshot.accounts),
  "accounts.changeAccess": () => {
    // An older Host: the screen then writes the access and the level one after the other.
    throw new Error("Unsupported social operation.");
  },
  "suppressions.list": () => ({ items: [] }),
  "inbox.unified": () => ({
    items:
      new URLSearchParams(location.search).has("extra-seeded") &&
      !new URLSearchParams(location.search).has("extra-inbox-empty")
        ? [
            {
              threadId: "first",
              accountId: "x",
              platform: "x",
              kind: "message",
              person: { id: "contact", name: "Demo kişi" },
              title: "Demo kişi",
              preview: "Demo ürün sorusu",
              at: 1,
              status: "unread",
              tags: [],
            },
          ]
        : [],
    unreadable: [],
  }),
  "thread.read": () => structuredClone(snapshot.threads[0]),
  "inbox.timeline": () => ({
    personId: "contact",
    events: new URLSearchParams(location.search).has("inbox-surfaces")
      ? snapshot.threads[0].events.map((event) => ({
          ...event,
          platform: "x",
          accountId: "x",
          threadId: "first",
          kind: "message",
        }))
      : [],
    truncated: false,
  }),
  "inbox.replyOptions": () => ({ canReply: false, reason: "Fixture" }),
  "autonomy.get": (input) => ({
    ...DEFAULT_AUTONOMY,
    ...(facebookProfileFixture && input.accountId === "fixture-facebook"
      ? { levels: { ...DEFAULT_AUTONOMY.levels, publish: "approve" } }
      : {}),
    accountId: input.accountId,
    updatedAt: 1,
    updatedBy: "owner",
  }),
};
function fixtureWorkspace(input: SocialWorkspaceQuery): SocialWorkspaceResponse {
  const { cursor: previous, ...query } = input;
  let signature = 2166136261;
  for (const character of JSON.stringify([snapshot, query]))
    signature = Math.imul(signature ^ character.charCodeAt(0), 16777619);
  const cursor = `fixture-${signature >>> 0}`;
  if (previous === cursor) return { cursor, unchanged: true };
  const limit = input.limit ?? 50;
  const sections: Record<string, readonly SocialCollection[]> = {
    accounts: [],
    campaigns: ["campaigns", "jobs"],
    inbox: ["threads", "contacts", "drafts", "jobs"],
    audience: ["contacts", "threads", "drafts", "jobs"],
    plans: ["publishingPlans", "campaigns", "jobs"],
    rules: ["rules", "drafts", "jobs"],
    history: ["jobs", "campaigns", "contacts"],
    sending: [],
    settings: [],
  };
  const section = sections[input.section ?? "accounts"];
  const result = structuredClone(snapshot);
  result.pages = {};
  result.related = {};
  result.filters = {};
  result.jobCounts = {};
  result.campaignJobCounts = {};
  result.campaignStates = Object.fromEntries(
    snapshot.campaigns.map((campaign) => [campaign.id, fixtureCampaignState(campaign)]),
  );
  const inProject = (
    row: { projectIds?: string[]; projectId?: string },
    collection: SocialCollection,
  ) =>
    !input.projectId ||
    (collection === "threads"
      ? !row.projectId || row.projectId === input.projectId
      : row.projectIds
        ? row.projectIds.includes(input.projectId)
        : row.projectId === input.projectId);
  for (const job of snapshot.jobs.filter((job) => inProject(job, "jobs"))) {
    result.jobCounts[job.status] = (result.jobCounts[job.status] ?? 0) + 1;
    if (job.campaignId)
      result.campaignJobCounts[job.status] = (result.campaignJobCounts[job.status] ?? 0) + 1;
  }
  for (const collection of SOCIAL_COLLECTIONS) {
    const filter = Object.fromEntries(
      Object.entries(input.filters?.[collection] ?? {})
        .filter(([, value]) => value !== undefined && value !== "")
        .map(([key, value]) => [key, typeof value === "string" ? value.trim() : value]),
    );
    result.filters[collection] = filter;
    const rows = (snapshot[collection] ?? [])
      .filter((row) => {
        if (!inProject(row as { projectIds?: string[]; projectId?: string }, collection))
          return false;
        const value = row as unknown as Record<string, unknown>;
        if (filter.accountId && value.accountId !== filter.accountId) return false;
        if (filter.kind && value.kind !== filter.kind) return false;
        if (
          filter.firstCommentOf &&
          (value.followUp as SocialJob["followUp"])?.parentJobId !== filter.firstCommentOf
        )
          return false;
        if (filter.since !== undefined && Number(value.createdAt) < Number(filter.since))
          return false;
        if (
          filter.scheduledFrom !== undefined &&
          (Number(value.scheduledAt) < Number(filter.scheduledFrom) ||
            Number(value.scheduledAt) >= Number(filter.scheduledTo))
        )
          return false;
        if (
          filter.status &&
          (collection === "campaigns" ? result.campaignStates?.[row.id] : value.status) !==
            filter.status
        )
          return false;
        if (filter.segmentId && collection === "contacts") {
          const contact = row as SocialSnapshot["contacts"][number];
          const segment = snapshot.segments.find((item) => item.id === filter.segmentId)!;
          if (
            (segment.language && segment.language !== contact.language) ||
            !segment.tags.every((tag) => contact.tags.includes(tag)) ||
            !segment.projectIds.some((id) => contact.projectIds.includes(id))
          )
            return false;
        }
        if (filter.query) {
          let text = String(value.name ?? "");
          if (collection === "threads") {
            const thread = row as SocialSnapshot["threads"][number];
            text = `${snapshot.contacts.find((item) => item.id === thread.contactId)?.name ?? ""} ${thread.events[thread.events.length - 1]?.text ?? ""}`;
          } else if (collection === "contacts") {
            const contact = row as SocialSnapshot["contacts"][number];
            text = `${contact.name} ${contact.platformId} ${contact.tags.join(" ")}`;
          } else if (collection === "jobs") {
            const job = row as SocialSnapshot["jobs"][number];
            text = `${snapshot.accounts.find((item) => item.id === job.accountId)?.name ?? ""} ${snapshot.campaigns.find((item) => item.id === job.campaignId)?.name ?? ""} ${snapshot.contacts.find((item) => item.id === job.contactId)?.name ?? ""} ${job.payload.text} ${job.error ?? ""}`;
          }
          const language = collection === "contacts" ? "en" : "tr";
          if (
            !text
              .toLocaleLowerCase(language)
              .includes(String(filter.query).toLocaleLowerCase(language))
          )
            return false;
        }
        return true;
      })
      .sort((first, second) => {
        if (collection === "threads")
          return (
            (second as SocialSnapshot["threads"][number]).lastInboundAt -
            (first as SocialSnapshot["threads"][number]).lastInboundAt
          );
        if (collection === "jobs")
          return (
            (second as SocialSnapshot["jobs"][number]).createdAt -
            (first as SocialSnapshot["jobs"][number]).createdAt
          );
        return (
          (snapshot[collection] ?? []).indexOf(second as never) -
          (snapshot[collection] ?? []).indexOf(first as never)
        );
      });
    const offset = Math.min(
      input.offsets?.[collection] ?? 0,
      Math.max(0, Math.ceil(rows.length / limit) - 1) * limit,
    );
    result.pages[collection] = { offset, limit, total: rows.length };
    Object.assign(result, {
      [collection]: section.includes(collection)
        ? structuredClone(rows.slice(offset, offset + limit))
        : [],
    });
  }
  const threads = [
    ...result.threads,
    ...snapshot.threads.filter((thread) =>
      result.drafts.some((draft) => draft.threadId === thread.id),
    ),
  ];
  result.related.contacts = structuredClone(
    snapshot.contacts.filter(
      (contact) =>
        threads.some((thread) => thread.contactId === contact.id) ||
        result.drafts.some((draft) => draft.contactId === contact.id) ||
        result.jobs.some((job) => job.contactId === contact.id),
    ),
  );
  result.related.campaigns = structuredClone(
    snapshot.campaigns.filter(
      (campaign) =>
        result.jobs.some((job) => job.campaignId === campaign.id) ||
        result.publishingPlans?.some((plan) =>
          plan.campaigns.some((item) => item.campaignId === campaign.id),
        ),
    ),
  );
  result.related.jobs = structuredClone(
    snapshot.jobs.filter(
      (job) =>
        result.drafts.some((draft) => draft.id === job.draftId && job.status !== "cancelled") ||
        result.publishingPlans?.some(
          (plan) => plan.pendingJobId === job.id || plan.lastJobId === job.id,
        ),
    ),
  );
  result.related.threads = structuredClone(
    threads.filter((thread) => !result.threads.some((item) => item.id === thread.id)),
  );
  for (const thread of [...result.threads, ...result.related.threads]) {
    const total = thread.events.length;
    thread.hasInbound = thread.events.some((event) => event.direction === "inbound");
    thread.events = thread.events
      .slice(-1)
      .map((event) => ({ ...event, text: event.text.slice(0, 300) }));
    thread.eventsPreview = true;
    thread.eventsPage = { offset: Math.max(0, total - 1), limit: 1, total };
  }
  for (const contact of [...result.contacts, ...result.related.contacts]) {
    const total = contact.history.length;
    contact.history = contact.history.slice(-5);
    contact.historyPage = { offset: Math.max(0, total - 5), limit: 5, total };
  }
  return { cursor, unchanged: false, snapshot: result };
}
Object.assign(window, {
  socialFixtureCalls: calls,
  socialFixtureState: () => structuredClone(snapshot),
  socialFixtureWorkflowState: () => structuredClone(browserWorkflows),
  socialFixtureCloseSignupWindow: () => {
    for (const workflow of browserWorkflows)
      if (workflow.intent === "signup") workflow.status = "window_closed";
  },
  socialFixtureChangeFinalRegistration: () => {
    const workflow = browserWorkflows.find((item) => item.id === "fixture-final-workflow");
    if (workflow) workflow.updatedAt++;
  },
  socialFixtureSeedRegistration: () => {
    browserWrites = true;
    browserWorkflows.splice(0);
    snapshot.accounts = [
      {
        ...snapshot.accounts[0],
        id: "registration-tiktok",
        platform: "tiktok",
        platformId: "",
        name: "Fixture registration TikTok",
        accountType: "member",
        connection: "browser",
        scopes: [],
        connected: false,
        accessApproved: false,
      },
      {
        ...snapshot.accounts[0],
        id: "existing-linkedin",
        platform: "linkedin",
        platformId: "web:linkedin:in:fixture-existing-member",
        name: "Fixture already connected LinkedIn",
        accountType: "member",
        connection: "browser",
        scopes: browserScopes("linkedin"),
        connected: true,
        accessApproved: true,
      },
    ] as SocialSnapshot["accounts"];
    snapshot.capabilities = Object.fromEntries(
      snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
    );
  },
  socialFixtureBrowserMode: () => {
    browserWrites = true;
  },
  socialFixtureVerifyBrowser: (accountId: string) => {
    if (browserFlows[accountId]?.status !== "waiting")
      throw new Error("Fixture login is not awaiting owner verification.");
    const account = snapshot.accounts.find((item) => item.id === accountId)!;
    account.connected = true;
    account.accessApproved = true;
    account.connection = "browser";
    account.platformId = `web:${account.platform}:${account.platform === "telegram" ? "+905551234567" : "bycoda"}`;
    account.scopes =
      account.platform === "x" ? [...X_BROWSER_SCOPES] : browserScopes(account.platform);
    snapshot.capabilities[accountId] = accountCapabilities(account);
    browserFlows[accountId] = { status: "connected" };
  },
  socialFixtureSeedBrowser: () => {
    browserWrites = true;
    snapshot.sendingEnabled = true;
    snapshot.accounts = (["instagram", "telegram"] as const).map<
      SocialSnapshot["accounts"][number]
    >((platform) => ({
      id: platform,
      platform,
      platformId: `web:${platform}:${platform === "telegram" ? "+905551234567" : "bycoda"}`,
      name: platform === "telegram" ? "Bycoda Telegram" : "Bycoda Instagram",
      accountType: platform === "telegram" ? "member" : "professional",
      scopes: browserScopes(platform),
      connection: "browser",
      connected: true,
      accessApproved: true,
      paused: false,
      executorId: "fixture",
      grants: { demo: ["read", "draft", "publish", "reply", "message", "comment"] },
      createdAt: 1,
    }));
    snapshot.capabilities = Object.fromEntries(
      snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
    );
    snapshot.contacts = [
      {
        id: "browser-contact",
        accountId: "telegram",
        platformId: "123456789",
        name: "Browser recipient",
        source: "manual",
        tags: [],
        projectIds: ["demo"],
        consent: { allowed: true, source: "Fixture owner", at: 1 },
        replyEligible: true,
        commentEligible: false,
        optedOut: false,
        history: [],
      },
    ];
    snapshot.threads = [
      {
        id: "browser-thread",
        accountId: "telegram",
        platformThreadId: "123456789",
        kind: "message",
        projectId: "demo",
        contactId: "browser-contact",
        lastInboundAt: 1,
        events: [
          {
            id: "browser-inbound",
            platformId: "telegram:123456789:1",
            text: "Browser message question",
            at: 1,
            direction: "inbound",
          },
        ],
      },
    ];
    snapshot.drafts = [
      {
        id: "browser-draft",
        accountId: "telegram",
        projectId: "demo",
        kind: "reply",
        threadId: "browser-thread",
        contactId: "browser-contact",
        text: "Approved browser draft",
        factIds: [],
        media: [{ kind: "image", uploadId: "previous-image" }],
        createdAt: 1,
        approvedAt: 1,
      },
    ];
    snapshot.campaigns = [];
    snapshot.approvedCampaignIds = [];
    snapshot.policies = { global: {}, platforms: {} };
  },
  // Explicit synthetic connected identities. This never reads or verifies a live account.
  socialFixtureSeedMediaCompletion: () => {
    browserWrites = true;
    snapshot.sendingEnabled = false;
    snapshot.accounts = [
      {
        ...snapshot.accounts[0],
        id: "linkedin",
        platform: "linkedin",
        platformId: "web:linkedin:in:fixture-owner",
        name: "Fixture LinkedIn",
        accountType: "member",
        connection: "browser",
        scopes: browserScopes("linkedin"),
      },
      {
        ...snapshot.accounts[0],
        id: "tiktok",
        platform: "tiktok",
        platformId: "fixture-tiktok-creator",
        name: "Fixture TikTok API",
        accountType: "member",
        connection: "oauth",
        scopes: ["user.info.basic", "video.publish"],
      },
      {
        ...snapshot.accounts[0],
        id: "snapchat",
        platform: "snapchat",
        platformId: "web:snapchat:public_profile:fixture-bycoda",
        name: "Fixture Snapchat",
        accountType: "public_profile",
        connection: "browser",
        scopes: browserScopes("snapchat"),
      },
    ].map((account) => ({
      ...account,
      connected: true,
      accessApproved: true,
      paused: false,
      executorId: "fixture",
      grants: { demo: ["read", "draft", "publish"] },
    })) as SocialSnapshot["accounts"];
    snapshot.capabilities = Object.fromEntries(
      snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
    );
    snapshot.campaigns = [];
    snapshot.jobs = [];
    snapshot.approvedCampaignIds = [];
    snapshot.policies = { global: {}, platforms: {} };
  },
  socialFixtureSeedApiMedia: () => {
    browserWrites = true;
    snapshot.sendingEnabled = false;
    snapshot.accounts = (["instagram", "facebook", "whatsapp", "telegram"] as const).map(
      (platform): SocialSnapshot["accounts"][number] => ({
        id: platform,
        platform,
        platformId: platform === "telegram" ? "123456789" : "123456789012345",
        name: `Fixture ${platform === "instagram" ? "Instagram" : platform === "facebook" ? "Facebook" : platform === "whatsapp" ? "WhatsApp" : "Telegram"} API`,
        accountType:
          platform === "instagram"
            ? "professional"
            : platform === "facebook"
              ? "page"
              : platform === "whatsapp"
                ? "business"
                : "bot",
        connection: platform === "whatsapp" || platform === "telegram" ? "token" : "oauth",
        scopes:
          platform === "instagram"
            ? ["instagram_business_basic", "instagram_business_content_publish"]
            : platform === "facebook"
              ? ["pages_manage_posts", "pages_read_engagement"]
              : platform === "whatsapp"
                ? ["whatsapp_business_messaging", "bycoda.webhook"]
                : ["bot.send", "bot.poll"],
        connected: true,
        accessApproved: true,
        paused: false,
        executorId: "fixture",
        grants: { demo: ["read", "draft", "publish", "reply", "message"] },
        createdAt: 1,
      }),
    );
    snapshot.accounts.push({
      ...snapshot.accounts[0],
      id: "linkedin",
      platform: "linkedin",
      platformId: "urn:li:organization:12345",
      name: "Fixture LinkedIn API",
      accountType: "organization",
      connection: "oauth",
      scopes: ["w_organization_social", "r_organization_social"],
    });
    snapshot.accounts.push({
      ...snapshot.accounts[0],
      id: "snapchat-api",
      platform: "snapchat",
      platformId: "11111111-2222-4333-8444-555555555555",
      name: "Fixture Snapchat API",
      accountType: "public_profile",
      connection: "oauth",
      scopes: ["snapchat-profile-api"],
    });
    snapshot.capabilities = Object.fromEntries(
      snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
    );
    snapshot.contacts = (["whatsapp", "telegram"] as const).map((platform) => ({
      id: `${platform}-api-contact`,
      accountId: platform,
      platformId: platform === "whatsapp" ? "+905551234567" : "123456789",
      name: `Fixture ${platform} recipient`,
      source: "manual",
      tags: [],
      projectIds: ["demo"],
      consent: { allowed: true, source: "Fixture owner", at: 1 },
      replyEligible: true,
      commentEligible: false,
      optedOut: false,
      history: [],
    }));
    snapshot.threads = (["whatsapp", "telegram"] as const).map((platform) => ({
      id: `${platform}-api-thread`,
      accountId: platform,
      platformThreadId: platform === "whatsapp" ? "+905551234567" : "123456789",
      kind: "message",
      projectId: "demo",
      contactId: `${platform}-api-contact`,
      lastInboundAt: Date.now(),
      replyUntil: Date.now() + 24 * 60 * 60_000,
      events: [
        {
          id: `${platform}-api-inbound`,
          platformId: `${platform}:inbound`,
          text: `${platform} API media question`,
          at: Date.now(),
          direction: "inbound",
        },
      ],
    }));
    snapshot.drafts = (["whatsapp", "telegram"] as const).map((platform) => ({
      id: `${platform}-api-draft`,
      accountId: platform,
      projectId: "demo",
      kind: "reply",
      threadId: `${platform}-api-thread`,
      contactId: `${platform}-api-contact`,
      text: `${platform} API approved reply`,
      factIds: [],
      media: [],
      createdAt: 1,
      approvedAt: 1,
    }));
    snapshot.campaigns = [];
    snapshot.jobs = [];
    snapshot.approvedCampaignIds = [];
    snapshot.policies = { global: {}, platforms: {} };
  },
  socialFixtureHold: (action: string) => {
    heldAction = action;
  },
  socialFixtureRelease: (reject = false) => {
    heldAction = undefined;
    releaseAction?.(reject);
    releaseAction = undefined;
  },
  socialFixtureConfigure: () => {
    configured = true;
  },
  socialFixtureManyProjects: () => {
    projects = [
      { id: "demo", cwd: "/demo", name: "Demo project" },
      { id: "local", cwd: "G:/Projects/work/upstream", name: "upstream" },
      { id: "worktree", cwd: "/worktrees/upstream", name: "upstream" },
      ...Array.from({ length: 27 }, (_, index) => ({
        id: `project-${index}`,
        cwd: `/projects/service-${index}`,
        name: `Service ${index}`,
      })),
    ];
  },
  socialFixtureSeed: () => {
    snapshot.accounts[0].connected = true;
    snapshot.accounts[0].accessApproved = true;
    snapshot.accounts[0].platformId = "42";
    snapshot.accounts[0].scopes = [...X_BROWSER_SCOPES];
    snapshot.accounts[0].grants.demo = ["read", "draft", "publish", "reply", "message", "comment"];
    snapshot.capabilities.x = accountCapabilities(snapshot.accounts[0]);
    snapshot.contacts = [
      {
        id: "contact",
        accountId: "x",
        platformId: "demo-person",
        name: "Demo kişi",
        source: "manual",
        tags: ["ürün"],
        projectIds: ["demo"],
        replyEligible: true,
        commentEligible: false,
        optedOut: false,
        history: [],
      },
    ];
    snapshot.threads = ["first", "second"].map((id, index) => ({
      id,
      accountId: "x",
      platformThreadId: id,
      kind: "message",
      projectId: "demo",
      contactId: "contact",
      lastInboundAt: index + 1,
      events: [
        {
          id,
          platformId: id,
          text: index ? "İkinci konuşma" : "Demo ürün sorusu",
          at: 1,
          direction: "inbound",
        },
      ],
    }));
    snapshot.campaigns = [
      {
        id: "campaign",
        name: "Demo duyuru",
        projectIds: ["demo"],
        revision: 1,
        paused: false,
        createdAt: 1,
        variants: [
          {
            accountId: "x",
            text: "Demo duyuru içeriği",
            media: [],
            scheduledAt: Date.now() + 3600000,
            factIds: [],
          },
        ],
      },
    ];
    snapshot.profiles = [
      {
        projectId: "demo",
        productName: "Demo ürün",
        brandVoice: "Sade",
        facts: [
          {
            id: "fact",
            topic: "Destek",
            text: "Demo bilgi",
            source: "https://example.com",
            verifiedAt: 1,
          },
        ],
      },
    ];
    snapshot.drafts = [
      {
        id: "draft",
        accountId: "x",
        projectId: "demo",
        kind: "reply",
        threadId: "first",
        contactId: "contact",
        text: "Demo yanıt",
        factIds: [],
        createdAt: 1,
        reviewReason: "Metni inceleyin",
      },
    ];
    snapshot.policies = { global: { maxMessageCharacters: 40 }, platforms: {} };
    snapshot.approvedCampaignIds = ["campaign"];
  },
  // Fixture only: more content and reply rules so the AI review flows (plan, simplify) have data.
  socialFixtureSeedContacts: () => {
    snapshot.contacts.push(
      ...[
        ["ada-press", "Ada Press", "en", ["VIP"]],
        ["bo-retail", "Bo Retail Shop", "tr", []],
        ["cem-person", "Cem Yilmaz", undefined, []],
      ].map(([platformId, name, language, tags]) => ({
        id: String(platformId),
        accountId: "x",
        platformId: String(platformId),
        name: String(name),
        source: "manual" as const,
        tags: tags as string[],
        language: language as string | undefined,
        projectIds: ["demo"],
        replyEligible: false,
        commentEligible: false,
        optedOut: false,
        history: [],
      })),
    );
    snapshot.segments.push({
      id: "press-group",
      name: "Press list",
      projectIds: ["demo"],
      tags: ["press"],
    });
  },
  socialFixtureSeedAi: () => {
    snapshot.campaigns.push(
      ...["Launch week teaser", "Pricing reminder", "Customer story", "Holiday notice"].map(
        (name, index) => ({
          id: `ai-campaign-${index + 1}`,
          name,
          projectIds: ["demo"],
          revision: 1,
          paused: false,
          createdAt: 2 + index,
          variants: [
            {
              accountId: "x",
              text: `${name}: fixture post body for the AI plan review.`,
              media: [],
              scheduledAt: Date.now() + (index + 2) * 3600000,
              factIds: [],
            },
          ],
        }),
      ),
    );
    snapshot.approvedCampaignIds = ["campaign", "ai-campaign-1", "ai-campaign-2"];
    snapshot.rules = [
      {
        id: "rule-a",
        name: "Support questions",
        accountId: "x",
        projectId: "demo",
        mode: "approval",
        trigger: "message",
        topics: ["Destek", "Fiyat"],
        dailyLimit: 20,
        enabled: false,
        stopWords: ["refund", "Refund", "lawsuit"],
        answers: [
          { keyword: "help", factId: "fact" },
          { keyword: "support", factId: "fact" },
        ],
      },
      {
        id: "rule-b",
        name: "Pricing comments",
        accountId: "x",
        projectId: "demo",
        mode: "draft",
        trigger: "comment",
        topics: ["Destek"],
        dailyLimit: 10,
        enabled: false,
        stopWords: [],
        answers: [{ keyword: "price", factId: "fact" }],
      },
    ];
  },
  socialFixtureWorkflow: () => {
    workflowWrites = true;
    snapshot.sendingEnabled = true;
    snapshot.contacts.push({
      ...snapshot.contacts[0],
      id: "optout",
      name: "İletişim istemeyen kişi",
      platformId: "optout-person",
      optedOut: true,
    });
    snapshot.contacts[0].consent = { allowed: true, source: "Fixture owner", at: 1 };
    snapshot.segments = [{ id: "group", name: "Ürün grubu", projectIds: ["demo"], tags: ["ürün"] }];
    snapshot.jobs = ["succeeded", "failed", "review", "queued", "cancelled"].map(
      (status, index) => ({
        id: `job-${index}`,
        operationId: `operation-${index}`,
        dedupeKey: "campaign:campaign:1:x",
        accountId: "x",
        projectIds: ["demo"],
        provider: "owner",
        campaignId: "campaign",
        kind: "publish",
        payload: { text: `Doğrulama içeriği ${index}`, media: [] },
        status: status as SocialSnapshot["jobs"][number]["status"],
        scheduledAt: Date.now() + index * 60000,
        attempts: status === "queued" ? 0 : 1,
        createdAt: Date.now() - index * 60000,
        actorId: "owner",
        ...(status === "failed" ? { error: "Fixture platform rejected the request." } : {}),
      }),
    );
  },
  socialFixtureLargeHistory: () => {
    snapshot.threads = Array.from({ length: 125 }, (_, index) => ({
      ...snapshot.threads[0],
      id: `large-thread-${index}`,
      platformThreadId: `large-platform-${index}`,
      lastInboundAt: 125 - index,
      events: Array.from({ length: index === 124 ? 75 : 1 }, (_, event) => ({
        id: `large-event-${index}-${event}`,
        platformId: `large-event-${index}-${event}`,
        direction: "inbound" as const,
        at: event + 1,
        text:
          index === 124
            ? `${"x".repeat(400)} Archived message needle ${event}`
            : `Recent message ${index}`,
      })),
    }));
    snapshot.contacts = Array.from({ length: 125 }, (_, index) => ({
      ...snapshot.contacts[0],
      id: `large-contact-${index}`,
      name: index === 0 ? "Archived contact needle" : `Recent contact ${index}`,
      platformId: `large-person-${index}`,
      history: Array.from({ length: 75 }, (_, event) => ({
        operationId: `contact-operation-${index}-${event}`,
        kind: "inbound:message",
        at: event + 1,
      })),
    }));
    snapshot.threads.forEach((thread, index) => {
      thread.contactId = snapshot.contacts[index].id;
    });
    snapshot.jobs = Array.from({ length: 125 }, (_, index) => ({
      id: `large-job-${index}`,
      operationId: `large-operation-${index}`,
      dedupeKey: `large-key-${index}`,
      accountId: "x",
      projectIds: ["demo"],
      provider: "owner",
      actorId: "owner",
      kind: "publish" as const,
      payload: { text: index === 124 ? "Archived job needle" : `Recent job ${index}`, media: [] },
      status: index === 124 ? ("failed" as const) : ("succeeded" as const),
      createdAt: 125 - index,
      scheduledAt: 125 - index,
      attempts: 1,
    }));
    snapshot.drafts = [];
  },
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      if (new URLSearchParams(location.search).has("held-review")) {
        if (command === "begin_remote_file_copy") return "test-copy";
        if (command === "finish_remote_file_copy") return "/fixture/attachment.mp4";
        if (command === "append_remote_file_copy" || command === "open_path_with_default_app")
          return;
      }
      if (
        command === "local_host_connect" &&
        new URLSearchParams(location.search).has("live-stream")
      )
        return {
          id: "fixture",
          name: "Demo host",
          endpoint: "http://127.0.0.1:1",
          environmentId: "fixture",
          providers: [],
          capabilities: ["liveStream.v1"],
        };
      if (command === "remote_machines") {
        const here = {
          id: "fixture",
          name: "Demo host",
          endpoint: "http://127.0.0.1:1",
          localHost: true,
          environmentId: "fixture",
          providers: [],
          capabilities: [],
        };
        const studio = {
          ...here,
          id: "studio",
          name: "Studio",
          endpoint: "https://studio.test",
          localHost: false,
          environmentId: "studio",
        };
        // `?hosts=remote`: only another computer is connected. `?hosts=both`: this one as well.
        const hosts = new URLSearchParams(location.search).get("hosts");
        return hosts === "remote" ? [studio] : hosts === "both" ? [here, studio] : [here];
      }
      if (command === "plugin:event|listen") return 1;
      if (command === "social_authority_status") return null;
      if (command === "remote_request") {
        if (args.method === "liveStream.status")
          return {
            connection: { platform: "tiktok", channel: "", attempts: 0, status: "idle" },
            snapshot: {
              viewers: 0,
              totals: { diamonds: 0, gifts: 0, comments: 0, likes: 0, follows: 0, peakViewers: 0 },
              topGifters: [],
            },
            obs: { configured: true, streaming: false, scene: "Studio" },
            eulerKeyConfigured: false,
            events: [],
          };
        if (args.method === "liveStream.report") return null;
        if (args.method === "liveStream.live.status")
          return { state: "idle", canStop: false, destinations: [] };
        if (args.method === "liveStream.live.accounts")
          return {
            accounts: Array.from({ length: 7 }, (_, index) => ({
              accountId: `channel-${index + 1}`,
              platform: index > 4 ? "tiktok" : "youtube",
              label: `Fixture channel ${index + 1}`,
            })),
          };
        if (args.method === "environment.describe")
          return {
            protocolVersion: 1,
            environmentId: "fixture",
            name: "Demo host",
            providers: [
              "codex",
              "claude",
              "cursor",
              "grok",
              "opencode",
              "pi",
              "omp",
              "fx",
              "hermes",
              "antigravity",
              "acp",
            ],
            capabilities: ["social.v1", "sessions.contextReplay.v1", "liveStream.v1"],
          };
        if (args.method === "models.list")
          return {
            models: Object.fromEntries(
              (
                [
                  "codex",
                  "claude",
                  "cursor",
                  "grok",
                  "opencode",
                  "pi",
                  "omp",
                  "fx",
                  "hermes",
                  "antigravity",
                  "acp",
                ] as const
              ).map((provider) => [provider, fixtureModelSource.modelsFor(provider)]),
            ),
            errors: {},
            accounts: {},
          };
        if (args.method === "social.token.inspect" && telegramChannelFixture) {
          const input = args.params as { accountId: string; target: string };
          if (
            input.accountId !== "telegram-channel" ||
            !["@bycodaofficial", "-1001234567890"].includes(input.target)
          )
            throw new Error("Fixture channel target did not match");
          const review: SocialTelegramChannelReview = {
            reviewId: `fixture-channel-review-${telegramChannelReviews.size + 1}`,
            expiresAt: Date.now() + 120000,
            channelId: "-1001234567890",
            channelName: "Fixture Bycoda announcements",
            username: "bycodaofficial",
            botId: "123456789",
            botName: "Fixture Bycoda publisher",
          };
          telegramChannelReviews.set(review.reviewId, review);
          return structuredClone(review);
        }
        if (args.method === "social.token.connect" && telegramChannelFixture) {
          const input = args.params as { accountId: string; reviewId: string },
            review = telegramChannelReviews.get(input.reviewId);
          if (input.accountId !== "telegram-channel" || !review || Date.now() >= review.expiresAt)
            throw new Error("A current exact channel review is required");
          telegramChannelReviews.delete(input.reviewId);
          const account = snapshot.accounts.find((a) => a.id === input.accountId)!;
          Object.assign(account, {
            platformId: review.channelId,
            telegramBotId: review.botId,
            name: review.channelName,
            scopes: ["channel.publish"],
            connected: true,
            accessApproved: true,
          });
          snapshot.capabilities[account.id] = accountCapabilities(account);
          return structuredClone(account);
        }
        if (args.method === "projects.list") return structuredClone(projects);
        if (args.method === "social.browser.availability") {
          const input = args.params as {
            existingChrome?: boolean;
            acknowledgeChromeAccess?: boolean;
            accountId?: string;
          };
          if (input.existingChrome) {
            if (!input.acknowledgeChromeAccess)
              throw new Error("Fixture Chrome permission required.");
            if (new URLSearchParams(location.search).has("chrome-denied"))
              throw new Error("Fixture Chrome permission denied.");
            return {
              tabs: [
                { id: "fixture-chrome-tab", title: "Signed-in fixture account", site: "x.com" },
              ],
            };
          }
          return { available: true, reason: "Fixture Chrome only" };
        }
        if (args.method === "social.browser.begin") {
          const input = args.params as {
            accountId: string;
            acknowledgeRisk: boolean;
            existingChrome?: boolean;
            acknowledgeChromeAccess?: boolean;
            chromeTargetId?: string;
          };
          if (
            !input.acknowledgeRisk ||
            !snapshot.accounts.some((account) => account.id === input.accountId)
          )
            throw new Error("Fixture browser acknowledgement/account required.");
          if (input.existingChrome) {
            if (!input.acknowledgeChromeAccess || input.chromeTargetId !== "fixture-chrome-tab")
              throw new Error("Fixture Chrome selection required.");
            const account = snapshot.accounts.find((item) => item.id === input.accountId)!;
            Object.assign(account, {
              connected: true,
              accessApproved: true,
              connection: "browser",
              platformId: "42",
              name: "Fixture Chrome account",
              scopes: [...X_BROWSER_SCOPES],
            });
            snapshot.capabilities[account.id] = accountCapabilities(account);
            browserFlows[input.accountId] = { status: "connected" };
            return { status: "connected", expiresAt: 0, source: "existing-chrome" };
          }
          browserFlows[input.accountId] = { status: "waiting", expiresAt: Date.now() + 600000 };
          return structuredClone(browserFlows[input.accountId]);
        }
        if (
          args.method === "social.browser.workflow.cancel" &&
          (args.params as { loginFlow?: boolean }).loginFlow
        ) {
          delete browserFlows[(args.params as { accountId: string }).accountId];
          return { status: "idle" };
        }
        if (args.method === "social.browser.status") {
          const id = (args.params as { accountId: string }).accountId;
          if (
            id === "fixture-reddit" &&
            deleteParams.has("reddit-browser-network-block") &&
            redditConnectionChecks++ === 0
          )
            return {
              status: "failed",
              error: "Reddit blocked browser access for network security. Try again later.",
            };
          return structuredClone(
            browserFlows[id] ?? {
              status: snapshot.accounts.some(
                (account) =>
                  account.id === id && account.connection === "browser" && account.connected,
              )
                ? "connected"
                : "idle",
            },
          );
        }
        if (args.method === "social.media.upload") {
          const input = args.params as {
            mode?: string;
            kind?: "document";
            uploadId?: string;
            offset?: number;
            base64?: string;
          };
          if (!browserWrites) throw new Error("Fixture browser media mode is required.");
          if (!input.mode || input.mode === "begin") {
            const kind = input.kind === "document" ? "document" : input.mode ? "video" : "image";
            const bytes = atob(input.base64 ?? "");
            if (kind === "document" && (!bytes.startsWith("%PDF-") || !/%%EOF\s*$/.test(bytes)))
              throw new Error("Fixture owner PDF content is invalid.");
            const uploadId = `fixture-${kind}-${mediaUploads.size + 1}`;
            mediaUploads.set(uploadId, {
              kind,
              offset: 0,
              ...(kind === "image" ? { base64: input.base64 } : {}),
            });
            return { uploadId };
          }
          const upload = mediaUploads.get(input.uploadId ?? "");
          if (!upload) throw new Error("Fixture upload not found.");
          if (input.mode === "chunk") {
            if (input.offset !== upload.offset) throw new Error("Fixture upload order changed.");
            upload.offset += atob(input.base64 ?? "").length;
          }
          if (input.mode === "cancel") mediaUploads.delete(input.uploadId!);
          return { uploadId: input.uploadId, offset: upload.offset };
        }
        if (args.method === "social.browser.profile.read")
          return structuredClone(
            pageProfileFixtures.get((args.params as { accountId: string }).accountId) ??
              xProfileFixture,
          );
        if (args.method === "social.browser.profile.update") {
          const input = args.params as {
            accountId: string;
            confirm: string;
            patch: Record<string, string>;
          };
          if (facebookProfileFixture && input.accountId === "fixture-facebook") {
            if (input.confirm !== "UPDATE_FACEBOOK_PROFILE")
              throw new Error("Exact Facebook confirmation required.");
            const upload = input.patch.avatarUploadId ?? input.patch.bannerUploadId;
            if (upload && !mediaUploads.has(upload))
              throw new Error("Owner image upload is required.");
            return { ...xProfileFixture, ...input.patch };
          }
          const pageProfile = pageProfileFixtures.get(input.accountId);
          if (pageProfile) {
            const platform = snapshot.accounts.find(
              (account) => account.id === input.accountId,
            )?.platform;
            const allowed =
              platform === "facebook"
                ? ["avatarUploadId"]
                : platform === "instagram"
                  ? ["bio", "avatarUploadId"]
                  : ["name", "bio", "avatarUploadId"];
            const confirmation =
              platform === "facebook"
                ? "UPDATE_FACEBOOK_PROFILE"
                : platform === "instagram"
                  ? "UPDATE_INSTAGRAM_PROFILE"
                  : "UPDATE_LINKEDIN_PROFILE";
            if (input.confirm !== confirmation)
              throw new Error("Exact Page confirmation is required.");
            if (Object.keys(input.patch).some((key) => !allowed.includes(key)))
              throw new Error("Unsupported Page profile field.");
            if (input.patch.avatarUploadId && !mediaUploads.has(input.patch.avatarUploadId))
              throw new Error("Owner image upload is required.");
            const updated = {
              ...pageProfile,
              ...(input.patch.name !== undefined ? { name: input.patch.name } : {}),
              ...(input.patch.bio !== undefined ? { bio: input.patch.bio } : {}),
            };
            pageProfileFixtures.set(input.accountId, updated);
            return structuredClone(updated);
          }
          const patch = (args.params as { patch: Partial<typeof xProfileFixture> }).patch;
          xProfileFixture = { ...xProfileFixture, ...patch };
          return structuredClone(xProfileFixture);
        }
        if (args.method === "social.browser.profile.follow")
          return {
            handle: (args.params as { handle: string }).handle,
            platformId: "123",
            following: true,
            changed: true,
          };
        if (
          args.method === "social.monitoring.status" &&
          (args.params as { accountId: string }).accountId !== "x"
        ) {
          const id = (args.params as { accountId: string }).accountId;
          const available = snapshot.capabilities[id] ?? [];
          const coverage = [
            ...(available.some(
              (item) => item.operation === "comments.read" && item.status === "available",
            )
              ? [{ channel: "comments", status: "read" }]
              : []),
            ...(available.some(
              (item) => item.operation === "inbox.read" && item.status === "available",
            )
              ? [{ channel: "messages", status: "read" }]
              : []),
          ];
          return {
            status: coverage.length ? "healthy" : "idle",
            pollingEnabled: false,
            accountActive: true,
            checkedAt: Date.now(),
            coverage,
          };
        }
        if (args.method === "social.monitoring.status")
          return {
            status: "partial",
            pollingEnabled: true,
            accountActive: true,
            checkedAt: Date.parse("2026-10-19T00:00:00Z"),
            coverage: [
              { channel: "mentions", status: "read" },
              { channel: "messages", status: "unavailable" },
            ],
          };
        if (args.method === "social.browser.workflow.status") {
          const { accountId } = args.params as { accountId: string };
          for (const workflow of browserWorkflows)
            if (workflow.accountId === accountId && workflow.status === "queued")
              workflow.status = "awaiting_owner";
          return {
            available: true,
            reason: "Fixture only",
            workflows: structuredClone(
              browserWorkflows.filter((item) => item.accountId === accountId),
            ),
          };
        }
        if (args.method === "social.browser.registration.review") {
          const input = args.params as {
            accountId: string;
            workflowId: string;
            expectedUpdatedAt: number;
          };
          const workflow = browserWorkflows.find(
            (item) => item.id === input.workflowId && item.accountId === input.accountId,
          );
          if (
            !workflow ||
            workflow.updatedAt !== input.expectedUpdatedAt ||
            workflow.registrationSubmission
          )
            throw new Error("Final registration changed or was already attempted.");
          const observed: SocialRegistrationReview = {
            reviewId: `review-${workflow.updatedAt}`,
            workflowId: workflow.id,
            accountId: workflow.accountId,
            updatedAt: workflow.updatedAt,
            expiresAt: Date.now() + 120000,
            platform: "linkedin",
            administrator: { id: "web:linkedin:in:fixture-admin", name: "Fixture Administrator" },
            fields: {
              displayName: "Bycoda",
              username: "bycoda",
              industry: "Software Development",
              organizationSize: "0–1 employees",
              organizationType: "Self-employed",
            },
            details: [
              { label: "Page name", value: "Bycoda" },
              { label: "Public username", value: "bycoda" },
              { label: "Industry", value: "Software Development" },
              { label: "Organization size", value: "0–1 employees" },
              { label: "Organization type", value: "Self-employed" },
            ],
            terms: {
              text: "I accept the LinkedIn Page Terms and confirm I am authorized to create this Page.",
              url: "https://www.linkedin.com/legal/l/page-terms",
            },
            submitLabel: "Create observed Page",
          };
          finalRegistrationReviews.set(observed.reviewId, observed);
          return structuredClone(observed);
        }
        if (args.method === "social.browser.registration.submit") {
          const input = args.params as {
            accountId: string;
            workflowId: string;
            expectedUpdatedAt: number;
            reviewId: string;
            confirm: string;
          };
          const workflow = browserWorkflows.find(
            (item) => item.id === input.workflowId && item.accountId === input.accountId,
          );
          const observed = finalRegistrationReviews.get(input.reviewId);
          if (
            !workflow ||
            !observed ||
            workflow.updatedAt !== input.expectedUpdatedAt ||
            observed.updatedAt !== workflow.updatedAt ||
            observed.accountId !== input.accountId ||
            input.confirm !== "CREATE_LINKEDIN_PAGE" ||
            workflow.registrationSubmission
          )
            throw new Error("Exact current owner review is required.");
          workflow.registrationSubmission = {
            id: "fixture-attempt",
            state: "unknown",
            attemptedAt: Date.now(),
            expectedResourceDigest: "a".repeat(64),
          };
          workflow.updatedAt++;
          finalRegistrationReviews.delete(input.reviewId);
          return structuredClone(workflow);
        }
        if (args.method === "social.browser.registration.reconcile") {
          const input = args.params as {
            accountId: string;
            workflowId: string;
            expectedUpdatedAt: number;
            resourceId: string;
          };
          const workflow = browserWorkflows.find(
            (item) => item.id === input.workflowId && item.accountId === input.accountId,
          );
          if (
            !workflow ||
            workflow.updatedAt !== input.expectedUpdatedAt ||
            workflow.registrationSubmission?.state !== "unknown" ||
            !workflow.registrationSubmission.expectedResourceDigest ||
            input.resourceId !== "145372363"
          )
            throw new Error("Existing Page does not match the original reviewed resource.");
          workflow.registrationSubmission = {
            ...workflow.registrationSubmission,
            state: "created",
            resourceId: input.resourceId,
            resourceUrl: `https://www.linkedin.com/company/${input.resourceId}/`,
          };
          workflow.updatedAt++;
          return structuredClone(workflow);
        }
        if (args.method === "social.browser.workflow.begin") {
          const input = args.params as {
            accountId: string;
            intent: import("../../../src/features/social/model/socialBrowser").SocialBrowserIntent;
            registration?: SocialRegistrationProfile;
          };
          const account = snapshot.accounts.find((item) => item.id === input.accountId)!;
          if (input.intent === "signup" && account.connected)
            throw new Error("Fixture account is already connected.");
          if (
            browserWorkflows.some(
              (item) =>
                item.accountId === account.id && ["queued", "awaiting_owner"].includes(item.status),
            )
          )
            throw new Error("Fixture browser action is already active.");
          const workflow: import("../../../src/features/social/model/socialBrowser").SocialBrowserWorkflow =
            {
              id: `workflow-${browserWorkflows.length}`,
              accountId: account.id,
              platform: account.platform,
              intent: input.intent,
              status:
                input.intent === "inbox" &&
                new URLSearchParams(location.search).has(`${account.platform}-chat`)
                  ? "queued"
                  : "awaiting_owner",
              outcome: "unverified",
              createdAt: Date.now(),
              updatedAt: Date.now(),
              expiresAt: Date.now() + 1200000,
              ...(input.intent === "signup" && input.registration
                ? {
                    registration: fixtureRegistrationProgress(account.platform, input.registration),
                  }
                : {}),
            };
          browserWorkflows.unshift(workflow);
          return structuredClone(workflow);
        }
        if (args.method === "social.browser.registration.advance") {
          const input = args.params as {
            accountId: string;
            workflowId: string;
            expectedUpdatedAt: number;
            registration: SocialRegistrationProfile;
          };
          const account = snapshot.accounts.find((item) => item.id === input.accountId)!;
          const workflow = browserWorkflows.find(
            (item) => item.accountId === input.accountId && item.id === input.workflowId,
          );
          if (
            account.connected ||
            !workflow ||
            workflow.intent !== "signup" ||
            workflow.status !== "awaiting_owner" ||
            workflow.updatedAt !== input.expectedUpdatedAt
          )
            throw new Error("Fixture registration changed. Refresh its status.");
          workflow.registration = fixtureRegistrationProgress(account.platform, input.registration);
          workflow.updatedAt = Math.max(Date.now(), workflow.updatedAt + 1);
          return structuredClone(workflow);
        }
        if (args.method === "social.browser.workflow.cancel") {
          const { accountId, workflowId } = args.params as {
            accountId: string;
            workflowId?: string;
          };
          for (const workflow of browserWorkflows)
            if (
              workflow.accountId === accountId &&
              (!workflowId || workflow.id === workflowId) &&
              ["queued", "awaiting_owner"].includes(workflow.status)
            )
              workflow.status = "cancelled";
          return null;
        }
        if (args.method === "social.oauth.availability")
          return Object.fromEntries(
            Object.keys(SOCIAL_ACCOUNT_TYPES).map((platform) => [
              platform,
              {
                configured:
                  (platform === "x" && configured) ||
                  (platform === "telegram" && telegramChannelFixture),
                reason: "Fixture configuration",
              },
            ]),
          );
        if (args.method === "social.oauth.status") return { status: oauthStatus, candidates: [] };
        if (args.method === "social.tiktok.creator")
          return {
            nickname: "Demo TikTok",
            privacyOptions: ["SELF_ONLY", "PUBLIC_TO_EVERYONE"],
            commentDisabled: true,
            duetDisabled: false,
            stitchDisabled: false,
            maxDurationSeconds: 60,
          };
        if (args.method === "social.oauth.begin") {
          oauthStatus = "waiting";
          return {
            url: "https://platform.test/authorize",
            expiresAt: Date.now() + 100000,
          };
        }
        if (args.method === "social.browser.linkedin.manage") {
          const operation = (args.params as { operation?: string } | undefined)?.operation;
          if (operation === "member.read")
            return { section: "headline", value: "Fixture product studio" };
          if (operation === "network.list")
            return {
              complete: false,
              people: [
                {
                  platformId: "web:linkedin:in:fixture-ada",
                  url: "https://www.linkedin.com/in/fixture-ada/",
                  name: "Ada Fixture",
                },
              ],
            };
        }
        if (args.method === "social.request") {
          const params = args.params as { action: string; input?: Record<string, unknown> };
          if (params.action === "x.apply") {
            const { accountId, kind, postId, confirm, intentId } = params.input ?? {};
            if (
              !new URLSearchParams(location.search).has("x-browser-delete") ||
              accountId !== "x" ||
              kind !== "deletePost" ||
              postId !== "123456789" ||
              confirm !== "APPLY_X_ACTION" ||
              typeof intentId !== "string"
            )
              throw new Error("The fixture expected an exact reviewed X post deletion.");
            return { status: "applied", result: { postId } };
          }
          if (params.action === "youtube.videos.list")
            return {
              items:
                params.input?.accountId === "youtube-browser"
                  ? youtubeStudioVideoDeleted
                    ? []
                    : [{ id: "shortDemo01", title: "Studio test Short" }]
                  : [
                      {
                        id: "shortDemo01",
                        title: "Summer release",
                        privacy: "public",
                        description: "Release notes and demo.",
                      },
                    ],
            };
          if (params.action === "youtube.video.update") return { status: "done" };
          if (params.action === "youtube.video.delete")
            if (params.input?.accountId === "youtube-browser") {
              if (
                params.input.videoId !== "shortDemo01" ||
                params.input.confirm !== true ||
                youtubeStudioVideoDeleted
              )
                throw new Error("Fixture requires one confirmed Studio video deletion.");
              youtubeStudioVideoDeleted = true;
              return { status: "done", result: { id: "shortDemo01", deleted: true } };
            } else throw new Error("Fixture YouTube deletion denied.");
          if (params.action === "youtube.channel.read")
            return {
              name: "Fixture channel",
              handle: "@fixture",
              description: "Independent videos and live shows.",
            };
          if (params.action === "youtube.analytics.report" && params.input?.kind === "earnings")
            return {
              status: "needs_scope",
              reasonCode: "youtube_monetary_scope_required",
              requiredScopes: ["https://www.googleapis.com/auth/yt-analytics-monetary.readonly"],
            };
          if (params.action === "youtube.analytics.report")
            return {
              status: "ok",
              rows: [{ views: 41820, estimatedMinutesWatched: 5228, subscribersGained: 164 }],
            };
          if (params.action === "youtube.quota.status")
            return { day: "2026-11-18", units: 53, searchCalls: 1, uploadCalls: 0 };
          if (params.action === "youtube.subscriptions.list")
            return {
              items: [
                {
                  id: "subscription-1",
                  channelId: "UC" + "b".repeat(22),
                  title: "Fixture subscriber",
                },
              ],
            };
          if (params.action === "youtube.broadcasts.list")
            return {
              broadcasts: [
                {
                  id: "liveDemo001",
                  title: "Friday livestream",
                  status: "ready",
                  privacyStatus: "unlisted",
                },
              ],
            };
          if (params.action === "youtube.comments.list") return { comments: [] };
          if (params.action === "youtube.community.list")
            return {
              items: [
                {
                  id: "UgFixturePost001",
                  text: "Fixture Community release",
                  status: params.input?.status ?? "published",
                  url: "https://www.youtube.com/post/UgFixturePost001",
                },
              ],
            };
          if (
            params.action === "youtube.community.publish" ||
            params.action === "youtube.community.edit"
          )
            return { status: "done" };
          if (params.action === "youtube.community.delete")
            return { status: "done", result: { id: params.input?.postId, deleted: true } };
          if (new URLSearchParams(location.search).has("youtube-banner-review")) {
            if (params.action === "youtube.operations.list")
              return {
                items:
                  params.input?.accountId === "youtube-api"
                    ? [
                        {
                          id: "owner-banner",
                          accountId: "youtube-api",
                          action: "youtube.channel.update",
                          status: "awaiting_approval",
                          input: {
                            accountId: "youtube-api",
                            patch: {
                              country: "TR",
                              description: "",
                              keywords: "",
                              bannerUploadId: "winter-banner",
                            },
                          },
                        },
                      ]
                    : [],
              };
            if (params.action === "youtube.operation.approve") return { status: "done" };
            if (
              params.action === "programs.media-preview" &&
              params.input?.youtubeOperationId === "owner-banner" &&
              params.input?.accountId === "youtube-api" &&
              params.input?.uploadId === "winter-banner"
            ) {
              const canvas = document.createElement("canvas");
              canvas.width = 640;
              canvas.height = 180;
              const draw = canvas.getContext("2d")!;
              draw.fillStyle = "#173a44";
              draw.fillRect(0, 0, 640, 180);
              draw.fillStyle = "#74ccbd";
              draw.beginPath();
              draw.arc(531, 89, 132, 0, 2 * Math.PI);
              draw.fill();
              draw.fillStyle = "#f9c882";
              draw.beginPath();
              draw.arc(512, 68, 48, 0, 2 * Math.PI);
              draw.fill();
              draw.fillStyle = "#effafa";
              draw.font = "bold 36px sans-serif";
              draw.fillText("Winter Workshop", 30, 98);
              const data = canvas.toDataURL().split(",")[1]!,
                size = atob(data).length;
              return params.input.offset === 0
                ? { offset: 0, length: size, data }
                : { mime: "image/png", size, name: "attachment.png", version: "banner-v1" };
            }
          }
          if (params.action === "youtube.operations.list")
            return {
              items: [
                {
                  id: "fixture-review",
                  accountId: "youtube-api",
                  action: "youtube.video.update",
                  input: {
                    accountId: "youtube-api",
                    videoId: "shortDemo01",
                    patch: { title: "Summer release" },
                  },
                  status: "awaiting_approval",
                },
              ],
            };
          if (params.action === "youtube.monetization.status") return { status: "needs_human" };
          if (params.action === "x.lists")
            return params.input?.listId
              ? { items: [{ id: "1002", username: "studiofan", name: "Studio Fan" }] }
              : {
                  items: [
                    { id: "2001", name: "Studio friends", private: false, memberCount: 12 },
                    { id: "2002", name: "Press", private: true, memberCount: 4 },
                  ],
                };
          if (params.action === "linkedin.analytics")
            return { source: "api", metrics: { impressions: 1247, reactions: 46, comments: 12 } };
          if (params.action === "linkedin.live.status")
            return { state: "missing", studioUrl: "https://www.linkedin.com/video/golive/manage/" };
          if (params.action === "linkedin.live.comments.read")
            return {
              eventId: params.input?.eventId,
              postId: "urn:li:ugcPost:123",
              comments: [
                {
                  id: "urn:li:comment:(urn:li:activity:123,456)",
                  actor: "urn:li:person:demo",
                  text: "Bir ürün demosu olacak mı?",
                },
              ],
            };
          if (deleteFixture && params.action === `${deleteFixture}.posts.published`)
            return {
              posts: [
                {
                  jobId: `${deleteFixture}-qa`,
                  postId: deleteFixture === "telegram" ? "-1001234567890:7" : "t3_qa123",
                  title: "Test yayını",
                  ...(deleteFixture === "reddit"
                    ? { subreddit: deleteParams.has("profile-target") ? "u_bycoda" : "bycodatest" }
                    : {}),
                  url:
                    deleteFixture === "telegram"
                      ? "https://t.me/c/1234567890/7"
                      : "https://www.reddit.com/comments/qa123/",
                  deletion: deleteStatus,
                },
              ],
            };
          if (deleteFixture && params.action === `${deleteFixture}.post.delete`) {
            deleteStatus = deleteParams.has("delete-review") ? "review" : "deleted";
            return { status: deleteStatus };
          }
          if (facebookFixture) {
            if (facebookProfileFixture && params.action === "facebook.page.uploadPhoto") {
              const { kind, uploadId, confirm } = params.input ?? {};
              if (
                (kind !== "avatar" && kind !== "cover") ||
                !mediaUploads.has(String(uploadId)) ||
                confirm !== "UPLOAD_FACEBOOK_PAGE_PHOTO"
              )
                throw new Error("Expected owner upload and Facebook confirmation.");
              return {
                status: "updated",
                updated: [kind === "avatar" ? "avatarPhotoId" : "coverPhotoId"],
              };
            }
            if (facebookProfileFixture && params.action === "facebook.management.approve") {
              if (params.input?.forChat !== true) throw new Error("Expected chat approval.");
              return { ...(params.input.reviewed as Record<string, unknown>), status: "approved" };
            }
            if (params.action === "facebook.management.list")
              return {
                requests: [
                  {
                    id: "request-1",
                    accountId: "fixture-facebook",
                    pageId: "123",
                    projectId: "demo",
                    operation: "facebook.page.update",
                    details: { patch: { about: "More studio workshops" } },
                    status: "pending",
                    createdAt: 1763452800000,
                  },
                  ...(facebookProfileFixture
                    ? [
                        {
                          id: "request-2",
                          accountId: "fixture-facebook",
                          pageId: "123",
                          projectId: "demo",
                          operation: "facebook.post.edit",
                          details: { postId: "123_456", text: "Edited studio schedule" },
                          status: "pending",
                          createdAt: 1763452800000,
                        },
                      ]
                    : []),
                ],
              };
            if (params.action === "inbox.unified")
              return {
                items: [
                  {
                    threadId: "facebook-comment",
                    accountId: "fixture-facebook",
                    platform: "facebook",
                    kind: "comment",
                    title: "Fixture viewer",
                    preview: "When is the next workshop?",
                    at: snapshot.threads[0].lastInboundAt,
                    status: "unread",
                    tags: [],
                  },
                ],
                unreadable: [],
              };
            if (params.action === "inbox.replyOptions") return { canReply: true };
            if (params.action === "thread.read")
              return structuredClone(
                snapshot.threads.find((thread) => thread.id === params.input?.id),
              );
            if (params.action === "facebook.page.read")
              return {
                id: "123",
                name: "Fixture Facebook Page",
                username: "fixturepage",
                category: "Creator",
                about: "Photography and workshops",
                description: "Local studio and creator workshops.",
                website: "https://example.test/",
                phone: "+90 555 010 0101",
                followersCount: 1270,
                fanCount: 932,
              };
            if (params.action === "facebook.post.delete" && facebookFixture)
              return { deleted: true };
            if (
              params.action === "facebook.posts.list" ||
              params.action === "facebook.mentions.list"
            )
              return {
                posts: [{ id: "123_789", text: "Fixture studio announcement", at: 1763452800000 }],
              };
            if (params.action === "facebook.insights.read")
              return {
                metrics: [{ name: "page_media_view", values: [{ value: 240 }], available: true }],
              };
            if (params.action === "facebook.earnings.read")
              return {
                metrics: [
                  { name: "monetization_approximate_earnings", values: [], available: false },
                ],
              };
            if (params.action === "facebook.live.list")
              return {
                broadcasts: [
                  {
                    id: "101",
                    title: "Fixture live workshop",
                    phase: "unpublished",
                    encoderReady: true,
                  },
                ],
              };
            if (params.action === "facebook.live.comments")
              return {
                comments: [
                  {
                    id: "101_456",
                    text: "When does it begin?",
                    authorName: "Fixture viewer",
                    canReply: true,
                  },
                ],
              };
          }
          if (params.action === heldAction)
            await new Promise<void>((resolve, reject) => {
              releaseAction = (fail) =>
                fail ? reject(new Error("Fixture request rejected.")) : resolve();
            });
          // TikTok account fixture. No provider or real credentials are used.
          if (fixtureTikTokBrowser && params.input?.accountId === "tiktok") {
            const input = params.input;
            switch (params.action) {
              case "tiktok.profile.read":
                return fixtureTikTokProfile;
              case "tiktok.profile.update":
                if (input.confirm !== true) throw new Error("Expected profile confirmation.");
                Object.assign(fixtureTikTokProfile, input.patch);
                return fixtureTikTokProfile;
              case "tiktok.privacy.read":
                return {
                  privateAccount: false,
                  comments: "everyone",
                  duet: "friends",
                  stitch: "followers",
                };
              case "tiktok.analytics.read":
                return {
                  source: "studio",
                  period: "Son 28 gün",
                  metrics: [
                    { key: "postViews", displayValue: "128.450" },
                    { key: "profileViews", displayValue: "1.240" },
                  ],
                };
              case "tiktok.earnings.read":
                return {
                  source: "studio",
                  status: "available",
                  period: "Kasım 2026",
                  metrics: [
                    { key: "estimatedRewards", displayValue: "₺ 450,50" },
                    { key: "diamonds", displayValue: "120" },
                  ],
                };
              case "tiktok.audience.list":
                return {
                  people: [
                    {
                      platformId: "web:tiktok:demo.fan",
                      username: "demo.fan",
                      name: "Demo takipçi",
                    },
                  ],
                };
              case "tiktok.comments.list":
              case "tiktok.mentions.list":
              case "tiktok.messages.list":
                return {
                  events: [
                    {
                      eventId: "tiktok-fixture-event",
                      threadId: "185001",
                      postId: "746001",
                      contactId: "web:tiktok:demo.fan",
                      contactName: "Demo takipçi",
                      text: "Yeni video ne zaman geliyor?",
                      kind: "comment",
                      at: 1786978800000,
                    },
                  ],
                  coverage: [{ status: "partial" }],
                };
              case "tiktok.comments.sync":
              case "tiktok.messages.sync":
                return { ingested: 1 };
              case "tiktok.changes.request": {
                const { accountId: _, ...change } = input;
                const row = {
                  id: `review-${fixtureTikTokReviews.length + 1}`,
                  change,
                  at: 1786978800000,
                  state: "pending" as const,
                };
                fixtureTikTokReviews.push(row);
                return row;
              }
              case "tiktok.changes.list":
                return fixtureTikTokReviews;
              case "tiktok.changes.apply":
                if (input.confirm !== true) throw new Error("Expected exact approval.");
                fixtureTikTokReviews = fixtureTikTokReviews.map((row) =>
                  row.id === input.reviewId ? { ...row, state: "done" } : row,
                );
                return { followed: true };
              case "tiktok.live.setup":
                return { credentialSaved: true, eligible: true };
              case "tiktok.business.status":
                return { approved: false, connected: false };
            }
          }
          if (snapchatUiFixture && params.action.startsWith("snapchat."))
            return snapchatFixtureResult(params.action, params.input);
          if (publishingFixture) {
            const result = publishingResult(snapshot, params.action, params.input);
            if (result !== undefined) return result;
          }
          if (isRulesAction(params.action))
            return rulesResult(snapshot, params.action, params.input);
          // Publishing kit reads: every list starts empty and each account uses the built-in times.
          if (["sets.list", "signatures.list", "feeds.list", "boosts.list"].includes(params.action))
            return [];
          if (params.action === "library.list") return { items: [] };
          if (params.action === "slots.list")
            return ((params.input?.accountIds ?? []) as string[]).map((accountId) => ({
              accountId,
              timeZone: "Europe/Istanbul",
              slots: ["09:00", "13:00", "18:00"].map((time) => ({
                days: [1, 2, 3, 4, 5, 6, 7],
                time,
              })),
              isDefault: true,
            }));
          if (params.action === "metrics.bestTimes")
            return {
              accountId: params.input?.accountId,
              timeZone: "Europe/Istanbul",
              times: [],
              posts: 0,
              enough: false,
              minimumPosts: 20,
            };
          if (params.action === "programs.media-preview") {
            const uploadId = String(params.input?.uploadId ?? "");
            const upload = mediaUploads.get(uploadId);
            if (!upload || upload.kind !== "image" || !upload.base64)
              throw new Error("Fixture owner image upload not found.");
            const bytes = atob(upload.base64);
            if (bytes.length > 5 * 1024 * 1024)
              throw new Error("Fixture image preview exceeds its bound.");
            const mime =
              bytes.charCodeAt(0) === 137 && bytes.charCodeAt(1) === 80
                ? "image/png"
                : bytes.charCodeAt(0) === 255 && bytes.charCodeAt(1) === 216
                  ? "image/jpeg"
                  : undefined;
            if (!mime) throw new Error("Fixture image preview is unavailable.");
            return { base64: upload.base64, mime };
          }
          // Fixture only: deterministic stand-in for the Host reply suggestion. It stores nothing.
          if (params.action === "replies.suggest") {
            const ids = ((params.input ?? {}).factIds as string[]) ?? [];
            const facts = snapshot.profiles.flatMap((profile) => profile.facts);
            return {
              text: `Fixture reply: ${facts
                .filter((fact) => ids.includes(fact.id))
                .map((fact) => fact.text)
                .join(" ")}`,
              factIds: ids,
              agent: { provider: "codex", model: "fixture-model" },
            };
          }
          // Fixture only: deterministic stand-ins for the Host AI bridges. They store nothing and
          // never contact a provider; the real operations are owner-only, read-only proposals.
          if (params.action === "plans.suggest") {
            const input = params.input ?? {};
            const pool = snapshot.campaigns.filter(
              (campaign) =>
                campaign.projectIds.includes(String(input.projectId)) &&
                campaign.variants.some((variant) => variant.accountId === input.accountId) &&
                (!Array.isArray(input.campaignIds) || input.campaignIds.includes(campaign.id)),
            );
            const chosen = pool.slice(0, 3);
            return {
              accountId: input.accountId,
              projectId: input.projectId,
              name: "Weekday announcements (AI draft)",
              campaignIds: chosen.map((campaign) => campaign.id),
              schedule: {
                timeZone: "Europe/Istanbul",
                startTime: "09:00",
                endTime: "18:00",
                minIntervalMinutes: 360,
                maxIntervalMinutes: 720,
              },
              rationale:
                "Fixture rationale: one post per working-day window, oldest approved content first.",
              excluded: pool.slice(3).map((campaign) => ({
                campaignId: campaign.id,
                reason: "Fixture reason: similar to an earlier pool entry.",
              })),
              unapprovedCampaignIds: chosen
                .filter((campaign) => !snapshot.approvedCampaignIds?.includes(campaign.id))
                .map((campaign) => campaign.id),
              questions: ["Which days should the plan avoid?"],
              agent: { provider: "codex", model: "fixture-model" },
              requiresOwnerActivation: true,
            };
          }
          if (params.action === "rules.simplify") {
            const input = params.input ?? {};
            const rules = snapshot.rules.filter(
              (rule) =>
                rule.accountId === input.accountId &&
                rule.projectId === input.projectId &&
                (!Array.isArray(input.ruleIds) || input.ruleIds.includes(rule.id)),
            );
            const [first, ...rest] = rules;
            if (!first)
              return {
                accountId: input.accountId,
                projectId: input.projectId,
                proposals: [],
                unchangedRuleIds: [],
                notes: [],
                agent: { provider: "codex", model: "fixture-model" },
                requiresOwnerActivation: true,
              };
            const stopWords = [...new Set(first.stopWords.map((word) => word.toLowerCase()))];
            const topics = first.topics.slice(0, 1);
            const proposed = {
              name: `${first.name} (simplified)`,
              accountId: first.accountId,
              projectId: first.projectId,
              mode: first.mode,
              trigger: first.trigger,
              topics,
              dailyLimit: Math.max(1, Math.min(first.dailyLimit, 5)),
              stopWords,
              answers: first.answers.slice(0, 1),
              ...(first.agent ? { agent: first.agent } : {}),
            };
            const changes = (["name", "topics", "dailyLimit", "stopWords", "answers"] as const)
              .filter((field) => JSON.stringify(proposed[field]) !== JSON.stringify(first[field]))
              .map((field) => ({ field, before: first[field], after: proposed[field] }));
            return {
              accountId: input.accountId,
              projectId: input.projectId,
              proposals: [
                {
                  ruleId: first.id,
                  ruleName: first.name,
                  proposed,
                  changes,
                  reason: "Fixture reason: one topic and one answer cover the same questions.",
                },
              ],
              unchangedRuleIds: rest.map((rule) => rule.id),
              notes: ["Fixture note: stop words were kept."],
              agent: { provider: "codex", model: "fixture-model" },
              requiresOwnerActivation: true,
            };
          }
          // Fixture only: deterministic stand-in for the Host contact tag proposals. Draft only: it
          // stores nothing and never touches consent or opt-out.
          if (params.action === "contacts.suggestTags") {
            const input = params.input ?? {};
            const subjects = (
              (input.rows as
                | { ref: string; name: string; language?: string; tags?: string[] }[]
                | undefined) ??
              (input.contactIds as string[]).map((id) => {
                const contact = snapshot.contacts.find((item) => item.id === id)!;
                return {
                  ref: contact.id,
                  name: contact.name,
                  language: contact.language,
                  tags: contact.tags,
                };
              })
            ).slice(0, 100);
            const known = new Set(snapshot.contacts.flatMap((contact) => contact.tags));
            const proposals = subjects.flatMap((subject) => {
              const have = new Set(subject.tags ?? []);
              const tags = [
                ...(/press|blog|news/i.test(subject.name)
                  ? [{ tag: "press", reason: `“${subject.name}” points to press or a blog.` }]
                  : []),
                ...(/shop|retail|store/i.test(subject.name)
                  ? [{ tag: "retail", reason: `“${subject.name}” looks like a shop.` }]
                  : []),
                ...(subject.language
                  ? [
                      {
                        tag: `lang-${subject.language}`,
                        reason: `The contact’s language is ${subject.language}.`,
                      },
                    ]
                  : []),
              ]
                .filter((entry) => !have.has(entry.tag))
                .map((entry) => ({ ...entry, isNew: !known.has(entry.tag) }));
              return tags.length
                ? [
                    {
                      ref: subject.ref,
                      name: subject.name,
                      currentTags: subject.tags ?? [],
                      tags,
                      segments: tags.some((entry) => entry.tag === "press")
                        ? snapshot.segments
                            .filter((segment) => segment.tags.includes("press"))
                            .map((segment) => ({ id: segment.id, name: segment.name }))
                        : [],
                    },
                  ]
                : [];
            });
            return {
              accountId: input.accountId,
              projectId: input.projectId,
              proposals,
              unchangedRefs: subjects
                .map((subject) => subject.ref)
                .filter((ref) => !proposals.some((proposal) => proposal.ref === ref)),
              notes: ["Fixture note: suggestions come from the names only."],
              agent: { provider: "codex", model: "fixture-model" },
              draftOnly: true,
            };
          }
          if (params.action === "facts.suggest") {
            const input = params.input ?? {};
            const source = String(input.sourceText ?? "");
            const sentences = source
              .split(/(?<=[.!?])\s+/)
              .map((sentence) => sentence.trim())
              .filter((sentence) => sentence.length > 12)
              .slice(0, 4);
            const existing = snapshot.profiles
              .filter((profile) => profile.projectId === input.projectId)
              .flatMap((profile) => profile.facts);
            return {
              accountId: input.accountId,
              projectId: input.projectId,
              sourceLabel: String(input.sourceLabel ?? ""),
              suggestions: sentences.map((sentence, index) => ({
                id: `suggestion-${index + 1}`,
                topic: ["Pricing", "Support", "Availability", "Features"][index % 4],
                text: sentence,
                quote: sentence,
                ...(existing.find((fact) => fact.text === sentence)
                  ? { duplicateOfFactId: existing.find((fact) => fact.text === sentence)!.id }
                  : {}),
              })),
              skipped: 1,
              agent: { provider: "codex", model: "fixture-model" },
              verified: false,
            };
          }
          if (repeatAccess && params.action === "rules.access")
            return [{ accountId: "multi-facebook", projectId: "demo", add: ["draft", "publish"] }];
          if (programFixture && params.action.startsWith("programs.")) {
            const input = params.input ?? {};
            if (params.action === "programs.list") return structuredClone(programRecords);
            if (params.action === "programs.features")
              return {
                capability: "social.programs.v2",
                executorId: "fixture",
                images: ["codex", "gemini", "comfyui"].map((provider) => ({
                  provider,
                  available: true,
                  reason: "Fixture only",
                  models: [`${provider}-fixture`],
                })),
                formats: {
                  x: { formats: ["text", "image"], requiresReview: false, allowsRepeat: false },
                },
              };
            // Fixture only: deterministic stand-in for the Host text agent behind programs.suggest.
            if (params.action === "programs.suggest") {
              const base = structuredClone(input.config as SocialProgram);
              return {
                config: {
                  ...base,
                  name: base.name.length > 40 ? "Weekly product announcements" : base.name,
                  brief: {
                    ...base.brief,
                    topic: base.brief.topic || "Product announcement",
                    description: `${base.brief.description} (fixture suggestion: three short posts, one clear call to action)`,
                  },
                  schedule: {
                    ...base.schedule,
                    mode: "times",
                    times: ["09:00", "18:00"],
                    days: [1, 2, 3, 4, 5],
                  },
                  totalPosts: 7,
                },
                questions: ["Which launch date should the posts mention?"],
                requiresOwnerActivation: true,
              };
            }
            if (params.action === "programs.configure") {
              const existing = input.id ? programRecords.find((p) => p.id === input.id) : undefined;
              if (existing && Number(input.expectedRevision) !== existing.revision)
                throw new Error("Campaign was changed by another session.");
              const program = {
                ...(input.config as SocialProgram),
                id: existing?.id ?? "fixture-program",
                revision: (existing?.revision ?? 0) + 1,
                enabled: false,
                createdAt: 1,
                updatedAt: 1,
                executorId: "fixture",
                generationCount: 0,
                imageGenerationCount: 0,
                generationDay: "",
                dailyGenerationCount: 0,
                nextSequence: 0,
              };
              if (existing) programRecords.splice(programRecords.indexOf(existing), 1, program);
              else programRecords.push(program);
              return structuredClone(program);
            }
            if (params.action === "programs.status")
              return {
                program: structuredClone(programRecords.find((p) => p.id === input.id)),
                occurrences: structuredClone(
                  programPosts.filter(({ programId }) => programId === input.id),
                ),
              };
            // Fixture only: the Host's first post, before its text agent wrote anything.
            if (params.action === "programs.generate") {
              const program = programRecords.find((p) => p.id === input.id)!;
              const at = program.schedule.startsAt;
              const post: SocialOccurrence = {
                id: `${program.id}:0`,
                programId: program.id,
                programRevision: program.revision,
                sequence: 0,
                scheduledAt: at,
                originalAt: at,
                revision: 1,
                targets: program.accountIds.map((accountId) => ({
                  accountId,
                  platform: snapshot.accounts.find(({ id }) => id === accountId)!.platform,
                  status: "pending",
                  approvals: {},
                  generation: { attempts: 0, transitions: [] },
                })),
              };
              programPosts.splice(0, programPosts.length, post);
              return structuredClone({ program, occurrences: [post] });
            }
            if (params.action === "programs.pause")
              return structuredClone(programRecords.find((p) => p.id === input.id));
            if (repeatAccess && params.action === "programs.activate") {
              const program = programRecords.find((p) => p.id === input.id)!;
              program.enabled = true;
              return structuredClone(program);
            }
            if (
              params.action === "programs.edit" ||
              (repeatAccess && params.action === "programs.approve")
            ) {
              const post = programPosts.find(({ id }) => id === input.occurrenceId)!;
              if (input.expectedRevision !== post.revision)
                throw new Error("Content was changed by another session.");
              const target = post.targets.find(({ accountId }) => accountId === input.accountId)!;
              if (params.action === "programs.edit") {
                target.variant = input.variant as SocialOccurrence["targets"][number]["variant"];
                target.status = "review";
                post.revision += 1;
              } else target.status = "ready";
              return structuredClone({
                program: programRecords.find((p) => p.id === input.id),
                occurrences: [post],
              });
            }
            if (params.action === "programs.preview-schedule")
              return { dates: [Date.now() + 86400000] };
          }
          const shellRead = shellReads[params.action];
          const extraOnly = [
            "ai.report",
            "people.matchSuggestions",
            "people.get",
            "thread.read",
            "inbox.timeline",
            "inbox.replyOptions",
          ];
          const extraFixture =
            new URLSearchParams(location.search).has("extra-seeded") ||
            new URLSearchParams(location.search).has("extra-empty");
          if (shellRead && (!extraOnly.includes(params.action) || extraFixture))
            return shellRead(params.input ?? {});
          const shellWrite = shellWrites[params.action];
          if (shellWrite) return shellWrite(params.input ?? {});
          if (params.action === "programs.list") return structuredClone(programRecords);
          if (params.action === "ai.actions.undo") {
            const action = aiActions.find((item) => item.id === params.input?.actionId);
            if (!action || action.status !== "done")
              throw new Error("Fixture action not undoable.");
            action.status = "undone";
            return structuredClone(action);
          }
          if (params.action === "snapshot") return structuredClone(snapshot);
          if (params.action === "workspace.snapshot")
            return fixtureWorkspace((params.input as SocialWorkspaceQuery) ?? {});
          if (params.action === "thread.page" || params.action === "contacts.history") {
            const input = params.input ?? {};
            const row = structuredClone(
              (params.action === "thread.page" ? snapshot.threads : snapshot.contacts).find(
                (row) => row.id === input.id,
              )!,
            );
            const field = params.action === "thread.page" ? "events" : "history";
            const entries = (row as unknown as Record<string, unknown[]>)[field];
            const limit = Number(input.limit ?? 20);
            const offset =
              input.offset === undefined
                ? Math.max(0, entries.length - limit)
                : Number(input.offset);
            Object.assign(row, {
              [field]: entries.slice(offset, offset + limit),
              [`${field}Page`]: { offset, limit, total: entries.length },
              ...(field === "events" ? { eventsPreview: false } : {}),
            });
            return row;
          }
          if (params.action === "policy.get")
            return {
              effective: programFixture
                ? { agent: { provider: "codex", model: "fixture-model" } }
                : (snapshot.policies?.global ?? {}),
            };
          const input = params.input ?? {};
          if (params.action.startsWith("email.accounts.") && emailAccounts.length) {
            const account = emailAccounts[0];
            switch (params.action) {
              case "email.accounts.save":
                if (input.id !== account.id || "secret" in input)
                  throw new Error("Fixture expected an edit without a replacement credential.");
                account.name = String(input.name);
                return structuredClone(account);
              case "email.accounts.test":
                if (input.accountId !== account.id)
                  throw new Error("Fixture sender did not match.");
                if (++emailConnectionTests === 1)
                  throw new Error("Fixture server was unavailable.");
                return { ok: true };
              case "email.accounts.remove":
                if (input.accountId !== account.id)
                  throw new Error("Fixture sender did not match.");
                emailAccounts.splice(0, 1);
                return { removed: true };
            }
          }
          if (params.action === "campaigns.scheduleReviewed") {
            const campaign = snapshot.campaigns.find((item) => item.id === input.id);
            if (!campaign || input.expectedRevision !== campaign.revision)
              throw new Error("Fixture reviewed campaign revision changed.");
          }
          if (
            telegramChannelFixture &&
            ["campaigns.schedule", "campaigns.scheduleReviewed"].includes(params.action)
          ) {
            const campaign = snapshot.campaigns.find((c) => c.id === input.id);
            if (
              !campaign ||
              !snapshot.sendingEnabled ||
              snapshot.stopped ||
              !snapshot.approvedCampaignIds?.includes(campaign.id)
            )
              throw new Error("Exact current campaign approval is required before queueing");
            if (snapshot.jobs.some((job) => job.campaignId === campaign.id))
              return structuredClone(snapshot.jobs.filter((job) => job.campaignId === campaign.id));
            for (const variant of campaign.variants) {
              const account = snapshot.accounts.find((a) => a.id === variant.accountId)!;
              if (
                !account.connected ||
                account.accountType !== "channel" ||
                account.platformId !== "-1001234567890" ||
                account.telegramBotId !== "123456789"
              )
                throw new Error("Reviewed channel connection is required");
              const issue = contentSupport(account, { kind: "publish", payload: variant });
              if (issue) throw new Error(issue);
              snapshot.jobs.push({
                id: `fixture-channel-job-${snapshot.jobs.length}`,
                operationId: `fixture-channel-operation-${campaign.id}`,
                dedupeKey: `campaign:${campaign.id}:${campaign.revision}:${account.id}`,
                accountId: account.id,
                campaignId: campaign.id,
                projectIds: campaign.projectIds,
                provider: "owner",
                actorId: "owner",
                kind: "publish",
                payload: {
                  text: variant.text,
                  link: variant.link,
                  media: structuredClone(variant.media),
                },
                status: "queued",
                scheduledAt: variant.scheduledAt,
                createdAt: Date.now(),
                attempts: 0,
              });
            }
            return structuredClone(snapshot.jobs);
          }
          if (browserWrites) {
            if (params.action === "accounts.create") {
              const platform = input.platform as SocialSnapshot["accounts"][number]["platform"];
              const connection =
                input.connection as SocialSnapshot["accounts"][number]["connection"];
              const types =
                connection === "browser" ? SOCIAL_BROWSER_ACCOUNT_TYPES : SOCIAL_API_ACCOUNT_TYPES;
              if (!(types[platform] as readonly unknown[])?.includes(input.accountType))
                throw new Error("Fixture account type is unsupported.");
              const account: SocialSnapshot["accounts"][number] = {
                id: `fixture-account-${snapshot.accounts.length}`,
                platform,
                platformId: "",
                name: String(input.name),
                accountType: input.accountType as SocialSnapshot["accounts"][number]["accountType"],
                connection,
                scopes: [],
                connected: false,
                accessApproved: false,
                paused: false,
                executorId: "fixture",
                grants: Object.fromEntries(
                  (input.projectIds as string[]).map((id) => [id, ["read", "draft"]]),
                ),
                createdAt: Date.now(),
              };
              snapshot.accounts.push(account);
              snapshot.capabilities[account.id] = accountCapabilities(account);
              return structuredClone(account);
            }
            if (params.action === "drafts.update") {
              const draft = snapshot.drafts.find((item) => item.id === input.id)!;
              if (!draft) throw new Error("Fixture draft not found.");
              if (
                input.expectedDraft &&
                JSON.stringify(input.expectedDraft) !== JSON.stringify(draft)
              )
                throw new Error("Fixture draft changed.");
              const account = snapshot.accounts.find((item) => item.id === draft.accountId)!;
              const media = (input.media ?? draft.media ?? []) as SocialMedia[];
              const issue = contentSupport(account, {
                kind: draft.kind,
                payload: { text: String(input.text), media, recipientId: "123456789" },
              });
              if (issue) throw new Error(issue);
              draft.text = String(input.text);
              draft.factIds = input.factIds as string[];
              draft.media = structuredClone(media);
              delete draft.approvedAt;
              return structuredClone(draft);
            }
            if (params.action === "campaigns.create") {
              const previous = snapshot.campaigns.find((item) => item.id === input.id);
              if (previous && input.expectedRevision !== previous.revision)
                throw new Error("Fixture campaign changed.");
              const campaign: SocialSnapshot["campaigns"][number] = {
                id: previous?.id ?? `browser-campaign-${snapshot.campaigns.length}`,
                name: String(input.name),
                projectIds: input.projectIds as string[],
                variants: structuredClone(
                  input.variants as SocialSnapshot["campaigns"][number]["variants"],
                ),
                revision: (previous?.revision ?? 0) + 1,
                paused: false,
                createdAt: previous?.createdAt ?? Date.now(),
              };
              for (const variant of campaign.variants) {
                const account = snapshot.accounts.find((item) => item.id === variant.accountId)!;
                const issue =
                  account.platform === "reddit"
                    ? undefined
                    : contentSupport(account, { kind: "publish", payload: variant });
                if (issue) throw new Error(issue);
                if (
                  (account.connection === "browser" || variant.facebook?.target === "reel") &&
                  variant.media.some(
                    (media) =>
                      !media.uploadId || mediaUploads.get(media.uploadId)?.kind !== media.kind,
                  )
                )
                  throw new Error("Fixture media was not uploaded by owner.");
              }
              snapshot.campaigns = [
                ...snapshot.campaigns.filter((item) => item.id !== campaign.id),
                campaign,
              ];
              snapshot.approvedCampaignIds = snapshot.approvedCampaignIds!.filter(
                (id) => id !== campaign.id,
              );
              return structuredClone(campaign);
            }
            if (params.action === "campaigns.preview") {
              const campaign = snapshot.campaigns.find((item) => item.id === input.id)!;
              if (!campaign) throw new Error("Fixture campaign not found.");
              return {
                campaign: structuredClone(campaign),
                targets: campaign.variants.map((variant) => {
                  const account = snapshot.accounts.find((item) => item.id === variant.accountId)!;
                  return {
                    accountId: account.id,
                    platform: account.platform,
                    capability: accountCapabilities(account).find(
                      (item) => item.operation === "publish",
                    )!,
                    contentError: contentSupport(account, {
                      kind: "publish",
                      payload: variant,
                    }),
                    approved: snapshot.approvedCampaignIds!.includes(campaign.id),
                  };
                }),
              };
            }
            if (["campaigns.approve", "campaigns.approveReviewed"].includes(params.action)) {
              const campaign = snapshot.campaigns.find((item) => item.id === input.id)!;
              if (
                !campaign ||
                (params.action === "campaigns.approveReviewed" &&
                  input.expectedRevision !== campaign.revision)
              )
                throw new Error("Fixture reviewed campaign revision changed.");
              snapshot.approvedCampaignIds = [
                ...new Set([...snapshot.approvedCampaignIds!, campaign.id]),
              ];
              return structuredClone(campaign);
            }
          }
          if (workflowWrites) {
            if (params.action === "segments.create") {
              const segment = {
                id: `segment-${snapshot.segments.length}`,
                name: String(input.name),
                projectIds: input.projectIds as string[],
                tags: input.tags as string[],
              };
              snapshot.segments.push(segment);
              return structuredClone(segment);
            }
            if (params.action === "contacts.upsert") {
              // Fixture of the normal contact update: only the fields sent change; consent stays.
              const contact = snapshot.contacts.find(
                (item) =>
                  item.accountId === input.accountId && item.platformId === input.platformId,
              );
              if (!contact) throw new Error("Fixture contact not found.");
              if (input.tags) contact.tags = input.tags as string[];
              return structuredClone(contact);
            }
            if (params.action === "contacts.import") {
              const rows = input.contacts as Record<string, unknown>[];
              for (const [index, row] of rows.entries())
                snapshot.contacts.push({
                  id: `imported-${snapshot.contacts.length}-${index}`,
                  accountId: String(row.accountId),
                  platformId: String(row.platformId),
                  name: String(row.name),
                  source: "import",
                  tags: (row.tags as string[] | undefined) ?? [],
                  language: row.language as string | undefined,
                  projectIds: row.projectIds as string[],
                  replyEligible: false,
                  commentEligible: false,
                  optedOut: false,
                  history: [],
                });
              return structuredClone(snapshot.contacts.slice(-rows.length));
            }
            if (params.action === "automations.create") {
              const rule = {
                ...(structuredClone(input) as unknown as SocialSnapshot["rules"][number]),
                id: `rule-${snapshot.rules.length + 1}`,
                enabled: false,
              };
              snapshot.rules.push(rule);
              return structuredClone(rule);
            }
            if (params.action === "automations.pause") {
              const rule = snapshot.rules.find((item) => item.id === input.id)!;
              rule.enabled = false;
              rule.pausedReason = "Paused by user/session.";
              return structuredClone(rule);
            }
            if (params.action === "profiles.save") {
              const profile = {
                projectId: String(input.projectId),
                productName: String(input.productName),
                brandVoice: String(input.brandVoice),
                facts: (input.facts as SocialSnapshot["profiles"][number]["facts"]).map(
                  (fact, index) => ({
                    ...fact,
                    id: fact.id || `saved-fact-${index}`,
                    verifiedAt: Date.now(),
                  }),
                ),
              };
              snapshot.profiles = [
                ...snapshot.profiles.filter((item) => item.projectId !== profile.projectId),
                profile,
              ];
              return structuredClone(profile);
            }
            if (["replies.draft", "messages.draft", "comments.draft"].includes(params.action)) {
              const thread = snapshot.threads.find((item) => item.id === input.threadId);
              const contact = snapshot.contacts.find(
                (item) => item.id === (thread?.contactId ?? input.contactId),
              );
              if (!contact || contact.optedOut) throw new Error("Fixture contact is not eligible.");
              const draft = {
                id: `new-draft-${snapshot.drafts.length}`,
                accountId: contact.accountId,
                projectId: String(thread?.projectId ?? input.projectId),
                contactId: contact.id,
                kind:
                  params.action === "replies.draft"
                    ? ("reply" as const)
                    : params.action === "messages.draft"
                      ? ("message" as const)
                      : ("comment" as const),
                text: String(input.text),
                factIds: [],
                threadId: thread?.id,
                createdAt: Date.now(),
              };
              snapshot.drafts.push(draft);
              return structuredClone(draft);
            }
            if (params.action === "publishing-plans.create") {
              const plan: NonNullable<SocialSnapshot["publishingPlans"]>[number] = {
                id: "plan",
                name: String(input.name),
                accountId: String(input.accountId),
                projectId: String(input.projectId),
                campaigns: (input.campaignIds as string[]).map((id) => ({
                  campaignId: id,
                  revision: snapshot.campaigns.find((item) => item.id === id)!.revision,
                })),
                schedule: input.schedule as NonNullable<
                  SocialSnapshot["publishingPlans"]
                >[number]["schedule"],
                enabled: false,
                revision: 1,
                nextIndex: 0,
                createdAt: Date.now(),
              };
              snapshot.publishingPlans!.push(plan);
              return structuredClone(plan);
            }
            if (params.action === "publishing-plans.activate") {
              const plan = snapshot.publishingPlans!.find((item) => item.id === input.id)!;
              if (input.revision !== plan.revision) throw new Error("Fixture revision changed.");
              plan.enabled = true;
              plan.nextRunAt = Date.now() + 7200000;
              return structuredClone(plan);
            }
            if (params.action === "publishing-plans.pause") {
              const plan = snapshot.publishingPlans!.find((item) => item.id === input.id)!;
              plan.enabled = false;
              plan.pausedReason = "Paused by owner.";
              return structuredClone(plan);
            }
            if (params.action === "jobs.cancel") {
              snapshot.jobs.find((item) => item.id === input.id)!.status = "cancelled";
              return { cancelled: true };
            }
          }
          throw new Error(`Unexpected social mutation: ${params.action}`);
        }
      }
      return null;
    },
  },
});
document.body.style.cssText =
  "height:100vh;margin:0;background:var(--color-background-base);color:var(--color-content)";
if (new URLSearchParams(location.search).has("instagram-surface")) {
  document.documentElement.style.overflowY = "auto";
  document.body.style.height = "auto";
  document.body.style.overflow = "visible";
}
// `?lang=en` shows another interface language; without it the browser's own language is used.
const fixtureLanguage = new URLSearchParams(location.search).get("lang");
if (fixtureLanguage)
  void setLanguagePreference(fixtureLanguage as "en").catch((error: unknown) =>
    console.warn("Fixture language", error),
  );
// `?theme=light` shows the light theme, for captures.
document.documentElement.classList.toggle(
  "theme-light",
  new URLSearchParams(location.search).get("theme") === "light",
);
// `?signed-out`: the only account was connected before and needs a new sign-in.
if (new URLSearchParams(location.search).has("signed-out")) snapshot.accounts[0].platformId = "x-1";
// `?no-accounts` is the first start: nothing is connected, written, received or asked for.
if (new URLSearchParams(location.search).has("no-accounts")) {
  snapshot.accounts = [];
  snapshot.capabilities = {};
  snapshot.campaigns = [];
  snapshot.contacts = [];
  snapshot.threads = [];
  snapshot.rules = [];
  snapshot.jobs = [];
  snapshot.drafts = [];
  snapshot.publishingPlans = [];
  aiActions.length = 0;
}
/** Stands in for the app's conversation: one message field that keeps its draft like the real one. */
function FixtureChat({ sessionId }: { sessionId: string }) {
  const [text, setText] = useState(() => getComposerDraft(sessionId) ?? "");
  const change = (next: string) => {
    setText(next);
    setComposerDraft(sessionId, next);
  };
  useEffect(() =>
    offerComposerIntake(sessionId, (offered) => {
      if (text) return false;
      change(offered);
      return true;
    }),
  );
  return (
    <textarea
      aria-label="Fixture message"
      className="m-3 min-h-24 rounded border border-content/20 bg-transparent p-2"
      value={text}
      onChange={(event) => change(event.target.value)}
    />
  );
}
/** The app always shows Social with a tool selected, so the app's tool tabs own the header row. */
const fixtureNavigation = {
  active: "social" as const,
  cwd: "/demo",
  notesEnabled: true,
  onSelect: () => {},
};
function SocialFixture() {
  const [shown, setShown] = useState(true);
  const [chat, setChat] = useState<PanelSessionPortal | null>(null);
  Object.assign(window, { socialFixtureShow: setShown });
  if (new URLSearchParams(location.search).has("x-media")) return <XMediaFixture />;
  const instagramSurface = new URLSearchParams(location.search).get("instagram-surface");
  if (instagramSurface) return <InstagramSurface surface={instagramSurface} />;
  return (
    <ToolNavigationContext.Provider value={fixtureNavigation}>
      <div className="flex h-full min-w-0 flex-col">
        <ToolPanel active={shown}>
          <SocialView
            cwd="/demo"
            besideRail
            onClose={() => setShown(false)}
            onOpenSession={async (scope) => `fixture-chat:${scope.key}`}
            onSessionMount={setChat}
          />
        </ToolPanel>
        {chat ? createPortal(<FixtureChat sessionId={chat.sessionId} />, chat.host) : null}
        {shown ? null : <div data-other-tool>Diğer araç</div>}
      </div>
    </ToolNavigationContext.Provider>
  );
}
function XMediaFixture() {
  // Re-render once the Turkish catalog finishes loading; the field reads t() at render.
  useLocale();
  const [draft, setDraft] = useState(emptyDraft);
  const add = useRef<HTMLButtonElement>(null);
  const ai = useRef<HTMLButtonElement>(null);
  const [client] = useState(
    () =>
      ({
        upload: async () => ({ uploadId: `synthetic-image-${crypto.randomUUID()}` }),
        uploadVideo: async (_file: File, progress?: (percent: number) => void) => {
          progress?.(100);
          return { uploadId: `synthetic-video-${crypto.randomUUID()}` };
        },
      }) as unknown as SocialClient,
  );
  const editor = useSocialMediaEditor(client);
  // An upload-capable account that publishes image descriptions.
  const account: SocialSnapshot["accounts"][number] = {
    ...snapshot.accounts[0],
    id: "bluesky",
    platform: "bluesky",
    connected: true,
    accessApproved: true,
  };
  const media = useComposerMedia({
    client,
    editor,
    accounts: [account],
    snapshot: {
      ...snapshot,
      accounts: [account],
      capabilities: { [account.id]: [{ operation: "media", status: "available", reasonCode: "" }] },
    },
    draft,
    onDraft: setDraft,
    anchor: add,
  });
  return (
    <main className="bycoda-arc">
      <EditorComposer
        text={draft.text}
        onText={(text) => setDraft((current) => ({ ...current, text }))}
        readOnly={false}
        media={media}
        extras={[]}
        onExtra={() => {}}
        signatures={[]}
        onSignature={() => {}}
        ai={[]}
        onAi={() => {}}
        addRef={add}
        aiRef={ai}
      />
      {media.layer}
      <output aria-label="Eklerin türleri">
        {draft.media.map((item) => item.media.kind).join(",")}
      </output>
    </main>
  );
}
// Fixture only: every provider counts as installed so the shared model picker can be exercised.
const fixtureModelSource: ModelSource = {
  ...LOCAL_MODEL_SOURCE,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};
if (new URLSearchParams(location.search).has("extra-seeded")) {
  (window as unknown as { socialFixtureSeed: () => void }).socialFixtureSeed();
}
if (publishingFixture) seedPublishing(snapshot);
if (snapchatUiFixture) {
  snapshot.accounts = snapchatFixtureAccounts;
  snapshot.capabilities = Object.fromEntries(
    snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
  );
}
if (new URLSearchParams(location.search).has("inbox-surfaces")) {
  snapshot.threads[0].events.push({
    id: "surface-reply",
    platformId: "surface-reply",
    text: "Demo yanıt gönderildi",
    at: 2,
    direction: "outbound",
  });
}
if (new URLSearchParams(location.search).has("audience-surfaces")) {
  aiActions.push({ ...aiActions[0], id: "surface-action", summary: "İkinci demo etkinliği" });
}
if (new URLSearchParams(location.search).has("calendar-seeded")) {
  snapshot.jobs = [
    {
      id: "calendar-job",
      operationId: "calendar-operation",
      dedupeKey: "campaign:campaign:1:x",
      accountId: "x",
      projectIds: ["demo"],
      provider: "x",
      campaignId: "campaign",
      kind: "publish",
      payload: { text: "Demo takvim gönderisi", media: [] },
      status: "queued",
      scheduledAt: Date.now(),
      attempts: 0,
      createdAt: Date.now(),
      actorId: "fixture",
    },
  ];
}
if (new URLSearchParams(location.search).has("composer-multi")) {
  // Visual evidence: X, Instagram, YouTube, Facebook and TikTok selected together.
  const base = snapshot.accounts[0]!;
  Object.assign(base, {
    xApiProduct: "enterprise",
    connection: "oauth",
    connected: true,
    accessApproved: true,
    platformId: "12345",
    scopes: ["tweet.read", "tweet.write", "users.read", "media.write"],
    grants: { demo: ["read", "draft", "publish"] },
  });
  const youtubeScopes = [
    ...new Set(
      Object.values(platformRequirements("youtube", "channel")).flatMap(
        (item) => item?.scopes ?? [],
      ),
    ),
  ];
  const others = [
    [
      "instagram",
      "Studio Instagram",
      "member",
      ["instagram_business_basic", "instagram_business_content_publish"],
    ],
    ["youtube", "Studio YouTube", "channel", youtubeScopes],
    [
      "facebook",
      "Studio Facebook Page",
      "page",
      ["pages_manage_posts", "pages_read_engagement", "pages_show_list"],
    ],
    ["tiktok", "Studio TikTok", "member", ["user.info.basic", "video.publish"]],
  ] as const;
  for (const [platform, name, accountType, scopes] of others)
    snapshot.accounts.push({
      ...base,
      id: `multi-${platform}`,
      platform,
      platformId: `${platform}-1`,
      name,
      accountType,
      xApiProduct: undefined,
      connection: "oauth",
      scopes: [...scopes],
    } as SocialSnapshot["accounts"][number]);
  snapshot.capabilities = Object.fromEntries(
    snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
  );
  if (repeatAccess)
    snapshot.accounts.find((account) => account.id === "multi-facebook")!.grants = {
      demo: ["read"],
    };
  // Fixture only: every selected platform can publish, so the composer shows all five at once.
  for (const account of snapshot.accounts)
    snapshot.capabilities[account.id] = [
      ...snapshot.capabilities[account.id].filter((item) => item.operation !== "publish"),
      {
        operation: "publish",
        status: "available",
        reason: "Fixture publishing.",
        reasonCode: "api.ready",
        scopes: [],
        source: "fixture",
      },
    ];
  snapshot.sendingEnabled = true;
}
// ?account-states: one account in each state the Accounts screen tells apart; opt-in only.
if (new URLSearchParams(location.search).has("account-states")) {
  const base = snapshot.accounts[0]!;
  const states = [
    ["state-paused", "linkedin", "Bycoda Sayfası", { accountType: "organization", paused: true }],
    ["state-healthy", "x", "@bycoda", { xApiProduct: "pay-per-use" }],
    ["state-expired", "facebook", "Bycoda Facebook", { accountType: "page", expiresAt: 1 }],
    ["state-waiting", "instagram", "bycoda.studio", { connection: "browser" }],
  ] as const;
  // `&bundled-permission`: the Page lacks one permission its Insights only come together with.
  const bundled = new URLSearchParams(location.search).has("bundled-permission")
    ? { scopes: ["pages_manage_posts", "publish_video", "read_insights"] }
    : {};
  for (const [id, platform, name, patch] of states)
    snapshot.accounts.push({
      ...base,
      id,
      platform,
      platformId: `${id}-1`,
      name,
      connection: "oauth",
      connected: true,
      accessApproved: true,
      xApiProduct: undefined,
      scopes: [
        ...new Set(
          Object.values(
            platformRequirements(platform, "accountType" in patch ? patch.accountType : "member"),
          ).flatMap((item) => item?.scopes ?? []),
        ),
      ],
      ...patch,
      ...(id === "state-expired" ? bundled : {}),
    } as SocialSnapshot["accounts"][number]);
  snapshot.capabilities = Object.fromEntries(
    snapshot.accounts.map((account) => [account.id, accountCapabilities(account)]),
  );
}
// ?activity-rich: a filled ActivityHistory (jobs in every state plus AI actions); opt-in only.
if (new URLSearchParams(location.search).has("activity-rich")) {
  const hour = 3_600_000;
  const base = {
    operationId: "activity-operation",
    dedupeKey: "campaign:campaign:1:x",
    accountId: "x",
    projectIds: ["demo"],
    provider: "x",
    attempts: 1,
    actorId: "fixture",
  };
  const now = Date.now();
  snapshot.jobs = [
    {
      ...base,
      id: "activity-ok",
      kind: "publish",
      payload: { text: "Launch day: the new pricing page is live. Read the changelog.", media: [] },
      status: "succeeded",
      scheduledAt: now - hour,
      createdAt: now - hour,
      url: "https://example.test/status/1",
    },
    {
      ...base,
      id: "activity-review",
      kind: "reply",
      payload: { text: "Thanks for the question, here is how annual billing works.", media: [] },
      status: "review",
      reviewReason: "awaiting_approval",
      scheduledAt: now - 2 * hour,
      createdAt: now - 2 * hour,
    },
    {
      ...base,
      id: "activity-failed",
      kind: "message",
      payload: { text: "Hi Sam, a quick follow-up on your demo request.", media: [] },
      status: "failed",
      error: "The platform rejected the message.",
      scheduledAt: now - 5 * hour,
      createdAt: now - 5 * hour,
    },
    {
      ...base,
      id: "activity-queued",
      kind: "comment",
      payload: { text: "Great write-up, sharing it with the team.", media: [] },
      status: "queued",
      scheduledAt: now + hour,
      createdAt: now - 6 * hour,
    },
    {
      ...base,
      id: "activity-cancelled",
      kind: "publish",
      payload: { text: "Draft thread about onboarding tips.", media: [] },
      status: "cancelled",
      scheduledAt: now - 26 * hour,
      createdAt: now - 26 * hour,
    },
  ];
  aiActions.push(
    {
      id: "activity-ai-1",
      at: now - 3 * hour,
      actor: "ai",
      accountId: "x",
      action: "replies.draft",
      summary: "Drafted a reply to a pricing question",
      status: "done",
      undo: { action: "drafts.delete", input: { id: "fixture-draft-2" } },
    },
    {
      id: "activity-ai-2",
      at: now - 8 * hour,
      actor: "ai",
      accountId: "x",
      action: "people.tag",
      summary: "Tagged 4 people as prospects",
      status: "blocked",
      reason: "Needs your approval",
    },
    {
      id: "activity-ai-3",
      at: now - 30 * hour,
      actor: "ai",
      accountId: "x",
      action: "replies.send",
      summary: "Sent a reply to a support thread",
      status: "undone",
    },
  );
}
const fixtureQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={fixtureQueryClient}>
    <ModelSourceContext.Provider value={fixtureModelSource}>
      <SocialFixture />
    </ModelSourceContext.Provider>
  </QueryClientProvider>,
);
