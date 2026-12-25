import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createSkillGroup, listSkillGroups } from "../../../src/features/skills/model/skillGroups";
import { SessionPane, type SessionPaneProps } from "../../../src/features/sessions/ui/SessionPane";
import { setNotesPanelOpen } from "../../../src/features/notes/notesPanel";
import { ContextMeter } from "../../../src/features/sessions/ui/ContextMeter";
import { answerLocalHost } from "../support/localHost";
import { hydrateComposerDrafts } from "../../../src/features/sessions/data/composerDraftStore";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import { newSession, type Block, type Session } from "../../../src/features/sessions/model/session";
import { setSessions } from "../../../src/features/sessions/model/sessionsStore";
import {
  setComposerAttachments,
  setComposerDraft,
} from "../../../src/features/sessions/model/draftCache";
import {
  findModel,
  modelsFor,
  resolveModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import { languageReady, useT } from "../../../src/shared/i18n";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import {
  loadVoiceSettings,
  saveVoiceSettings,
} from "../../../src/features/voice/model/voiceSettings";
import {
  loadAppearancePreferences,
  applyAppearancePreferences,
  normalizeAppearancePreferences,
} from "../../../src/features/settings/model/appearancePreferences";
import "../../../src/styles/index.css";

// The real SessionPane (transcript follow owner + Composer). Only native and
// provider boundaries and the outer controller callbacks are simulated.
const unavailable = async () => {
  throw new Error("No live provider in composer reading fixture");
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
});
const modelId = "claude:reading-fixture";
setHarnessModels("claude", [
  { id: modelId, nativeId: "reading-fixture", harness: "claude", name: "Claude Sonnet 4.5" },
]);
const modelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};

