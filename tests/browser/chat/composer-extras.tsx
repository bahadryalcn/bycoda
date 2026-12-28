import type { ChatProjectGroup } from "../../../src/features/search/model/chatSearch";
import { SkillPicker } from "../../../src/features/skills/ui/SkillPicker";
import { PLAN_COMMAND } from "../../../src/features/sessions/model/plan";
import { COMPACT_COMMAND } from "../../../src/features/sessions/model/compact";
import { ChatSearchResults } from "../../../src/features/search/ui/ChatSearchResults";
import { SearchView } from "../../../src/features/search/ui/SearchView";
import { surfaceAttributes } from "../../../src/shared/ui/Surface";
import { Button } from "../../../src/shared/ui/Button";
import { BtwSheet, useBtwConversation } from "../../../src/features/sessions/ui/BtwSheet";
import { ModelExtras, ModelExtrasPanel } from "../../../src/features/sessions/ui/ModelExtras";
import { ModelSettingHelp } from "../../../src/features/sessions/ui/ModelSettingsColumn";
import { DelegationOptionIcon } from "../../../src/features/sessions/ui/DelegationSettings";
import {
  CROSS_ADVISOR_KEY,
  encodeAdvisor,
  encodeSubagents,
} from "../../../src/shared/model/host-contracts/delegation";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, useRef, useEffect } from "react";
import { ModelControlPills, ModelPicker } from "../../../src/features/sessions/ui/ModelPicker";
import { createRoot } from "react-dom/client";
import { saveExperimentalFeature } from "../../../src/features/settings/public/experimentalFeatures";
import { Composer } from "../../../src/features/sessions/ui/Composer";
import {
  HOST_OPERATOR_CAPABILITY,
  HOST_ORCHESTRATE_CAPABILITY,
  hostWorkModeReasons,
} from "../../../src/features/sessions/model/hostWorkModes";
import { SessionAgentIdentity } from "../../../src/features/sessions/ui/SessionAgentIdentity";
import { ActivityDock } from "../../../src/features/sessions/ui/ActivityDock";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import { applyHarnessEvent } from "../../../src/integrations/harness/core/apply";
import { EmptySession } from "../../../src/features/sessions/ui/EmptySession";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { saveCrewSceneEnabled } from "../../../src/features/settings/model/settings";
import { WorkingIndicator } from "../../../src/shared/ui/WorkingIndicator";
import { WorkspaceFooter } from "../../../src/app/workspace/layout/WorkspaceFooter";
import { UsageFooter } from "../../../src/app/shell/UsageFooter";
import { UsageProviderChip } from "../../../src/app/shell/UsageProviderChip";
import { AdvisorRow } from "../../../src/features/sessions/ui/AdvisorRow";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import { buildRemoteModelSource } from "../../../src/features/connections/model/remoteModelSource";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
  defaultModelSettings,
} from "../../../src/features/sessions/model/models";
import {
  setHarnessAttachmentsSupported,
  newSession,
  type Block,
  type HarnessId,
  type RuntimeMode,
  type UsageLimit,
} from "../../../src/features/sessions/model/session";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { usageLimitAfterTargetChange } from "../../../src/features/sessions/model/usageLimit";
import { modelsForClaudeVersion } from "../../../src/integrations/harness/providers/claude/claudeCatalog";
import { parseCodexModelList } from "../../../src/integrations/harness/providers/codex/codexCatalog";
import { languageReady } from "../../../src/shared/i18n";
import {
  renameProviderAccount,
  saveProviderAccount,
} from "../../../src/features/providers/model/providerAccounts";
import { idleRateLimits } from "../../../src/features/providers/model/rateLimits";
import { setCachedRateLimits } from "../../../src/features/providers/model/rateLimitsCache";
import "../../../src/styles/index.css";

const WORK_MODE_CAPABILITIES = [HOST_OPERATOR_CAPABILITY, HOST_ORCHESTRATE_CAPABILITY];

// Real composer and catalogs, without a native host or provider invocation.
setHarnessModels("claude", modelsForClaudeVersion("2.1.295"));
setHarnessModels(
  "codex",
  parseCodexModelList([
    {
      id: "gpt-5.4",
      model: "gpt-5.4",
      displayName: "GPT-5.4",
      supportedReasoningEfforts: ["low", "medium", "high"],
      defaultReasoningEffort: "medium",
      serviceTiers: [
        { id: "fast", name: "Fast" },
        { id: "ultrafast", name: "Ultrafast" },
      ],
    },
  ]),
);
const source = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: (harness: HarnessId) =>
    !new URLSearchParams(location.search).has("antigravity-selection") || harness === "antigravity",
  probed: () => true,
  refresh: () => {},
};
// `?mention-files[=incomplete]`: the project file listing answers, so typing "@" in the composer
// shows the real mention picker with rows instead of the "Could not index files" failure.
if (new URLSearchParams(location.search).has("mention-files")) {
  const mail = new URLSearchParams(location.search).has("mention-mail");
  if (mail) saveExperimentalFeature("messaging-email", true);
  const accountId = "01234567-abcd-4321-abcd-012345678901";
  const relatives = [
    "src/app/App.tsx",
    "src/features/sessions/ui/Composer.tsx",
    "src/features/sessions/ui/ComposerSuggestions.tsx",
    "src/features/voice/ui/VoiceSettings.tsx",
    "src/shared/ui/Button.tsx",
    "docs/guides/chat-artifacts-and-connected-files.md",
    "package.json",
    "README.md",
  ];
  const listing = {
    root: "/fixture",
    files: relatives.map((relative) => ({ name: relative.split("/").at(-1)!, relative })),
    truncated: new URLSearchParams(location.search).get("mention-files") === "incomplete",
  };
  Object.assign(window, {
    __TAURI_INTERNALS__: {
      invoke: async (cmd: string) => {
        if (cmd === "list_project_files") return listing;
        if (mail && cmd === "messaging_list_accounts")
          return [
            {
              id: accountId,
              provider: "email",
              identity: "studio@example.org",
              label: "Studio",
              connected: true,
              updatedAt: 42,
            },
          ];
        if (mail && cmd === "messaging_list_threads") {
          sessionStorage.setItem("mail-list-requested", "yes");
          return [
            {
              id: "e:" + "a".repeat(32),
              accountId,
              provider: "email",
              title: "Design review",
              participants: ["Ada"],
              preview: "First draft",
              updatedAt: 42,
              unread: true,
            },
          ];
        }
        throw new Error(`Unmocked fixture command: ${cmd}`);
      },
    },
  });
}
const accountPicker = new URLSearchParams(location.search).has("accounts");
// A provider whose transport takes text only: files dragged over the composer are refused with a reason.
if (new URLSearchParams(location.search).has("no-attachments"))
  setHarnessAttachmentsSupported("claude", false);
