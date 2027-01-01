import { randomUUID } from "node:crypto";
import { assistantCriticalApprovalRequired } from "../assistant/management/assistant-permissions";
import { join } from "node:path";
import type { SocialAccount } from "../../src/features/social/model/social";
import { sessionWorkCwd } from "../../src/features/sessions/model/session";
import { findFfmpegOnPath } from "../browser/browser-recording-encode";
import { SocialPlatformError } from "../../src/integrations/social/adapter";
import { createSocialAdapters } from "../../src/integrations/social/platformAdapters";
import {
  ConversationDesktopControlTools,
  isGlobalDesktopSubject,
} from "../conversation/conversation-desktop-control-tools";
import { ConversationDesktopRelay } from "../conversation/conversation-tools";
import { readDesktopPresenceWithVoice } from "../desktop/desktop-voice-activity";
import { desktopReviewSecret } from "../desktop/reviewed-desktop-scope";
import { RuntimeLogAccess } from "../execution/runtime-log-tools";
import { resolveHostWorktreeAsync } from "../git/git-worktrees";
import { createSessionAuthorityResolver } from "../sessions/session-authority";
import { SocialService } from "../social/social";
import { socialAgentGenerator } from "../social/social-agent";
import { BrowserSendLimiter, type BrowserLimiterStore } from "../social/browser/limiter";
import { attachClips } from "../social/clips/clip-runtime";
import { clipSpeechEngines } from "../social/clips/clip-speech";
import { readBrowserSettings } from "../social/browser-layers/browser-settings";
import { BrowserLayerDriver } from "../social/browser-layers/driver";
import { RecipeHealing } from "../social/browser-layers/healing";
import { NeedsHumanQueue } from "../social/browser-layers/needs-human";
import {
  configureNeedsHumanScreenshots,
  sweepConfiguredNeedsHumanScreenshots,
} from "../social/browser-layers/needs-human-screenshots";
import { onNeedsHumanResolved } from "../social/execution/social-human-review";
import { BrowserTracker, type BrowserWiring } from "../social/browser-layers/wiring";
import { XBrowserSessions } from "../social/social-browser-x";
import { OsSocialCredentials } from "../social/social-credentials";
import { SocialPeers } from "../social/social-peers";
import { SocialTransport } from "../social/social-transport";
import { hostSocialHttp } from "../social/token-connections/bluesky";
import { findFfprobeOnPath } from "../studio/compose/ffmpeg-compose";
import { askOwner, type ApprovalSource } from "./assistant-approval";
import type { ServerBindings } from "./bindings";
/** Leaves time inside the 245 s tool deadline to run the approved operations. */
const OWNER_CHAT_APPROVAL_MS = 210_000;
/** A running app finds its restarted Host within this time. */
const DESKTOP_RECONNECT_MS = 10_000;
export async function createSocialRuntime(
  dependencies: Pick<
    ServerBindings,
    | "featureDirectory"
    | "socialOverride"
    | "engine"
    | "featureSession"
    | "desktop"
    | "assistant"
    | "desktopControl"
    | "featureMeta"
    | "decisionModels"
    | "localVoice"
    | "voiceSetup"
    | "voiceCloud"
  > &
    Partial<Pick<ServerBindings, "studio">>,
  publish: (runtime: Awaited<ReturnType<typeof createSocialRuntime>>) => void,
) {
  publish({
    get xBrowser() {
      return xBrowser;
    },
    get social() {
      return social;
    },
    get runtimeLogAccess() {
      return runtimeLogAccess;
    },
    get conversationAccess() {
      return conversationAccess;
    },
    get conversationDesktop() {
      return conversationDesktop;
    },
    get conversationDesktopControl() {
      return conversationDesktopControl;
    },
    get desktopSigningKey() {
      return desktopSigningKey;
    },
    set desktopSigningKey(value: typeof desktopSigningKey) {
      desktopSigningKey = value;
    },
    get desktopSigningSecret() {
      return desktopSigningSecret;
    },
    get scopedDesktopCall() {
      return scopedDesktopCall;
    },
    get socialTransport() {
      return socialTransport;
    },
    get socialPeers() {
      return socialPeers;
    },
  });

  // Send pacing persists in the audience store; Social is built below, so read it lazily.
  const pacingStore: BrowserLimiterStore = {
    getCounter: (...args) => social.audience.getCounter(...args),
    incrementCounter: (...args) => social.audience.incrementCounter(...args),
    getSetting: (...args) => social.audience.getSetting(...args),
    putSetting: (...args) => social.audience.putSetting(...args),
  };
  // Layers are attached after Social exists; the wiring object is shared by reference until then.
  const browserTracker = new BrowserTracker();
  const browserWiring: BrowserWiring = {
    tracker: browserTracker,
    visibility: async (accountId) =>
      (await readBrowserSettings(social.audience, accountId)).visibility,
  };
  // Undefined arguments keep the XBrowserSessions defaults; the limiter and wiring are the last two.
  const xBrowser = new XBrowserSessions(
    join(dependencies.featureDirectory, "social"),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    new BrowserSendLimiter({ store: pacingStore }),
    browserWiring,
  );
  const social =
    dependencies.socialOverride ??
    new SocialService(
      dependencies.engine.store,
      new OsSocialCredentials(
        join(dependencies.featureDirectory, "social", "credentials"),
        dependencies.engine.store.environmentId,
      ),
      createSocialAdapters(
        hostSocialHttp(),
        process.env.BYCODA_SOCIAL_GRAPH_VERSION,
        process.env.BYCODA_SOCIAL_LINKEDIN_VERSION,
      ),
      join(dependencies.featureDirectory, "social"),
      dependencies.featureSession,
      Date.now,
      socialAgentGenerator(
        join(dependencies.featureDirectory, "social"),
        dependencies.engine.store,
      ),
      xBrowser.adapter(),
      undefined,
      dependencies.decisionModels,
    );
  await social.ready;
  social.youtubeBrowser = xBrowser.youtubeOperation.bind(xBrowser);
  // TikTok account operations.
  social.tiktokBrowser ??= xBrowser.runTikTok;
  // Read-only: the action checks the caller's access first; the recipe only reads the dashboard.
  social.instagramEarnings ??= (accountId) =>
    xBrowser.instagramAction(
      social,
      { kind: "owner", actorId: "instagram-earnings-read", provider: "owner" },
      accountId,
      "earnings",
      {},
    );
  social.setSessionAuthorityResolver(createSessionAuthorityResolver(dependencies.engine.store));
  social.setAssistantThreadResolver((id) => dependencies.assistant.threadBinding(id));
  const socialDirectory = join(dependencies.featureDirectory, "social");
  const { studio } = dependencies;
  attachClips(social, {
    store: dependencies.engine.store,
    directory: socialDirectory,
    // Not Studio's lookup: the browser runtime's small ffmpeg has no H.264, AAC or captions.
    findFfmpeg: () => findFfmpegOnPath(),
    findFfprobe: (ffmpeg) => findFfprobeOnPath(ffmpeg),
    openSpeech: clipSpeechEngines(() => dependencies),
    ...(studio && {
      studio: {
        job: (id) => studio.getJob(id),
        // Studio tools write into the folder of the conversation that called them.
        root: async (job) => {
          if (!job.projectId) throw new Error("This Studio job belongs to no project.");
          const project = await dependencies.engine.store.project(job.projectId);
          const own = job.sessionId
            ? await dependencies.featureMeta(job.sessionId).catch(() => undefined)
            : undefined;
          return own
            ? await resolveHostWorktreeAsync(project.cwd, sessionWorkCwd(own.session))
            : project.cwd;
        },
      },
    }),
  });
  const needsHuman = new NeedsHumanQueue(social.audience, Date.now, randomUUID, {
    onResolved: onNeedsHumanResolved(social),
  });
  // Screenshots of waiting pages are deleted with their item; orphans from earlier runs go now.
  configureNeedsHumanScreenshots(
    socialDirectory,
    async () => new Set((await needsHuman.list()).flatMap((item) => item.screenshotId ?? [])),
  );
  sweepConfiguredNeedsHumanScreenshots().catch(() => undefined);
  browserWiring.layers = new BrowserLayerDriver({
    platformOf: async (accountId) => {
      const account = (await social.list<SocialAccount>("account")).find(
        (item) => item.id === accountId,
      );
      if (!account) throw new Error("Social account is unknown.");
      return account.platform;
    },
    page: async (accountId) => browserTracker.page(accountId),
    settings: (accountId) => readBrowserSettings(social.audience, accountId),
    presence: async (computerId) =>
      computerId === dependencies.engine.store.environmentId
        ? await readDesktopPresenceWithVoice()
        : undefined,
    // shortcut: no owner-active computer signal is wired yet; the desktop layer has no adapter, so it cannot run.
    ownerActiveComputerId: async () => undefined,
    // Layers run inside an operation the owner or an approved job already started; the stops still apply.
    allowLayer: async () => {
      if (
        (await social.audience.getSetting("ai.stopped")) === "true" ||
        (await social.audience.getSetting("stopped")) === "true"
      )
        throw new SocialPlatformError("denied");
    },
    decisions: dependencies.decisionModels,
    healing: new RecipeHealing(social.audience, Date.now, randomUUID),
    needsHuman,
    directory: socialDirectory,
    // shortcut: layer audit rows have no Social reader yet; the driver keeps fixed reason codes only.
    audit: () => undefined,
  });
  social.forgetBrowserSession ??= async (accountId) => {
    await xBrowser.workflows.cancelAccount(social, accountId);
    await xBrowser.forget(accountId);
  };
  social.cancelBrowserWorkflow ??= async (accountId) =>
    await xBrowser.workflows.cancelAccount(social, accountId);
  const runtimeLogAccess = new RuntimeLogAccess(social, Date.now, (id) =>
    dependencies.assistant.threadBinding(id),
  );
  const conversationAccess = new RuntimeLogAccess(social, Date.now, (id) =>
    dependencies.assistant.threadBinding(id),
  );
  const conversationDesktop = new ConversationDesktopRelay(
    dependencies.engine.store.environmentId,
    async (operation) =>
      assistantCriticalApprovalRequired(await dependencies.assistant.profile(), operation),
    DESKTOP_RECONNECT_MS,
  );
  // One answer covers one reviewed list of owner operations; standing consent never answers it.
  social.ownerChatApproval = async (source, { requestId, fields }, authorized) => {
    const limit = AbortSignal.timeout(OWNER_CHAT_APPROVAL_MS);
    const { store } = dependencies.engine;
    let from: ApprovalSource;
    if ("principal" in source) {
      const { kind, projectId, sessionId, threadId, provider } = source.principal;
      if (!projectId) throw new Error("Owner operations need a project conversation.");
      const { cwd } = await store.project(projectId);
      if (kind === "session" && sessionId)
        from = { principal: { kind, projectId, sessionId, provider }, cwd };
      else if (kind === "assistant-thread" && threadId)
        from = { principal: { kind, projectId, threadId, provider: "assistant" }, cwd };
      else throw new Error("Owner operations need a project conversation.");
    } else from = { threadId: source.roomThreadId, environmentId: store.environmentId };
    return await askOwner(
      conversationDesktop,
      from,
      { action: "social.manage", requestId, fields, reviewed: fields },
      {
        authorized,
        signal: AbortSignal.any([limit, social.shutdown.signal]),
        timeoutMs: OWNER_CHAT_APPROVAL_MS,
        expired: () => limit.aborted,
      },
    );
  };
  const conversationDesktopControl = new ConversationDesktopControlTools({
    store: dependencies.engine.store,
    environmentId: dependencies.engine.store.environmentId,
    desktop: dependencies.desktopControl,
    presence: async () => {
      const native = await readDesktopPresenceWithVoice();
      const manual = await dependencies.assistant.ownerPresence();
      if (manual.state === "dnd")
        throw new Error("Desktop input is deferred while Do not disturb is active.");
      return {
        supported: native.supported,
        locked: native.locked,
        ownerPresent:
          native.idleMs === undefined
            ? undefined
            : manual.state === "away" || native.locked || native.idleMs >= 10 * 60000
              ? false
              : true,
      };
    },
    approveOperation: async ({ operation, operationHash, cwd, principal }, authorized) => {
      // A Global assistant thread has no project folder; its approval names the thread only.
      if (isGlobalDesktopSubject(principal))
        return await conversationDesktop.callAssistantThread(
          "desktop.act.authorize",
          { operation, operationHash },
          { threadId: principal.threadId, environmentId: principal.environmentId },
          authorized,
        );
      if (!cwd) throw new Error("Desktop approval requires the original project folder.");
      return await conversationDesktop.call(
        "desktop.act.authorize",
        { operation, operationHash },
        cwd,
        principal,
        authorized,
      );
    },
  });
  let desktopSigningKey: string | undefined;
  const desktopSigningSecret = async () =>
    (desktopSigningKey ??= await desktopReviewSecret(dependencies.engine.store));
  const scopedDesktopCall = async (
    token: string,
    action: string,
    params: Record<string, unknown>,
    fields: readonly string[],
    trusted: Readonly<Record<string, unknown>> = {},
  ) => {
    const allowed = ["projectId", "sessionId", ...fields];
    if (
      Object.keys(params).some((key) => !allowed.includes(key)) ||
      typeof params.sessionId !== "string" ||
      typeof params.projectId !== "string"
    )
      throw new Error("Invalid desktop feature identity");
    // Identity and folder only: a metadata read, not the transcript (twice per call).
    const target = await dependencies.featureMeta(params.sessionId);
    const project = await dependencies.engine.store.project(params.projectId);
    if (target.projectId !== project.id)
      throw new Error("Desktop feature belongs to another project");
    const sourceCwd = sessionWorkCwd(target.session);
    const cwd = await resolveHostWorktreeAsync(project.cwd, sourceCwd);
    const { projectId: _projectId, ...request } = params;
    return await conversationDesktop.call(
      action,
      { ...request, ...trusted },
      cwd,
      {
        kind: "session",
        sessionId: target.session.id,
        projectId: project.id,
        provider: target.session.harness,
      },
      async () => {
        try {
          // A fresh read of exactly the fields compared below.
          const current = await dependencies.featureMeta(target.session.id);
          return (
            (await dependencies.engine.store.authenticated(token)) &&
            current.projectId === project.id &&
            dependencies.desktop.samePath(sessionWorkCwd(current.session), sourceCwd)
          );
        } catch {
          return false;
        }
      },
    );
  };
  const socialTransport = new SocialTransport(social, xBrowser);
  const socialPeers = new SocialPeers(
    social,
    new OsSocialCredentials(
      join(dependencies.featureDirectory, "social", "peer-credentials"),
      dependencies.engine.store.environmentId,
    ),
  );
  return {
    xBrowser,
    social,
    runtimeLogAccess,
    conversationAccess,
    conversationDesktop,
    conversationDesktopControl,
    get desktopSigningKey() {
      return desktopSigningKey;
    },
    set desktopSigningKey(value: typeof desktopSigningKey) {
      desktopSigningKey = value;
    },
    desktopSigningSecret,
    scopedDesktopCall,
    socialTransport,
    socialPeers,
  };
}