const params = new URLSearchParams(location.search);
const workspaceStatus = params.has("workspace-status");
const credits = params.get("credits");
const fable = { id: "claude:fable-5-2", name: "Claude Fable 5.2", harness: "claude" as const };
if (credits) {
  setHarnessModels("claude", [
    fable,
    { id: "claude:opus-5-5", name: "Claude Opus 5.5", harness: "claude" },
  ]);
}
if (params.has("dictation")) saveVoiceSettings({ ...loadVoiceSettings(), dictationEnabled: true });
const exampleSkills = ["frontend-design", "ui-ux-pro-max", "unslop"];
const fixtureGroups = listSkillGroups();
if (
  params.has("inlineExamples") &&
  !fixtureGroups.some((group) => group.invocation === "group-interface-design")
) {
  createSkillGroup({
    name: "Design and polish interfaces",
    invocation: "group-interface-design",
    skillNames: exampleSkills,
  });
}
if (
  params.get("inlineExamples") === "skill-panels" &&
  !fixtureGroups.some((group) => group.invocation === "group-skills-and-agent-setup")
) {
  createSkillGroup({
    name: "Skills and agent setup",
    invocation: "group-skills-and-agent-setup",
    skillNames: ["frontend-design", "unslop"],
  });
}
const sessionId = "composer-reading-fixture";
const DRAFTS: Record<string, string> = {
  none: "",
  legacyFile:
    "I wrote this first. Review [File\u00a01\u00a0·\u00a07\u00a0B] and https://example.com/design",
  short: "Summarise the failing tests",
  multi:
    "Please check the three files below,\nthen explain the failure\nand propose the smallest safe fix.",
  long: Array.from(
    { length: 24 },
    (_, index) => `Line ${index + 1} of a very long draft that must scroll inside the field.`,
  ).join("\n"),
  wrap: "A single long paragraph that wraps over several lines in a narrow pane because it keeps going without any line break at all, which is what a pasted sentence looks like. ".repeat(
    2,
  ),
};
const turns = Number(params.get("turns") ?? 40);
const ownerStopped = params.has("owner-stopped");
const baseBlocks: Block[] = Array.from({ length: turns }, (_, index): Block[] => [
  {
    id: `user-${index}`,
    role: "user",
    text: `Question ${index + 1}: what should happen with item ${index + 1}?`,
    ...(ownerStopped && index === turns - 1 ? { turnOutcome: "stopped" } : {}),
  },
  {
    id: `reply-${index}`,
    role: "assistant",
    text:
      `Answer ${index + 1}. ` +
      "The reply keeps the explanation readable and long enough to wrap across several lines in a narrow pane. ".repeat(
        3,
      ),
  },
]).flat();
if (params.has("agentStack")) {
  const agentCount = Number(params.get("agentStack")) || 53;
  for (let index = 0; index < agentCount; index++) {
    const id = `review-${index}`;
    baseBlocks.push({
      id,
      role: "tool",
      text: "Review",
      tool: { callId: id, kind: "agent", status: "completed" },
      agentRun: { name: "Reviewer", steps: [] },
    });
  }
}
const initial: Session = {
  ...newSession(params.has("goal") ? "codex" : "claude", "/fixture", modelId),
  ...(credits ? { model: fable.id, providerSessionId: sessionId } : {}),
  ...(credits === "live" ? { usageLimit: { reason: "model-credits" as const } } : {}),
  id: sessionId,
  title: "Composer reading mode",
  ...(params.has("queue")
    ? {
        queuedMessages: ["First follow-up", "Second follow-up"].map((text) => ({
          id: text,
          text,
          attachments: [],
        })),
      }
    : {}),
  ...(ownerStopped && !params.has("no-provider") ? { providerSessionId: sessionId } : {}),
  branch: params.has("workspaceChips") && !params.has("branch-loading") ? "main" : undefined,
  ...(workspaceStatus ? { worktreeCwd: "/fixture" } : {}),
  ...(params.has("goal")
    ? {
        busy: true,
        providerSessionId: sessionId,
        providerGoal: {
          provider: "codex",
          providerSessionId: sessionId,
          status: "active",
          objective: "Run the Expo app on the connected device, fix the UI flows and verify them.",
          tokensUsed: 665,
        },
      }
    : {}),
  ...(params.has("docked-question")
    ? {
        pendingQuestion: {
          requestId: 88,
          questions: [
            {
              id: "choice",
              prompt: "Select a target",
              multiSelect: false,
              // ?docked-question=tall adds described options and a free-text answer.
              allowCustom: params.get("docked-question") === "tall",
              options:
                params.get("docked-question") === "tall"
                  ? ["First", "Second", "Third", "Fourth"].map((name) => ({
                      id: name,
                      label: `${name} target`,
                      description: "Apply the change to every surface that shares this control.",
                    }))
                  : [
                      { id: "one", label: "First target" },
                      { id: "two", label: "Second target" },
                    ],
            },
          ],
        },
      }
    : {}),
  ...(params.has("backgroundOnly")
    ? { busy: true, backgroundTasks: ["Wait for test runs to finish"], backgroundAgents: 0 }
    : {}),
  ...(params.has("sendingSteer") ? { busy: true } : {}),
  historyPartial: params.has("partial"),
  blocks: params.has("sendingSteer")
    ? [
        ...baseBlocks,
        {
          id: "sending-steer",
          role: "user",
          text: "Use the blue theme",
          draft: true,
          followUpDelivery: "pending",
        },
      ]
    : params.has("savedDraft")
      ? [
          ...baseBlocks,
          { id: "saved-draft", role: "user", text: "Saved draft for editing", draft: true },
        ]
      : credits
        ? [
            { id: "credit-prompt", role: "user", text: "Review these changes.", turnModel: fable },
            {
              id: "credit-error",
              role: "system",
              notice: "error",
              text: "Fable 5.2 requires usage credits. Switch to another model to continue. (HTTP 429)",
            },
          ]
        : baseBlocks,
  context: { used: 64000, window: 128000 },
};
if (workspaceStatus) setSessions([initial]);