const welcome = new URLSearchParams(location.search).has("welcome");
const projectless = welcome && new URLSearchParams(location.search).has("no-project");
const withCrew = new URLSearchParams(location.search).has("crew");
if (withCrew) saveCrewSceneEnabled(true);
const withFooter = new URLSearchParams(location.search).has("footer");
const footerQuota = new URLSearchParams(location.search).has("footer-quota");
const providerFailure = new URLSearchParams(location.search).has("provider-failure");
if (footerQuota) {
  const now = Date.now();
  for (const provider of ["claude", "codex"] as const) {
    setCachedRateLimits(provider, "default", {
      ...idleRateLimits(provider),
      status: "ok",
      updatedAt: now,
      session: { usedPercent: 29, windowMinutes: 300, resetsAt: now + 3_600_000 },
      weekly: { usedPercent: 42, windowMinutes: 10_080, resetsAt: now + 86_400_000 },
    });
  }
}
const chatLayout = new URLSearchParams(location.search).has("chat-layout");
const pastedTextFixture = new URLSearchParams(location.search).has("pasted-text");
const workspaceFooter = new URLSearchParams(location.search).has("workspace-footer");
const remoteLayout = new URLSearchParams(location.search).has("remote");
const remoteAccountState = new URLSearchParams(location.search).get("remote-accounts");
/** `?work-modes=on` or `off`. Without it, the Host doesn't say, and both modes are hidden. */
const modeReasons = () => {
  const modes = new URLSearchParams(location.search).get("work-modes");
  return modes ? hostWorkModeReasons(modes === "on" ? WORK_MODE_CAPABILITIES : []) : undefined;
};
const remoteAccountCatalog = new URLSearchParams(location.search).has("remote-accounts")
  ? {
      claude: [
        {
          id: "default",
          label: "Host default",
          status: remoteAccountState === "ready" ? ("ready" as const) : ("signed-out" as const),
        },
        // A Host sends the palette's CSS value, not the palette id.
        { id: "mac-work", label: "Mac work", isDefault: true, color: "hsl(142 55% 50%)" },
        { id: "mac-personal", label: "Mac personal", color: "hsl(211 92% 62%)" },
      ],
    }
  : undefined;
const showProjectPicker = new URLSearchParams(location.search).has("project-picker");
const longAccount = new URLSearchParams(location.search).has("long-account");
// Test-only data boundary. The URL retains the stress case across reloads.
const worstModelData = new URLSearchParams(location.search).get("data") === "worst";
const savedSubagents = new URLSearchParams(location.search).has("saved-subagents");
if (new URLSearchParams(location.search).has("large-model-catalog")) {
  setHarnessModels("claude", [
    ...modelsFor("claude"),
    ...Array.from({ length: 200 }, (_, index) => ({
      harness: "claude" as const,
      id: `claude:catalog-${index}`,
      name: `Catalog ${index}`,
    })),
  ]);
}
const quotaStress = new URLSearchParams(location.search).has("quota-stress");
const stressDraft =
  "Bu uzun konuşma taslağını koru. Aleksandra Wiśniewska-Kowalczyk ile araştırma sonuçlarını karşılaştır, ardından فريق البحث والتطوير الدولي 🧑🏽‍💻 ekibinin model ve hesap tercihlerini açıkla. ".repeat(
    8,
  );
if (worstModelData) {
  const names = [
    "Claude Opus Enterprise Research and Engineering Workspace",
    "Türkçe araştırma ve çok aşamalı geliştirme modeli",
    "مختبر الأبحاث والتطوير الدولي 🧑🏽‍💻",
  ];
  setHarnessModels(
    "claude",
    modelsFor("claude").map((model, index) => ({
      ...model,
      name: names[index] ?? model.name,
    })),
  );
}
const translationSelection = new URLSearchParams(location.search).has("translation-selection");
const antigravitySelection = new URLSearchParams(location.search).has("antigravity-selection");
if (antigravitySelection)
  setHarnessModels("antigravity", [
    {
      id: "antigravity:gemini-3.8-flash-high",
      nativeId: "gemini-3.8-flash-high",
      harness: "antigravity",
      name: "Gemini 3.8 Flash (High)",
    },
  ]);