function seedComposer() {
  if (params.has("clipboardRoundTrip")) {
    const png =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jVZsAAAAASUVORK5CYII=";
    setComposerAttachments(sessionId, [
      {
        id: "clipboard-image",
        kind: "image",
        mimeType: "image/png",
        name: "image.png",
        size: atob(png).length,
        data: png,
      },
    ]);
    setComposerDraft(sessionId, "Look at [image1] before replying.");
    return;
  }
  if (params.get("inlineExamples") === "repeated-pdf") {
    setComposerAttachments(sessionId, [
      {
        id: "report",
        kind: "file",
        mimeType: "application/pdf",
        name: "Detailed-project-report-tr (1).pdf",
        size: 71 * 1024,
      },
    ]);
    setComposerDraft(sessionId, "/ui-ux-pro-max [file1] [file1]");
    return;
  }
  if (params.has("inlineExamples")) {
    setComposerAttachments(sessionId, [
      {
        id: "image",
        kind: "image",
        mimeType: "image/png",
        name: "image.png",
        size: 158 * 1024,
        previewUrl:
          "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='100' height='60'%3E%3Crect width='100' height='60' fill='teal'/%3E%3C/svg%3E",
      },
      {
        id: "pdf",
        kind: "file",
        mimeType: "application/pdf",
        name: "Sample-Report.pdf",
        size: 98 * 1024,
      },
      {
        id: "csv",
        kind: "file",
        mimeType: "text/csv",
        name: "bycoda-usage.csv",
        size: 32 * 1024,
        data: btoa("feature,events\ncomposer,128"),
      },
      {
        id: "json",
        kind: "file",
        mimeType: "application/json",
        name: "bycoda-export.json",
        size: 5 * 1024,
        data: btoa('{"attachments":42}'),
      },
    ]);
    setComposerDraft(
      sessionId,
      "Önce [image1] ve [file1] dosyasına bak.\n[file2] ile [file3] verilerini karşılaştır.\n@PreviewTunnel.ts ve https://github.com/example/project örneğini incele.\n/ui-ux-pro-max /group-interface-design ile arayüzü değerlendir.",
    );
    return;
  }
  setComposerDraft(sessionId, DRAFTS[params.get("draft") ?? "none"] ?? "");
  if (params.has("attach")) {
    setComposerAttachments(sessionId, [
      {
        id: "draft-file",
        kind: "file",
        name: params.get("attach") || "draft-context.txt",
        mimeType: "text/plain",
        size: 7,
        data: btoa("context"),
      },
    ]);
  }
}

const events = { sends: 0, stops: 0, paneDrags: 0, lastMessage: "" };
declare global {
  interface Window {
    compactFixture: {
      events: typeof events;
      /** Appends a streaming assistant block, then grows it by `chunks` pieces. */
      stream: (chunks: number) => void;
      finish: () => void;
      setSendingLabel: (label?: string) => void;
    };
  }
}