if (chatLayout || translationSelection) {
  const unavailable = async () => {
    throw new Error("No live provider in chat layout fixture");
  };
  registerHarness({
    id: "claude",
    live: true,
    canSteer: true,
    sendTurn: unavailable,
    steerTurn: unavailable,
    cancelTurn: unavailable,
    stopSession: unavailable,
    forgetSession: unavailable,
    respondApproval: () => {},
    bindSession: () => {},
    ...(translationSelection ? { runTextPrompt: async () => "Translated fixture text" } : {}),
  });
  if (antigravitySelection)
    registerHarness({
      id: "antigravity",
      live: true,
      canSteer: false,
      sendTurn: unavailable,
      steerTurn: unavailable,
      cancelTurn: unavailable,
      stopSession: unavailable,
      forgetSession: unavailable,
      respondApproval: () => {},
      bindSession: () => {},
      runTextPrompt: async () => "Translated fixture text",
    });
}
const fixtureCwd = projectless
  ? "~"
  : welcome
    ? "/fixture/a-long-project-name-for-checking-narrow-workspace-panels"
    : "/fixture";
if (accountPicker) {
  renameProviderAccount(
    "claude",
    "default",
    worstModelData
      ? "Aleksandra Wiśniewska-Kowalczyk · Araştırma"
      : longAccount
        ? "personal-account-with-a-very-long-name-for-layout"
        : "personal",
  );
  saveProviderAccount({
    id: "account-work",
    provider: "claude",
    label: worstModelData ? "فريق البحث والتطوير الدولي 🧑🏽‍💻" : "work",
  });
  // `accounts=N` adds more Claude profiles, so each account-control size can be captured.
  const extra = worstModelData
    ? [
        "Jo",
        "Barış · Kişisel geliştirme ve araştırma",
        "Northwind Industries Holdings Research",
        "Équipe de développement international",
        "東京研究開発チーム",
        "Team 👩🏽‍💻",
      ]
    : ["Agency", "Client Acme", "Client Orbit", "Side project", "Team 2", "Research"];
  const count = Number(new URLSearchParams(location.search).get("accounts")) || 2;
  extra
    .slice(0, Math.max(0, count - 2))
    .forEach((label, index) =>
      saveProviderAccount({ id: `account-extra-${index}`, provider: "claude", label }),
    );
  const usageParams = new URLSearchParams(location.search);
  if (usageParams.has("account-usage")) {
    const now = Math.floor(Date.now() / 60_000) * 60_000;
    for (const [id, usedPercent, hours] of [
      ["default", 8, 131],
      ["account-work", usageParams.has("stale-usage") ? 53 : 35, 100],
      ["account-extra-0", 100, 7],
    ] as const) {
      setCachedRateLimits("claude", id, {
        ...idleRateLimits("claude"),
        status: usageParams.has("stale-usage") && id === "account-work" ? "error" : "ok",
        updatedAt:
          usageParams.has("stale-usage") && id === "account-work" ? now - 24 * 60_000 : now,
        weekly: { usedPercent, windowMinutes: 10_080, resetsAt: now + hours * 3_600_000 },
      });
    }
  }
}

import {
  beginDeliveryProgress,
  updateDeliveryProgress,
  clearDeliveryProgress,
} from "../../../src/features/sessions/model/deliveryProgress";
import { DeliveryProgressNotice } from "../../../src/features/sessions/ui/DeliveryProgressNotice";

function Fixture() {
  const queueVisual = new URLSearchParams(location.search).get("queue-state");
  const visualBackground = new URLSearchParams(location.search).has("queue-background");
  const [fixtureRows, setFixtureRows] = useState(() =>
    queueVisual === "empty" || queueVisual === "last-success"
      ? []
      : queueVisual === "one"
        ? ["queued"]
        : ["queued", "queued-next"],
  );
  useEffect(() => {
    const theme = new URLSearchParams(location.search).get("theme");
    if (theme === "light" || theme === "dark") applyThemePreference(theme);
  }, []);
  const queueFeedback = new URLSearchParams(location.search).has("queue-feedback");
  const deliveryProgress = new URLSearchParams(location.search).has("delivery-progress");
  const [queueStatus, setQueueStatus] = useState<"paused" | "active">(
    ["active", "busy", "one", "empty", "last-success", "writer-wait", "steering"].includes(
      queueVisual ?? "",
    )
      ? "active"
      : "paused",
  );
  useEffect(() => {
    if (queueVisual === "last-success") {
      const progress = beginDeliveryProgress("composer-layout-fixture", "queued", "preparing");
      updateDeliveryProgress("composer-layout-fixture", progress, "accepted");
      return () => clearDeliveryProgress("composer-layout-fixture", progress);
    }
    if (queueVisual === "writer-wait" || queueVisual === "writer-blocked") {
      const progress = beginDeliveryProgress("composer-layout-fixture", "queued", "preparing");
      const waiting = queueVisual === "writer-wait";
      updateDeliveryProgress(
        "composer-layout-fixture",
        progress,
        waiting ? "waiting" : "rejected",
        waiting
          ? "Waiting for the previous run to finish."
          : "Check the conversation on its Host before resuming.",
        false,
        true,
      );
      return () => clearDeliveryProgress("composer-layout-fixture", progress);
    }
    if (queueVisual !== "rejected" && queueVisual !== "waiting") return;
    const progress = beginDeliveryProgress("composer-layout-fixture", "queued", "preparing");
    updateDeliveryProgress(
      "composer-layout-fixture",
      progress,
      queueVisual,
      queueVisual === "waiting"
        ? "RPC_WS_DEADLINE: Host request deadline elapsed or native consumer detached. The operation outcome is unknown; reconcile its command receipt before retrying."
        : "The provider rejected the message. It remains queued and paused.",
    );
    return () => clearDeliveryProgress("composer-layout-fixture", progress);
  }, [queueVisual]);
  const [harness, setHarness] = useState<HarnessId>(
    antigravitySelection ? "antigravity" : "claude",
  );
  const [model, setModel] = useState(
    antigravitySelection ? "antigravity:gemini-3.8-flash-high" : "claude:sonnet-5",
  );
  const [settings, setSettings] = useState<Record<string, string>>(
    worstModelData
      ? {
          crossSubagents:
            encodeSubagents(
              modelsFor("claude")
                .slice(0, 3)
                .map((model) => ({ harness: "claude", model: model.id })),
            ) ?? "",
        }
      : savedSubagents
        ? {
            crossSubagents: encodeSubagents([
              { harness: "claude", model: "claude:opus-5-5", providerAccountId: "default" },
              { harness: "claude", model: "claude:sonnet-5-5", providerAccountId: "account-work" },
              { harness: "opencode", model: "opencode:beam-free" },
            ])!,
          }
        : {},
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>("supervised");
  const [busy, setBusy] = useState(
    queueVisual === "active" ||
      queueVisual === "busy" ||
      queueVisual === "one" ||
      queueVisual === "steering",
  );
  const [disabled, setDisabled] = useState(false);
  const [accountId, setAccountId] = useState("default");
  const [quotaLimit, setQuotaLimit] = useState<UsageLimit | undefined>(() =>
    quotaStress ? { resetsAt: Date.now() + 9 * 24 * 60 * 60_000, resumeAtReset: true } : undefined,
  );
  const [quotaResumes, setQuotaResumes] = useState(0);
  const [terminalOpened, setTerminalOpened] = useState(false);
  const [pickedProject, setPickedProject] = useState("");
  const [sentPastedText, setSentPastedText] = useState<Block[]>([]);
  const [compacted, setCompacted] = useState(0);
  const compactReading = new URLSearchParams(location.search).get("compact-context");
  const [contextSession, setContextSession] = useState<ReturnType<typeof newSession>>(() => ({
    ...newSession("claude", fixtureCwd),
    // `context-used=105000` shows the meter past its warning ratio.
    context: {
      used: Number(new URLSearchParams(location.search).get("context-used")) || 64000,
      window: 128000,
    },
  }));
  const composer = (
    <>
      {!projectless ? (
        <div
          data-session-header
          className="session-header-title flex min-w-0 items-center gap-2 border-b border-stroke p-2"
        >
          <span className="min-w-0 flex-1 truncate text-xs">Chat layout fixture</span>
          <div
            {...surfaceAttributes(
              { frame: "pane", edge: "inline-start" },
              "min-w-0 max-w-[48%] flex-[0_1_auto] ps-2.5",
            )}
          >
            <SessionAgentIdentity
              harness={harness}
              model={model}
              accountId={accountId}
              running={busy}
              showAccount={accountPicker}
            />
          </div>
        </div>
      ) : null}
      {deliveryProgress ? (
        // The notice is an in-flow banner owned by SessionPane; mirror that mount here.
        <div data-session-body className="relative flex flex-col">
          <DeliveryProgressNotice
            sessionId="composer-layout-fixture"
            messages={[{ id: "queued", text: "Queued task", attachments: [] }]}
          />
        </div>
      ) : null}
      {sentPastedText.length ? <AgentTranscript visible blocks={sentPastedText} /> : null}
      <Composer
        paneDrop
        onReorderQueuedMessages={queueVisual ? (ids) => setFixtureRows(ids) : undefined}
        onEditQueuedMessage={pastedTextFixture || queueVisual ? () => {} : undefined}
        // A steer the Host accepted: its row waits to steer the running turn.
        queuedSteerIds={queueVisual === "steering" ? ["queued"] : undefined}
        queuedMessages={
          queueVisual
            ? [
                {
                  id: "queued",
                  text: "Connect GitHub and manage deployments from the repository",
                  modelTarget: {
                    harness: "claude" as const,
                    model: "claude:sonnet-5",
                    providerAccountId: "default",
                    modelSettings: {},
                  },
                  attachments: [],
                  deliveryUnknown: queueVisual === "unknown" ? true : undefined,
                },
                {
                  id: "queued-next",
                  text: "Configure the Cloudflare DNS records",
                  modelTarget: {
                    harness: "claude" as const,
                    model: "claude:sonnet-5",
                    providerAccountId: "account-work",
                    modelSettings: {},
                  },
                  attachments: [],
                },
              ]
                .filter((row) => fixtureRows.includes(row.id))
                .sort((a, b) => fixtureRows.indexOf(a.id) - fixtureRows.indexOf(b.id))
            : queueFeedback || deliveryProgress
              ? [
                  {
                    id: "queued",
                    text: "Queued task waiting for the current turn",
                    attachments: [],
                  },
                ]
              : undefined
        }
        queueStatus={queueVisual || queueFeedback || deliveryProgress ? queueStatus : undefined}
        onResumeQueue={
          queueVisual || queueFeedback || deliveryProgress
            ? async () => {
                await new Promise((resolve) => setTimeout(resolve, 800));
                setQueueStatus("active");
                return {
                  kind: "waiting",
                  message: "Queue resumed. Messages will send when this turn finishes.",
                };
              }
            : undefined
        }
        onDeleteQueuedMessage={
          queueVisual
            ? (id) => {
                const index = fixtureRows.indexOf(id);
                if (index < 0) return false;
                setFixtureRows((rows) => rows.filter((entry) => entry !== id));
                return {
                  undo: () => {
                    setFixtureRows((rows) =>
                      rows.includes(id)
                        ? rows
                        : [...rows.slice(0, index), id, ...rows.slice(index)],
                    );
                    return true;
                  },
                };
              }
            : undefined
        }
        onSteerQueuedMessage={
          queueVisual || queueFeedback || deliveryProgress
            ? async () => {
                if (deliveryProgress) {
                  const progress = beginDeliveryProgress(
                    "composer-layout-fixture",
                    "queued",
                    "syncing",
                  );
                  await new Promise((resolve) => setTimeout(resolve, 12_000));
                  updateDeliveryProgress("composer-layout-fixture", progress, "confirming");
                  await new Promise((resolve) => setTimeout(resolve, 800));
                  updateDeliveryProgress(
                    "composer-layout-fixture",
                    progress,
                    "rejected",
                    "The send was cancelled or rejected. The message remains queued and the queue is paused.",
                  );
                  return false;
                }
                await new Promise((resolve) => setTimeout(resolve, 800));
                return false;
              }
            : undefined
        }
        sessionId="composer-layout-fixture"
        harness={harness}
        model={model}
        modelSettings={settings}
        runtimeMode={runtimeMode}
        executionCwd={fixtureCwd}
        cwd={fixtureCwd}
        focused={new URLSearchParams(location.search).has("hint-motion")}
        hideProjectPicker={!showProjectPicker}
        hideBranchPicker={!workspaceFooter}
        branch={workspaceFooter ? "main" : undefined}
        onWorktreeChange={workspaceFooter ? async () => {} : undefined}
        hideTopBar={!chatLayout}
        remoteSession={remoteLayout}
        runsHere={!remoteLayout || new URLSearchParams(location.search).has("runs-here")}
        remoteFeatures={
          remoteLayout
            ? { attachments: true, plan: true, draft: true, modeReasons: modeReasons() }
            : undefined
        }
        context={chatLayout ? contextSession.context : undefined}
        contextBlocks={
          new URLSearchParams(location.search).has("response-speed")
            ? [
                {
                  id: "measured-turn",
                  role: "user",
                  text: "Completed response",
                  durationMs: 4000,
                  turnMetrics: { outputTokens: 200 },
                },
              ]
            : undefined
        }
        compactSupported={chatLayout}
        onCompactContext={() => {
          setCompacted((count) => count + 1);
          if (compactReading) {
            setContextSession((session) =>
              applyHarnessEvent(
                session,
                compactReading === "known"
                  ? { type: "context.compacted", used: 16000, window: 128000 }
                  : { type: "context.compacted" },
              ),
            );
          }
          return true;
        }}
        initialDraft={projectless ? undefined : quotaStress ? stressDraft : "Keep this chat draft"}
        usageLimit={quotaLimit}
        onUsageLimitResume={() => {
          setQuotaResumes((count) => count + 1);
          setQuotaLimit(undefined);
        }}
        onUsageLimitDismiss={() => setQuotaLimit(undefined)}
        onUsageLimitResumeAtReset={(resumeAtReset) =>
          setQuotaLimit((limit) => (limit ? { ...limit, resumeAtReset } : undefined))
        }
        editLastTurnSupported={new URLSearchParams(location.search).has("shortcuts")}
        lastTurnRecall={
          new URLSearchParams(location.search).has("shortcuts")
            ? { text: "Earlier message", attachments: [] }
            : null
        }
        inputAriaLabel="Message"
        busy={busy}
        disabled={disabled}
        providerAccountId={
          remoteAccountState === "draft" && accountId === "default" ? undefined : accountId
        }
        onSelectProviderAccount={
          accountPicker || remoteAccountCatalog
            ? (_, id) => {
                setAccountId(id);
                setQuotaLimit((usageLimit) =>
                  usageLimitAfterTargetChange(
                    { harness, model, providerAccountId: accountId, usageLimit },
                    { harness, model, providerAccountId: id },
                  ),
                );
              }
            : undefined
        }
        onFocus={() => {}}
        recents={
          showProjectPicker
            ? [
                { path: fixtureCwd, openedAt: 2 },
                { path: "/work/shop", openedAt: 1 },
              ]
            : undefined
        }
        onCwdChange={setPickedProject}
        onNewTerminal={showProjectPicker ? () => setTerminalOpened(true) : undefined}
        onSubmit={(text, attachments) => {
          if (pastedTextFixture)
            setSentPastedText([{ id: "pasted-fixture", role: "user", text, attachments }]);
        }}
        onModelChange={(next, id, account) => {
          setQuotaLimit((usageLimit) =>
            usageLimitAfterTargetChange(
              { harness, model, providerAccountId: accountId, usageLimit },
              { harness: next, model: id, providerAccountId: account ?? accountId },
            ),
          );
          setHarness(next);
          setModel(id);
          if (account) setAccountId(account);
          setSettings(defaultModelSettings(resolveModel(next, id)));
        }}
        onModelSettingsChange={setSettings}
        onRuntimeModeChange={setRuntimeMode}
        onStop={() => setBusy(false)}
      >
        {chatLayout ? (
          <ActivityDock
            sessionId="composer-layout-fixture"
            blocks={[]}
            busy={busy}
            pendingQuestion={false}
            visible
            atEnd
            onOpenAgent={() => {}}
          />
        ) : null}
      </Composer>
    </>
  );
  return (
    <ModelSourceContext.Provider
      value={
        remoteAccountCatalog
          ? {
              ...source,
              id: "remote:fixture",
              accounts: buildRemoteModelSource({
                catalog: { models: {}, errors: {}, accounts: remoteAccountCatalog },
                environmentId: "fixture",
                hostSession:
                  remoteAccountState === "draft"
                    ? undefined
                    : {
                        ...contextSession,
                        providerAccountId: accountId === "default" ? undefined : accountId,
                        providerSessionId: "fixture-legacy-thread",
                      },
                descriptor: undefined,
                providers: ["claude"],
                refreshCatalog: source.refresh,
              }).accounts,
            }
          : source
      }
    >
      <main
        data-session-drop="composer-layout-fixture"
        style={
          visualBackground
            ? {
                backgroundImage: "url('/crew/star-wars/r2-d2.svg')",
                backgroundRepeat: "repeat",
                backgroundSize: "240px",
              }
            : undefined
        }
        className={
          welcome
            ? "relative flex h-full min-w-0 flex-col bg-background-base text-content"
            : `relative mx-auto flex min-h-full flex-col gap-4 bg-background-base p-3 text-content ${footerQuota ? "max-w-none" : "max-w-3xl"}`
        }
      >
        {!welcome ? (
          <div className="flex flex-wrap gap-2 text-xs">
            {queueVisual ? (
              <button
                onClick={() => {
                  const progress = beginDeliveryProgress(
                    "composer-layout-fixture",
                    "queued",
                    "preparing",
                  );
                  setTimeout(() => {
                    updateDeliveryProgress("composer-layout-fixture", progress, "accepted");
                    setFixtureRows((rows) => rows.filter((row) => row !== "queued"));
                  }, 100);
                }}
              >
                Confirm queued
              </button>
            ) : null}
            {["claude", "codex", "grok", "gemini"].map((provider) => (
              <button
                key={provider}
                onClick={() => {
                  const next = provider as HarnessId;
                  const picked = modelsFor(next)[0];
                  setHarness(next);
                  setModel(picked.id);
                  setSettings(defaultModelSettings(picked));
                }}
              >
                {provider}
              </button>
            ))}
            <button onClick={() => setBusy((v) => !v)}>Toggle busy</button>
            <button onClick={() => setDisabled((v) => !v)}>Toggle disabled</button>
            {chatLayout ? (
              <>
                <button onClick={() => localStorage.setItem("bycoda.followUpBehavior", "queue")}>
                  Use queue
                </button>
                <button onClick={() => localStorage.setItem("bycoda.followUpBehavior", "steer")}>
                  Use steer
                </button>
              </>
            ) : null}
          </div>
        ) : null}
        {!welcome ? (
          <div className="flex-1 text-sm text-content/60">
            <WorkingIndicator label="Chat composer · provider options" />
          </div>
        ) : null}
        {welcome ? (
          <EmptySession
            cwd={fixtureCwd}
            composer={composer}
            hasChatBackground={!withCrew}
            onProjectChange={projectless ? () => {} : undefined}
          />
        ) : (
          composer
        )}
        {providerFailure ? (
          <>
            <AdvisorRow
              block={{
                id: "advisor-fixture",
                role: "tool",
                text: "advisor",
                tool: {
                  callId: "advisor-fixture",
                  kind: "advisor",
                  title: "advisor",
                  status: "failed",
                  detail: "model_not_found",
                },
              }}
              modelSettings={{ advisor: "claude-fable-5-2" }}
            />
            <UsageProviderChip
              limits={{ ...idleRateLimits("claude"), status: "unavailable", reason: "signedOut" }}
              now={Date.now()}
              onReconnect={async () => {
                throw new Error("Claude not signed in on this computer");
              }}
            />
          </>
        ) : null}
        {withFooter ? (
          <>
            {new URLSearchParams(location.search).has("workspace-footer-bar") ? (
              <WorkspaceFooter
                searchViewOpen={false}
                inboxViewOpen={false}
                notesViewOpen={false}
                automationsViewOpen={false}
                settingsOpen={false}
                settingsSection="usage"
                pullRequestsOnly={false}
                setPullRequestsOnly={() => {}}
                onOpenInbox={() => {}}
                openSettings={() => {}}
                projectCwd={fixtureCwd}
                usageProviders={["claude", "codex"]}
                usageSession={undefined}
                onSelectProviderAccount={undefined}
                runningTerminals={[]}
                runningTerminalOpen={false}
                onToggleRunningTerminal={undefined}
                onNewTerminal={() => setTerminalOpened(true)}
                onShowProjectTerminal={() => setTerminalOpened(true)}
                currentProjectDock={undefined}
                dockVisible={false}
                conversationTools={{
                  cwd: fixtureCwd,
                  sessionId: "composer-layout-fixture",
                  title: "Chat",
                }}
                onOpenFile={() => {}}
                pendingNotifications={[]}
                hiddenApprovalToasts={[]}
                onOpenApprovalSession={() => {}}
                onApproval={async () => {}}
              />
            ) : (
              <UsageFooter
                providers={["claude", "codex"]}
                tools={{ cwd: fixtureCwd, sessionId: "composer-layout-fixture", title: "Chat" }}
                onNewTerminal={() => setTerminalOpened(true)}
              />
            )}
          </>
        ) : null}
        <output data-testid="picked-project" className="sr-only">
          {pickedProject}
        </output>
        <output data-testid="terminal-opened" className="sr-only">
          {String(terminalOpened)}
        </output>
        <output data-testid="choice" className="hidden">
          {JSON.stringify({ harness, model, settings })}
        </output>
        <output data-testid="compacted" className="hidden">
          {compacted}
        </output>
        <output data-testid="quota-resumes" className="hidden">
          {quotaResumes}
        </output>
      </main>
    </ModelSourceContext.Provider>
  );
}
function ScalarFixture() {
  const ref = useRef<HTMLInputElement>(null);
  const [values, setValues] = useState({ reasoningEffort: "medium", serviceTier: "default" });
  return (
    <main className="flex min-w-0 flex-wrap gap-2 p-4">
      <input aria-label="Scalar draft" ref={ref} defaultValue="Preserve this draft" />
      <ModelSourceContext.Provider value={source}>
        <ModelControlPills
          harness="codex"
          model="codex:gpt-5.4"
          values={values}
          onSettingsChange={(next) => setValues(next as typeof values)}
          onClose={() => ref.current?.focus()}
        />
      </ModelSourceContext.Provider>
      <output data-testid="scalar-settings">{JSON.stringify(values)}</output>
    </main>
  );
}
function SurfaceProbeFixture() {
  const value = encodeAdvisor({
    harness: "claude",
    model: "claude:sonnet-5",
    providerAccountId: "surface-account",
  })!;
  const setting = {
    id: CROSS_ADVISOR_KEY,
    label: "Advisor",
    kind: "select" as const,
    value,
    options: [{ value, label: "Fixture account", accountColor: "#b55272", accountNumber: 2 }],
  };
  const [values, setValues] = useState({ effort: "low" });
  return (
    <ModelSourceContext.Provider value={source}>
      <main className="p-4">
        <div data-probe="delegation">
          <DelegationOptionIcon setting={setting} value={value} />
        </div>
        <div data-probe="extras">
          <ModelExtras
            harness="claude"
            model="claude:sonnet-5"
            values={values}
            onSettingsChange={setValues}
          />
          <ModelExtrasPanel
            harness="claude"
            model="claude:sonnet-5"
            values={values}
            onSettingsChange={setValues}
          />
        </div>
        <output data-probe="changed">{values.effort}</output>
        <ModelSettingHelp setting={null} />
      </main>
    </ModelSourceContext.Provider>
  );
}
function SingleAccountAdvisorFixture() {
  const [values, setValues] = useState<Record<string, string>>({
    [CROSS_ADVISOR_KEY]: encodeAdvisor({
      harness: "claude",
      model: "claude:opus-5-5",
      providerAccountId: "default",
      accountChosen: true,
    })!,
  });
  const theme = new URLSearchParams(location.search).get("theme");
  // The fixture follows the selected theme so both picker appearances can be captured.
  useEffect(() => {
    if (theme === "light" || theme === "dark") applyThemePreference(theme);
  }, [theme]);
  return (
    <ModelSourceContext.Provider value={source}>
      <main className="p-4">
        <ModelPicker
          harness="claude"
          model="claude:opus-5-5"
          accountId="default"
          accountChoices
          hideSettings
          showExtras
          values={values}
          onChange={() => {}}
          onSettingsChange={setValues}
        />
        <output data-testid="advisor-value" className="sr-only">
          {values[CROSS_ADVISOR_KEY]}
        </output>
      </main>
    </ModelSourceContext.Provider>
  );
}
function PickerRootConsumersFixture() {
  const [expanded, setExpanded] = useState(false);
  const dialog = new URLSearchParams(location.search).has("search-dialog");
  const [active, setActive] = useState(0),
    [picked, setPicked] = useState("");
  const groups: ChatProjectGroup[] = [
    {
      key: "fixture",
      cwd: "/fixture",
      name: "Fixture project",
      sessions: [
        {
          id: "fixture-chat-a",
          sessionId: "fixture-chat-a",
          title: "Review picker keyboard",
          titleRanges: [],
          harness: "claude" as const,
          updatedAt: Date.now(),
          archived: false,
          hitCount: 0,
          hits: [],
        },
        {
          id: "fixture-chat-b",
          sessionId: "fixture-chat-b",
          title: "Retain editor draft",
          titleRanges: [],
          harness: "codex" as const,
          updatedAt: Date.now(),
          archived: false,
          hitCount: 0,
          hits: [],
        },
      ],
    },
  ];
  if (new URLSearchParams(location.search).has("search-surfaces")) {
    groups[0]!.sessions[0]!.title = "Review picker keyboard ".repeat(12);
    groups[0]!.sessions[0]!.hitCount = 4;
    groups[0]!.sessions[0]!.hits = [
      {
        id: "fixture-hit",
        blockId: "fixture-block",
        role: "user",
        snippet:
          "Long searchable context keeps full message readable on hover and selection. ".repeat(12),
        ranges: [],
      },
    ];
    groups.push({
      ...groups[0]!,
      key: "second-project",
      name: "Second project",
      cwd: "/second",
      sessions: [{ ...groups[0]!.sessions[1]!, id: "second-chat", sessionId: "second-chat" }],
    });
  }
  return (
    <main className="p-3">
      <textarea aria-label="External picker editor" defaultValue="Exact unsent editor draft" />
      <output aria-label="Picker activation">{picked}</output>
      <section data-root-skills>
        <SkillPicker
          skills={[PLAN_COMMAND, COMPACT_COMMAND]}
          query=""
          active={active}
          creating={false}
          cwd="/fixture"
          onActive={setActive}
          onPick={(skill) => setPicked(skill.invocation)}
          onStartCreate={() => {}}
          onCancelCreate={() => {}}
          onCreate={() => {}}
          showCreate={false}
        />
      </section>
      <section data-root-chat className="app-search">
        <ChatSearchResults
          listId="fixture-chat-results"
          groups={groups}
          entries={groups.flatMap((g) =>
            g.sessions.flatMap((v) => [
              { id: v.id, sessionId: v.sessionId },
              ...v.hits.map((h) => ({ id: h.id, sessionId: v.sessionId, blockId: h.blockId })),
            ]),
          )}
          active={active}
          onActive={setActive}
          onOpen={(entry) => setPicked(entry.sessionId)}
        />
      </section>
      <section data-root-search className="flex h-[360px] min-h-0 flex-col">
        <SearchView
          open
          presentation={dialog && !expanded ? "dialog" : "page"}
          onExpand={() => setExpanded(true)}
          onCompact={dialog ? () => setExpanded(false) : undefined}
          focusToken={expanded ? 1 : 0}
          request={{ scope: "projects", query: "visual" }}
          cwd="/fixture"
          recents={
            dialog
              ? Array.from({ length: 40 }, (_, i) => ({
                  path: "/fixture/visual-project-" + i,
                  openedAt: i,
                }))
              : [{ path: "/fixture/visual-project", openedAt: 1 }]
          }
          history={[]}
          sessions={[]}
          onClose={() => {}}
          onOpenFile={() => {}}
          onOpenSession={() => {}}
          onOpenProject={setPicked}
        />
      </section>
    </main>
  );
}
function BtwInteractionFixture() {
  const btw = useBtwConversation({
    available: true,
    blocks: [
      {
        id: "fixture-user",
        role: "user",
        text: "Context",
        durationMs: 1000,
        btwThreads: [
          {
            id: "fixture-earlier",
            sourceEndBlockId: "fixture-answer",
            createdAt: 1,
            updatedAt: 1,
            status: "ready",
            harness: "claude",
            messages: [
              { id: "fixture-question", role: "user", text: "Earlier question", createdAt: 1 },
              { id: "fixture-response", role: "assistant", text: "Retained answer", createdAt: 1 },
            ],
          },
        ],
      },
      { id: "fixture-answer", role: "assistant", text: "Done" },
    ],
    harness: "claude",
    onSubmit: () => false,
    onRetry: () => {},
  });
  return (
    <main>
      <Button onClick={() => void btw.openWith("Unsent side question", { draft: true })}>
        Open side questions
      </Button>
      <BtwSheet btw={btw} />
    </main>
  );
}
/** Side questions from the Host. Their turn is outside the loaded part of the chat. */
function BtwHostFixture() {
  const [retried, setRetried] = useState(false);
  const base = {
    sourceEndBlockId: "earlier-answer",
    turnId: "earlier",
    harness: "claude" as const,
  };
  const question = (id: string, text: string) => ({
    id: `${id}-question`,
    role: "user" as const,
    text,
    createdAt: 1,
  });
  const btw = useBtwConversation({
    available: true,
    blocks: [
      { id: "fixture-user", role: "user", text: "Context", durationMs: 1000 },
      { id: "fixture-answer", role: "assistant", text: "Done" },
    ],
    harness: "claude",
    threads: [
      {
        ...base,
        id: "ready",
        createdAt: 1,
        updatedAt: 1,
        status: "ready",
        messages: [
          question("ready", "Which filter is new?"),
          { id: "ready-answer", role: "assistant", text: "The price filter.", createdAt: 2 },
        ],
      },
      {
        ...base,
        id: "stopped",
        createdAt: 2,
        updatedAt: 2,
        status: retried ? "running" : "error",
        ...(retried ? {} : { errorCode: "interrupted" as const }),
        messages: [question("stopped", "Is sorting tested?")],
      },
      {
        ...base,
        id: "running",
        createdAt: 3,
        updatedAt: 3,
        status: "running",
        messages: [question("running", "Where is the cart?")],
        pendingBlocks: [
          { id: "running-answer", role: "assistant", text: "The cart is in", streaming: true },
        ],
      },
    ],
    onSubmit: () => false,
    onRetry: () => setRetried(true),
  });
  return (
    <main>
      <Button onClick={() => void btw.openWith("")}>Open side questions</Button>
      <BtwSheet btw={btw} />
    </main>
  );
}
void languageReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {new URLSearchParams(location.search).has("picker-root-consumers") ? (
        <PickerRootConsumersFixture />
      ) : new URLSearchParams(location.search).has("btw-interaction") ? (
        <BtwInteractionFixture />
      ) : new URLSearchParams(location.search).has("btw-host") ? (
        <BtwHostFixture />
      ) : new URLSearchParams(location.search).has("surfaceProbes") ? (
        <SurfaceProbeFixture />
      ) : new URLSearchParams(location.search).has("single-account-advisor") ? (
        <SingleAccountAdvisorFixture />
      ) : new URLSearchParams(location.search).has("scalar") ? (
        <ScalarFixture />
      ) : (
        <Fixture />
      )}
    </QueryClientProvider>,
  ),
);