function Fixture() {
  const [session, setSession] = useState(initial);
  const [sendingLabel, setSendingLabel] = useState(
    params.has("sendingSteer") ? "Sending…" : undefined,
  );
  useEffect(() => {
    window.compactFixture = {
      events,
      setSendingLabel,
      stream: (chunks) =>
        setSession((previous) => {
          const existing = previous.blocks.find((block) => block.id === "streaming");
          const text = params.has("printed-questions")
            ? [
                "Choose three preferences for the new screen.",
                "How should the list look?",
                "- [1] (Recommended) One row per item — Keep the filter",
                "- [2] Table",
                "",
                "How should editing work?",
                "- [1] Dialog",
                "- [2] Side panel",
                "",
                "Where should the test go?",
                "- [1] First tab",
                "- [2] Last tab",
              ].join("\n")
            : `${existing?.text ?? ""}${"Streaming words keep arriving here. ".repeat(chunks)}`;
          const block: Block = { id: "streaming", role: "assistant", text, streaming: true };
          return {
            ...previous,
            busy: true,
            blocks: existing
              ? previous.blocks.map((item) => (item.id === "streaming" ? block : item))
              : [...previous.blocks, block],
          };
        }),
      finish: () =>
        setSession((previous) => ({
          ...previous,
          busy: false,
          blocks: previous.blocks.map((block) => ({ ...block, streaming: false })),
        })),
    };
  }, []);
  const noop = () => {};
  const t = useT();
  const props: SessionPaneProps = {
    session,
    visible: true,
    focused: true,
    inSplit: params.has("split"),
    remoteSessionStarted: workspaceStatus || (params.has("workspaceChips") && turns > 0),
    sendBlockedReason: params.has("send-blocked")
      ? t("Can’t reach {p0}. Reconnect before sending.", { p0: "Host" })
      : undefined,
    sendRefusedReason: params.has("send-refused")
      ? "The latest messages have not loaded from the machine yet."
      : undefined,
    sendWaiting: params.has("send-waiting"),
    sendingLabel,
    onPaneDragStart: params.has("pane-grab")
      ? () => {
          events.paneDrags++;
        }
      : undefined,
    composerFocused: false,
    recents: [],
    hideProjectPicker: true,
    onFocus: noop,
    onClose: noop,
    onCwdChange: noop,
    onSessionMachineChange: params.has("workspaceChips") ? noop : undefined,
    onWorktreeChange: params.has("workspaceChips") ? async () => {} : undefined,
    onBranchChange: noop,
    onWorkspaceModeChange: noop,
    onWorktreeBaseChange: noop,
    onModelChange: (_id, harness, model) => setSession((value) => ({ ...value, harness, model })),
    onModelSettingsChange: noop,
    onRuntimeModeChange: (_id, runtimeMode) => setSession((value) => ({ ...value, runtimeMode })),
    onSubmit: (_id, text) => {
      events.sends++;
      events.lastMessage = text;
      if (ownerStopped || params.has("printed-questions")) {
        setSession((value) => ({
          ...value,
          busy: true,
          blocks: [...value.blocks, { id: "next-message", role: "user", text }],
        }));
        return true;
      }
      return false;
    },
    onSaveDraft: () => false,
    onRemoveDraft: () => false,
    onStop: () => {
      events.stops++;
      setSession((value) => ({ ...value, busy: false }));
    },
    onCompactContext: () => false,
    onPlaceSessionInFolder: noop,
    onDeleteQueuedMessage: noop,
    onEditQueuedMessage: noop,
    onQueuedMessageEditingChange: noop,
    onSteerQueuedMessage: () => false,
    onResumeQueue: () => false,
    onUsageLimitResumeAtReset: noop,
    onUsageLimitDismiss: noop,
    onApproval: noop,
    onQuestionReply: noop,
    onOpenFile: (path) => {
      document.documentElement.dataset.composerOpenedFile = path;
    },
    onOpenDiff: noop,
    onOpenPlan: noop,
    onBuildPlan: noop,
    onNewTerminal: noop,
  };
  return (
    <main
      className="relative h-dvh min-h-0 min-w-0 bg-[var(--ui-surface)] text-content"
      data-integrated-session
    >
      <ModelSourceContext.Provider value={modelSource}>
        <SessionPane {...props} />
      </ModelSourceContext.Provider>
    </main>
  );
}
applyThemePreference(params.has("light") ? "light" : "dark");
// ?density=compact|comfortable|touch applies the real control-density preference.
applyAppearancePreferences(
  normalizeAppearancePreferences({
    ...loadAppearancePreferences(),
    controlDensity: params.get("density") as "compact" | "comfortable" | "touch",
  }),
);
Object.assign(window, {
  // `localHostRequest` refuses to run outside the native shell.
  isTauri: true,
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    invoke: async (
      command: string,
      args?: {
        url?: string;
        name?: string;
        data?: string;
        method?: string;
        params?: { command?: string };
      },
    ) => {
      if (workspaceStatus && command === "remote_request") {
        if (args?.method === "environment.describe")
          return { capabilities: ["workspaces.managed.v1", "sessions.desktopLive"] };
        if (args?.method === "projects.list") return [{ id: "project", cwd: "/fixture" }];
        if (args?.method === "sessions.list") return [];
        if (args?.method === "workspaces.list") {
          if (document.documentElement.hasAttribute("data-fixture-workspace-read")) return [];
          document.documentElement.setAttribute("data-fixture-workspace-read", "");
          await new Promise<void>((resolve) => {
            window.addEventListener("fixture-workspace-read-failed", () => resolve(), {
              once: true,
            });
          });
          throw new Error("Workspace lookup failed in fixture");
        }
      }
      if (
        (ownerStopped || credits) &&
        command === "remote_request" &&
        args?.method === "workspace.run" &&
        args.params?.command === "session_checkpoint_status"
      )
        return { files: [] };
      const host = answerLocalHost(command, args);
      if (host !== undefined) return host;
      if (params.has("clipboardRoundTrip") && command === "write_attachment") {
        document.documentElement.dataset.clipboardImageBytes = String(
          atob(args?.data ?? "").length,
        );
        return `/fixture/attachments/${args?.name}`;
      }
      if (params.has("inlineExamples")) {
        if (command === "plugin:opener|open_url") {
          document.documentElement.dataset.composerOpenedUrl = args?.url;
          return null;
        }
        if (command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
        if (command === "list_skills")
          return exampleSkills.map((name) => ({
            name,
            description:
              params.get("inlineExamples") === "skill-panels" && name === "ui-ux-pro-max"
                ? "UI/UX guidance for web and mobile. Reviews layouts, typography, color palettes, spacing, accessibility and interaction states. Covers dashboards, landing pages, forms, navigation and mobile flows. Suggests component patterns for React, Vue, Svelte, SwiftUI and React Native, with examples for common controls and data visualizations."
                : "Design review",
            path: `/fixture/.claude/skills/${name}/SKILL.md`,
            scope: "project",
            source: "claude",
          }));
        if (command === "list_project_files")
          return [
            {
              name: "PreviewTunnel.ts",
              path: "/fixture/src/PreviewTunnel.ts",
              relative: "src/PreviewTunnel.ts",
            },
          ];
        if (command === "list_claude_commands") return [];
      }
      if (command === "git_branches" && params.has("branch-loading")) return new Promise(() => {});
      if (command === "git_branches" && params.has("workspaceChips"))
        return {
          current: "main",
          detached: false,
          branches: [{ name: "main", current: true, remote: null }],
        };
      if (command === "canonical_store_session_guard_ready") return false;
      if (command === "canonical_store_list") return { entries: [], revision: 0 };
      if (command === "session_list_drafts") return [];
      if (command === "session_checkpoint_status") return { files: [] };
      if (command === "notes_list" || command === "notes_list_summaries") return [];
      if (command === "plugin:event|listen") return 1;
      return null;
    },
    transformCallback: () => 0,
    unregisterCallback: () => {},
    convertFileSrc: (path: string) => path,
  },
});
void Promise.all([languageReady, hydrateComposerDrafts()]).then(() => {
  seedComposer();
  if (params.has("notes")) setNotesPanelOpen(true);
  return createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {params.has("context-sections") ? (
        <main className="p-8">
          <ContextMeter
            usage={{ used: 184000, window: 1000000 }}
            sessionUsage={{
              costUsd: 1.8,
              apiMs: 290000,
              lastProcessCostUsd: 1.8,
              lastProcessApiMs: 290000,
            }}
            contextBlocks={[
              {
                id: "context-turn",
                role: "user",
                text: "Review context usage",
                durationMs: 4000,
                turnMetrics: { outputTokens: 280 },
              },
              {
                id: "context-agent",
                role: "tool",
                text: "Agent",
                tool: {
                  callId: "context-agent",
                  kind: "agent",
                  status: "completed",
                  agentContext: { used: 12000 },
                },
                agentRun: { name: "Review", steps: [] },
              },
            ]}
            onCompact={() => {}}
          />
        </main>
      ) : (
        <Fixture />
      )}
    </QueryClientProvider>,
  );
});
