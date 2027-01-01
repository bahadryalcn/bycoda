// One page that shows every transcript state in the real SessionPane, for visual audits.
// Query: bg=image|none, opacity=0.05..0.65 (chat background session opacity), blur=0..40,
// theme=dark|light, density=compact|comfortable|touch, userOpacity, assistantOpacity (0..100),
// queue=0 hides the host-wait notice, question=0 hides the question form, jump=0 hides Jump to latest.
// Reading surface (k12 §5.1/§4.2): surface=reply|column|off, surfaceOpacity (0..100; assistantOpacity
// is its alias), surfaceBlur (px), bodyInk (80..100), chromeInk (50..100), contrast=75|100|150,
// cards=inset|outline|solid, actions=always|hover. scene=interleaved shows the interleaved turns
// instead of the default ones; streaming=1 makes the last block a streaming reply of a busy session.
// scene=branch makes a new chat from a reply and opens it: result=ok|wait|fail|uncertain, and
// approval=open leaves an approval of the first turn open.
// scene=link-actions shows a full setup conversation with links and copyable values.
// scene=files extends the setup conversation with playable media and file availability examples.
// scene=attachments sends 1, 2, 3, 4, 5 and 8 images, then 2 and 6 files, and runs five subagents.
// Add agents=1 to show a live turn with active, completed and exceptional subagent states.
// scene=follow-up shows replies the Host woke with subagent notices: one hidden behind its card,
// one with folded work, one visible. They continue the reply above; the next prompt does not.
// scene=started shows a session another session started, which then wrote to it once more.
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { SessionPane, type SessionPaneProps } from "../../../src/features/sessions/ui/SessionPane";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { ChatIntegrationOpenContext } from "../../../src/features/sessions/ui/ChatIntegrationOpenContext";
import { FilePane } from "../../../src/features/files/ui/FilePane";
import { LocalSessionReferenceProvider } from "../../../src/features/sessions/ui/LocalSessionReferenceContext";
import {
  closeLeaf,
  newTab,
  newIntegrationTab,
  openEditorTab,
} from "../../../src/features/workspace/model/layout";
import { surfaceAttributes } from "../../../src/shared/ui/Surface";
import {
  buildMessageLink,
  type ChatIntegrationTarget,
} from "../../../src/shared/model/integrationLinks";
import { branchBlockedReason } from "../../../src/features/sessions/model/conversationBranch";
import type { OriginPlace } from "../../../src/features/sessions/model/originPlace";
import { newSession, type Block, type Session } from "../../../src/features/sessions/model/session";
import { registerRemoteSessionActions } from "../../../src/features/connections/model/remoteSessionActions";
import { useBranchSession } from "../../../src/app/workspace/sessions/useBranchSession";
import { Toast, ToastRegion } from "../../../src/shared/ui/ToastRegion";
import { Badge } from "../../../src/shared/ui/Badge";
import { BrandMark } from "../../../src/shared/ui/BrandMark";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import {
  setSessions,
  useSessionsSelector,
} from "../../../src/features/sessions/model/sessionsStore";
import { languageReady } from "../../../src/shared/i18n";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { saveCrewSceneEnabled } from "../../../src/features/settings/model/settings";
import { saveDecorativeMotionEnabled } from "../../../src/features/settings/model/decorativeMotion";
import {
  applyAppearancePreferences,
  normalizeAppearancePreferences,
} from "../../../src/features/settings/model/appearancePreferences";
import "../../../src/styles/index.css";

const q = new URLSearchParams(location.search);
const scene = q.get("scene");
const filesScene = scene === "files";
const showAgentStates = filesScene && q.get("agents") === "1";
const setupConversation = scene === "link-actions" || filesScene || scene === "prompt-layout";
const exportsFolder = "/fixture/exports";
const fixtureMedia = new Map([
  [`${exportsFolder}/arayuz.png`, "/brand/bycoda/x-header-v1.png"],
  [`${exportsFolder}/kurulum.mp4`, new URL("./fixtures/file-preview.mp4", import.meta.url).href],
  [`${exportsFolder}/tamamlandi.wav`, "/sounds/bycoda-v2/complete.wav"],
]);
const fixtureFiles = new Set([
  ...fixtureMedia.keys(),
  "/fixture/docs/webhook-runbook.md",
  ...["rapor.pdf", "ozet.docx", "kurulum.html", "ornek.ts", "ayarlar.json", "paket.zip"].map(
    (name) => `${exportsFolder}/${name}`,
  ),
]);
const githubIssueUrl = "https://github.com/acme/studio/issues/1463";
const jiraIssueUrl = "https://acme.atlassian.net/browse/DESK-211";
const slackUrl = "https://studio.slack.com/archives/C12345678/p1732930200010000";
const mailAccount = {
  provider: "email" as const,
  label: "Studio mail",
  connected: true,
  id: "98271171-e86e-4bb6-b92a-de2807bf97b3",
  identity: "studio@example.test",
  config: {},
  createdAt: 1,
  updatedAt: 42,
};
const mailReference = buildMessageLink({
  source: "message",
  provider: "email",
  accountId: mailAccount.id,
  revision: 42,
  threadId: "e:77279f1eb1ff0976b766d133fea27381",
});
if (setupConversation || scene === "work-items") {
  mockWindows("fixture");
  Object.assign(window, { isTauri: true });
  saveCrewSceneEnabled(false);
}
if (showAgentStates) saveDecorativeMotionEnabled(true);
const num = (key: string, fallback: number) => {
  const value = Number(q.get(key));
  return q.has(key) && Number.isFinite(value) ? value : fallback;
};

mockIPC(
  (command, args) => {
    if (showAgentStates) {
      if (command === "plugin:window|is_visible" || command === "plugin:window|is_focused")
        return true;
      if (
        command === "plugin:window|is_minimized" ||
        command === "plugin:window|is_maximized" ||
        command === "plugin:window|is_fullscreen"
      )
        return false;
    }
    if (filesScene) {
      if (command === "stat_files") {
        return (args.paths as string[]).map((path) => ({
          path,
          mtimeMs: fixtureFiles.has(path) ? 1 : null,
          isDir: path.replace(/\/$/, "") === exportsFolder,
        }));
      }
      if (command === "prepare_local_file") {
        const path = String(args.path);
        if (fixtureMedia.has(path)) return path;
        throw new Error("Not a file");
      }
      if (command === "read_binary_file") {
        const source = fixtureMedia.get(String(args.path));
        if (source) return fetch(source).then((response) => response.arrayBuffer());
      }
    }
    if ((setupConversation || scene === "work-items") && command === "plugin:opener|open_url") {
      document.documentElement.dataset.fixtureOpenedUrl = String(args.url);
      return null;
    }
    if (scene === "work-items") {
      if (command === "messaging_list_accounts") return [mailAccount];
      if (command === "messaging_thread_messages") {
        const root = document.documentElement;
        root.dataset.fixtureMailRead = String(args.accountRevision);
        if (args.accountId !== mailAccount.id || args.accountRevision !== 42) {
          throw new Error("Wrong account revision");
        }
        return {
          messages: [
            {
              id: "m:123",
              threadId: args.threadId,
              author: "Ada",
              body: "The review checklist is ready for tomorrow.",
              at: Date.parse("2026-12-01T10:30:00Z"),
              outbound: false,
              attachments: [],
            },
          ],
        };
      }
      const metadata = {
        labels: [],
        assignees: [],
        updatedAt: "2026-12-01T10:30:00Z",
        draft: false,
      };
      if (command === "git_github_work_item")
        return {
          ...metadata,
          kind: "issue",
          number: 1463,
          repo: "acme/studio",
          state: "open",
          title: "Keep project history visible while reviewing a task",
          url: githubIssueUrl,
          labels: [{ name: "enhancement", color: "A2EEEF" }],
        };
      if (command === "git_github_work_item_details")
        return {
          body: "Keep the **project history** visible while reading the selected work item.\n\n- Display the provider and reference in the header.\n- Keep a link to the original discussion.",
          author: "ada",
        };
      if (command === "jira_list_issues")
        return [
          {
            ...metadata,
            id: "10211",
            identifier: "DESK-211",
            number: 211,
            repo: "DESK",
            teamId: "100",
            teamName: "Desktop",
            state: "In Progress",
            stateType: "indeterminate",
            title: "Review workspace details beside the conversation",
            url: jiraIssueUrl,
          },
        ];
      if (command === "jira_issue_details")
        return {
          body: "Review the **workspace details** directly from the chat.\n\n- Keep the conversation in view.\n- Preserve the link back to Jira.",
          author: "Ada",
        };
      if (command === "git_github_work_item_thread" || command === "jira_issue_thread")
        return {
          comments: [],
          commits: [],
          truncated: false,
          reviewDecision: "",
          baseRefName: "",
          headRefName: "",
        };
    }
    if (setupConversation && command === "local_host_connect")
      return {
        id: "fixture",
        environmentId: "fixture-env",
        name: "Fixture",
        endpoint: "http://127.0.0.1:1",
        localHost: true,
      };
    if (setupConversation && command === "remote_request") {
      if (args.method === "environment.describe") return { capabilities: ["sessions.desktopLive"] };
      if (args.method === "projects.list")
        return [{ id: "fixture", cwd: "/fixture", name: "Fixture" }];
      if (
        args.method === "workspace.run" &&
        (args.params as { command?: string } | undefined)?.command === "session_checkpoint_status"
      )
        return { files: [] };
    }
    if (command === "session_checkpoint_status")
      return {
        files: [
          ["src/features/sessions/ui/AgentTranscript.tsx", 42, 11],
          ["src/styles/bycoda.css", 8, 3],
          ["scripts/setup-production.sh", 19, 0],
        ].map(([relative, additions, deletions]) => ({
          path: `/fixture/${relative}`,
          relative,
          status: "modified",
          additions,
          deletions,
          exact: true,
          undoable: true,
        })),
      };
    if (command.startsWith("plugin:event|")) return null;
    return [];
  },
  { shouldMockEvents: true },
);

if (filesScene) {
  const tauri = window as unknown as {
    __TAURI_INTERNALS__: { convertFileSrc: (path: string) => string };
  };
  tauri.__TAURI_INTERNALS__.convertFileSrc = (path) => fixtureMedia.get(path) ?? "";
}

// Appearance applied the way the app does at boot, from the query.
applyThemePreference(q.get("theme") === "light" ? "light" : "dark");
applyAppearancePreferences(
  normalizeAppearancePreferences({
    controlDensity: (q.get("density") as "compact" | "comfortable" | "touch") ?? "compact",
    ...(q.has("userOpacity") ? { userMessageOpacity: num("userOpacity", 42) } : {}),
    ...(q.has("assistantOpacity") ? { assistantMessageOpacity: num("assistantOpacity", 26) } : {}),
    ...(q.has("contrast") ? { contrast: num("contrast", 100) } : {}),
  }),
);
const root = document.documentElement;
// Reading-surface parameters (k12 §5.1 attribute names). Written after the preferences above so
// they win; `surfaceOpacity` falls back to the older `assistantOpacity` alias.
const surfaceValue = (key: string) => (q.has(key) ? q.get(key)! : null);
const transcriptSurface = surfaceValue("surface");
if (transcriptSurface === "reply" || transcriptSurface === "column" || transcriptSurface === "off")
  root.setAttribute("data-transcript-surface", transcriptSurface);
const transcriptCards = surfaceValue("cards");
if (transcriptCards === "inset" || transcriptCards === "outline" || transcriptCards === "solid")
  root.setAttribute("data-transcript-cards", transcriptCards);
const transcriptActions = surfaceValue("actions");
if (transcriptActions === "always" || transcriptActions === "hover")
  root.setAttribute("data-transcript-actions", transcriptActions);
if (q.has("surfaceOpacity") || q.has("assistantOpacity"))
  root.style.setProperty(
    "--appearance-transcript-surface-opacity",
    `${q.has("surfaceOpacity") ? num("surfaceOpacity", 45) : num("assistantOpacity", 26)}%`,
  );
if (q.has("surfaceBlur"))
  root.style.setProperty("--appearance-transcript-surface-blur", `${num("surfaceBlur", 0)}px`);
if (q.has("bodyInk"))
  root.style.setProperty("--appearance-transcript-body-ink", `${num("bodyInk", 92)}%`);
if (q.has("chromeInk"))
  root.style.setProperty("--appearance-transcript-chrome-ink", `${num("chromeInk", 76)}%`);
if (q.get("bg") === "image") {
  // A dark, patterned wallpaper like the owner's: deep indigo ground, soft glows, a fine lattice.
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1200" viewBox="0 0 1600 1200">
<defs>
<radialGradient id="a" cx="22%" cy="18%" r="70%"><stop offset="0" stop-color="#6a3fd1"/><stop offset="1" stop-color="#0b0a1f"/></radialGradient>
<radialGradient id="b" cx="85%" cy="80%" r="55%"><stop offset="0" stop-color="#1fb5a6" stop-opacity=".85"/><stop offset="1" stop-color="#1fb5a6" stop-opacity="0"/></radialGradient>
<pattern id="p" width="48" height="48" patternUnits="userSpaceOnUse"><path d="M0 24h48M24 0v48" stroke="#ffffff" stroke-opacity=".22" stroke-width="1.2"/><circle cx="24" cy="24" r="3" fill="#ffd36e" fill-opacity=".6"/></pattern>
</defs>
<rect width="1600" height="1200" fill="url(#a)"/><rect width="1600" height="1200" fill="url(#b)"/><rect width="1600" height="1200" fill="url(#p)"/>
<g fill="none" stroke="#ff7ab6" stroke-opacity=".5" stroke-width="3"><circle cx="400" cy="300" r="180"/><circle cx="1200" cy="800" r="260"/><path d="M0 900C400 700 800 1100 1600 600"/></g></svg>`;
  root.style.setProperty(
    "--chat-background-image",
    `url("data:image/svg+xml,${encodeURIComponent(svg)}")`,
  );
  root.classList.add("has-chat-background", "chat-background-effect-ready");
  root.style.setProperty("--chat-background-session-opacity", String(num("opacity", 0.24)));
  root.style.setProperty("--chat-background-empty-opacity", String(num("opacity", 0.24)));
  const blur = num("blur", 0);
  root.style.setProperty("--chat-background-blur", `${blur}px`);
  root.classList.toggle("chat-background-blurred", blur > 0);
}

const unavailable = async () => {
  throw new Error("No live provider in the scenario fixture");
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
const modelId = "claude:opus-5-5";
setHarnessModels("claude", [
  { id: modelId, nativeId: "opus-5-5", harness: "claude", name: "Opus 5.5" },
]);
const modelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};

const sessionId = "scenario-session";
const now = Date.now();
const minutes = (n: number) => n * 60_000;
const turnModel = { harness: "claude" as const, id: modelId, name: "Opus 5.5" };

const shell = (
  id: string,
  text: string,
  status: string,
  detail?: string,
  output?: string,
): Block => ({
  id,
  role: "tool",
  text,
  tool: { kind: "shell", status, ...(detail ? { detail } : {}), ...(output ? { output } : {}) },
});

const readStep = (index: number) => ({
  id: `step-${index}`,
  kind: "tool" as const,
  text: `Read src/features/sessions/ui/file-${index}.tsx`,
  toolKind: "read",
  status: index === 6 || index === 11 ? "failed" : "completed",
  ...(index === 6 || index === 11 ? { detail: "File not found" } : {}),
});

const delegate = (index: number): Block => ({
  id: `delegate-${index}`,
  role: "tool",
  text: "bycoda-conversation:conversation_agents_delegate",
  tool: {
    kind: "other",
    title: "bycoda-conversation:conversation_agents_delegate",
    status: "completed",
    detail: JSON.stringify({ runId: `run-${index}`, sessionId: `scenario-child-${index}` }),
  },
});

const longReply = [
  "I traced the flicker to the transcript row cache. The surface is painted **per paragraph**, so every block gets its own backdrop, and the gaps between them show the wallpaper.",
  "## What changed",
  "The fix has three parts:\n\n1. Paint the surface once per reply.\n2. Keep the text tokens on the `--ui-text-*` ladder.\n3. Move the hover target to the whole card.",
  "- Rows keep their rhythm in `AgentTranscript.tsx`\n- Chips such as `setup-production.sh` keep their own fill\n- Actions fade in on hover and focus",
  "### Results\n\n| Surface | Before | After |\n| --- | --- | --- |\n| Reply paragraphs | 7 boxes | 1 surface |\n| Header strip | own fill | none |\n| Date row | sometimes | always |",
  'Run the script from `scripts/setup-production.sh`, or read [the contract](https://example.com/docs/contract) first.\n\n```ts\nexport function surfaceFor(block: Block) {\n  return block.role === "assistant" ? "assistant" : "user";\n}\n```',
].join("\n\n");

const blocks: Block[] = [
  // Turn 1: stopped user message with an attached image, then a short reply.
  {
    id: "u1",
    role: "user",
    text: "[image1] Why does the reply background flicker in this screenshot?",
    startedAt: now - minutes(55),
    durationMs: 12_000,
    turnModel,
    turnOutcome: "stopped",
    attachments: [
      {
        id: "shot",
        name: "screenshot.png",
        kind: "image",
        mimeType: "image/png",
        size: 42,
        previewUrl: "/brand/bycoda/icon-512.png",
      },
    ],
  },
  { id: "a1", role: "assistant", text: "Looking at it now." },
  // Turn 2: closed work header with one command, one failed command, one stopped command.
  {
    id: "u2",
    role: "user",
    text: "Run the production setup and check the outcome.",
    startedAt: now - minutes(40),
    durationMs: 41_000,
    turnModel,
  },
  shell("c1", "bash scripts/setup-production.sh", "completed", "Setup finished.", "ok: 14 steps"),
  shell("c2", "pnpm test --workspace", "failed", "Exit code 1: 2 tests failed", "FAIL a.test.ts"),
  shell("c3", "pnpm dev", "stopped", "Stopped by you."),
  {
    id: "a2",
    role: "assistant",
    text: "The setup script ran; the workspace tests report two failures and the dev server was stopped.",
  },
  // Turn 3: long answer with delegated work and native subagents.
  {
    id: "u3",
    role: "user",
    text: "Audit the three suites in parallel and fix the transcript surfaces. Use `setup-production.sh` as the reference.",
    startedAt: now - minutes(25),
    durationMs: minutes(6) + 21_000,
    turnModel,
  },
  { id: "think", role: "reasoning", text: "Planning the audit across three suites." },
  shell("c4", 'rg -n "chat-message-surface" src/styles', "completed", undefined, "bycoda.css:232"),
  shell("c5", "git status --short", "completed", undefined, " M src/styles/bycoda.css"),
  delegate(1),
  delegate(2),
  {
    id: "native-agent",
    role: "tool",
    text: "Review changes",
    tool: { callId: "spawn-1", kind: "agent", status: "completed" },
    agentRun: {
      name: "Correctness review",
      model: "claude:sonnet-5-5",
      prompt: "Review the requested changes",
      startedAt: now - minutes(20),
      endedAt: now - minutes(14),
      steps: Array.from({ length: 23 }, (_, index) => readStep(index)),
    },
  },
  {
    id: "native-agent-running",
    role: "tool",
    text: "Visual audit",
    tool: { callId: "spawn-2", kind: "agent", status: "in_progress" },
    agentRun: {
      name: "Visual audit",
      model: "claude:sonnet-5-5",
      prompt: "Capture every transcript state",
      startedAt: now - minutes(3),
      steps: Array.from({ length: 5 }, (_, index) => readStep(index + 30)),
    },
  },
  { id: "a3", role: "assistant", text: longReply },
  {
    id: "h1",
    role: "handoff",
    text: "Handoff",
    handoff: { from: "claude", to: "codex", status: "ready" },
  },
  // Turn 4: the host-wait status notice, then a plain reply.
  ...(q.get("queue") === "0"
    ? []
    : [
        {
          id: "wait",
          role: "system" as const,
          text: "Waiting for the bycoda Host to coordinate the queued messages. They send as soon as it answers.",
        },
      ]),
  {
    id: "a4",
    role: "assistant",
    text: "Today the answer is done. This short reply ends the scenario with the action row below it.",
  },
];

// scene=interleaved: turns whose replies are broken by commands, interjections, subagents and file
// changes, plus the row states k12 §6.1 lists. The default scene above is unchanged.
const interleavedBlocks: Block[] = [
  {
    id: "iu1",
    role: "user",
    text: "Fix the flicker and show me every state of the reading surface.",
    startedAt: now - minutes(9),
    durationMs: minutes(8),
    turnModel,
  },
  { id: "ia1", role: "assistant", text: "I will check the setup first, then the suites." },
  shell("ic1", "bun run check", "completed", undefined, "ok: 14 steps"),
  shell("ic2", "git diff --stat", "completed"),
  { id: "ia2", role: "assistant", text: "The checks pass, but one row still paints its own fill." },
  {
    id: "ij1",
    role: "system",
    text: "Keep the Copy action reachable on every reply.",
    interjection: { customType: "advisor", severity: "blocker" },
  },
  { id: "ithink", role: "reasoning", text: "Comparing the paragraph surface with the column." },
  {
    id: "iread-done",
    role: "tool",
    text: "Read src/styles/transcript-surface.css",
    tool: { kind: "read", status: "completed", detail: "42 lines" },
  },
  {
    id: "iread-open",
    role: "tool",
    text: "Read src/styles/index.css",
    tool: { kind: "read", status: "completed" },
  },
  shell("ibycoda", "bycoda conversation agents list", "completed", "2 agents"),
  { id: "ia3", role: "assistant", text: "Two agents are idle; I will hand the audit to them." },
  {
    id: "iagent-empty",
    role: "tool",
    text: "Check contrast",
    tool: { callId: "spawn-3", kind: "agent", status: "in_progress" },
    agentRun: {
      name: "Contrast check",
      model: "claude:sonnet-5-5",
      startedAt: now - minutes(2),
      steps: [],
    },
  },
  {
    id: "iagent-steps",
    role: "tool",
    text: "Measure reply bodies",
    tool: { callId: "spawn-4", kind: "agent", status: "completed" },
    agentRun: {
      name: "Measure reply bodies",
      model: "claude:sonnet-5-5",
      prompt: "Measure the reply body ink at 80 and 100",
      startedAt: now - minutes(6),
      endedAt: now - minutes(5),
      steps: Array.from({ length: 3 }, (_, index) => readStep(index + 40)),
    },
  },
  { id: "ia4", role: "assistant", text: "Both reports are in; the body ink holds at 92." },
  {
    id: "ifile",
    role: "tool",
    text: "Edit src/styles/bycoda.css",
    tool: { kind: "edit", status: "completed" },
  },
  { id: "ia5", role: "assistant", text: longReply },
  // Work only: a turn whose reply is a single command and a read, with no text.
  { id: "iu2", role: "user", text: "Only run the check.", startedAt: now - minutes(5), turnModel },
  shell("iw1", "pnpm check:changed", "completed", "ok"),
  {
    id: "iread-plain",
    role: "tool",
    text: "Read src/features/sessions/ui/AgentTranscript.tsx",
    tool: { kind: "read", status: "completed" },
  },
  // No reply: the user turn ends without any assistant block.
  { id: "iu3", role: "user", text: "Stop here.", startedAt: now - minutes(4), turnModel },
  {
    id: "istatus",
    role: "system",
    text: "Checking the Host queue.",
    statusKey: "scenario-status",
    statusRunningSince: now - minutes(2),
  },
  { id: "iu4", role: "user", text: "Keep going.", startedAt: now - minutes(1), turnModel },
  { id: "ia6", role: "assistant", text: "Writing the final summary." },
];

const child = (index: number, title: string, patch: Partial<Session>, tools: Block[]): Session => ({
  ...newSession("claude", "/fixture"),
  id: `scenario-child-${index}`,
  title,
  model: "claude:sonnet-5-5",
  modelSettings: {
    delegationParent: JSON.stringify({
      parentSessionId: sessionId,
      runId: `run-${index}`,
      kind: "subagent",
      model: "claude:sonnet-5-5",
      startedAt: now - minutes(24) + index * 1000,
    }),
  },
  blocks: [
    {
      id: `brief-${index}`,
      role: "user",
      text: `Task:\n${title}`,
      startedAt: now - minutes(24) + index * 1000,
    },
    ...tools,
    { id: `said-${index}`, role: "assistant", text: `${title}: report ready.` },
  ],
  ...patch,
});

// streaming=1 marks the last block as the streaming reply of a busy session.
const streaming = q.get("streaming") === "1";
// scene=switch shows two provider switches, then the model switch row: one switch, an account swap,
// effort, several hops.
const switchStep = (
  model: string,
  accountId: string | undefined,
  labels: Record<string, string>,
  extra = {},
) => ({
  harness: "claude" as const,
  model,
  ...(accountId ? { accountId, account: labels[accountId] } : {}),
  at: now,
  ...extra,
});
if (q.get("scene") === "switch") {
  localStorage.setItem(
    "bycoda.providerAccounts.v2",
    JSON.stringify({
      claude: [
        { id: "default", label: "Personal", isDefault: true },
        { id: "a2", label: "Work", color: "blue" },
        { id: "a3", label: "Team", color: "green" },
      ],
    }),
  );
}
const labels = { default: "Personal", a2: "Work", a3: "Team" };
const switchBlocks: Block[] = [
  { id: "sp1", role: "user", text: "Start with Claude Code.", turnModel },
  { id: "sp2", role: "assistant", text: "Started." },
  {
    id: "sh1",
    role: "handoff",
    text: "Handoff",
    handoff: { from: "claude", to: "codex", status: "ready" },
  },
  {
    id: "sp3",
    role: "user",
    text: "Go on with Codex.",
    // Sent before the model list loaded, so only the raw id was recorded.
    turnModel: { harness: "codex", id: "codex:gpt-6.1-sol", name: "gpt-6.1-sol" },
  },
  { id: "sp4", role: "assistant", text: "Continued." },
  {
    id: "sh2",
    role: "handoff",
    text: "Handoff",
    handoff: { from: "codex", to: "claude", status: "ready" },
  },
  { id: "su", role: "user", text: "Switch models between turns.", turnModel },
  { id: "sa", role: "assistant", text: "Here is a reply before the first switch." },
  {
    id: "sw1",
    role: "system",
    text: "Continuing with Claude Code · Opus 5.5",
    modelSwitch: {
      steps: [
        switchStep("Sonnet 5.5", "default", labels),
        switchStep("Opus 5.5", "a2", labels, { effort: "High" }),
      ],
    },
  },
  { id: "su2", role: "user", text: "And again with another account." },
  { id: "sa2", role: "assistant", text: "Same model, another account." },
  {
    id: "sw2",
    role: "system",
    text: "Continuing with Claude Code · Opus 5.5",
    modelSwitch: {
      steps: [switchStep("Opus 5.5", "a2", labels), switchStep("Opus 5.5", "a3", labels)],
    },
  },
  { id: "su3", role: "user", text: "Now several hops in a row." },
  { id: "sa3", role: "assistant", text: "Done." },
  {
    id: "sw3",
    role: "system",
    text: "Continuing with Claude Code · Opus 5.5",
    modelSwitch: {
      steps: [
        { harness: "codex", model: "6.2 Astra", at: now },
        { harness: "codex", model: "6.2 Sol", at: now },
        switchStep("Opus 5.5", "a2", labels),
      ],
    },
  },
  { id: "su4", role: "user", text: "An old row recorded without an account id." },
  { id: "sa4", role: "assistant", text: "Fine." },
  {
    id: "sw4",
    role: "system",
    text: "Continuing",
    modelSwitch: {
      steps: [
        { harness: "claude", account: "Personal", model: "Opus 5.5", at: now },
        { harness: "claude", account: "Work", model: "Sonnet 5.5", at: now },
      ],
    },
  },
];
// scene=live-work: a live turn whose group holds a finished search and a running command.
const liveWorkBlocks: Block[] = [
  { id: "lw-user", role: "user", text: "Run the affected tests.", startedAt: now - minutes(1) },
  { id: "lw-said", role: "assistant", text: "Tests passed. Running the other affected tests." },
  {
    id: "lw-find",
    role: "tool",
    text: "Find FileEditor|MarkdownViewShell",
    tool: {
      kind: "search",
      status: "completed",
      preview: { kind: "search", query: "FileEditor|MarkdownViewShell" },
    },
  },
  shell(
    "lw-run",
    "bykit run -- pnpm vitest run src/features/files src/features/sessions/ui",
    "in_progress",
  ),
];

const linkActionBlocks: Block[] = [
  {
    id: "links-user-1",
    role: "user",
    text: "Resend webhook kurulumu için adresi, olayları ve ayar adlarını yazar mısın?",
    startedAt: now - minutes(3),
    durationMs: 7000,
    turnModel,
  },
  {
    id: "links-reply-1",
    role: "assistant",
    text: [
      "## Webhook kurulumu",
      "1. Örnek [Webhook ayarları](https://example.com/dashboard/webhooks) sayfasını aç.",
      "2. Adresi gir: `https://example.com/resend/webhook?mode=test&source=chat`",
      "3. Olayları seç: `email.bounced` ve `email.complained`.",
      "4. Demo adresini `demo.example.com` ve IP değerini `192.0.2.10` olarak doğrula.",
      "",
      "| Bycoda ayarı | Değerin kaynağı |",
      "| --- | --- |",
      "| `RESEND_API_KEY` | Hesabında oluşturduğun API anahtarı |",
      "| `RESEND_WEBHOOK_SECRET` | Webhook oluşturulduğunda gösterilen imza anahtarı |",
      "",
      "`re_…` ve `whsec_…` örnek öneklerdir. Anahtar değerlerini doğrudan Secrets alanına gir.",
    ].join("\n"),
  },
  {
    id: "links-user-2",
    role: "user",
    text: "`email.bounced` için örnek test gövdesi de verir misin?",
    startedAt: now - minutes(1),
    durationMs: 4000,
    turnModel,
  },
  {
    id: "links-reply-2",
    role: "assistant",
    text: [
      "## Örnek olay gövdesi",
      "```json",
      '{ "type": "email.bounced", "data": { "email_id": "demo-123" } }',
      "```",
      "",
      "Kurulum notu: `docs/webhook-runbook.md` · https://example.com/docs/webhooks",
    ].join("\n"),
  },
];

const fileBlocks: Block[] = [
  {
    id: "media-user",
    role: "user",
    text: "Kurulum görselini, videoyu ve tamamlanma sesini burada açar mısın?",
    turnModel,
  },
  {
    id: "media-reply",
    role: "assistant",
    text: [
      `Dosyalar \`${exportsFolder}/\` klasöründe.`,
      "`arayuz.png`",
      "[Kurulum videosu](kurulum.mp4)",
      "`tamamlandi.wav`",
      "`eski-arayuz.png` · `eski-kurulum.mp4` · `eski-ses.wav`",
    ].join("\n\n"),
  },
  {
    id: "files-user",
    role: "user",
    text: "Belgeler, kod ve arşiv hangi dosyalarda?",
    turnModel,
  },
  {
    id: "files-reply",
    role: "assistant",
    text: [
      `Paket \`${exportsFolder}/\` klasöründe.`,
      "",
      "| Biçim | Mevcut | Eksik |",
      "| --- | --- | --- |",
      "| PDF | `rapor.pdf` | `eski-rapor.pdf` |",
      "| Word | [ozet.docx](ozet.docx) | [taslak.docx](taslak.docx) |",
      "| HTML | `kurulum.html` | `eski-kurulum.html` |",
      "| Kod | `ornek.ts` | `onceki.ts` |",
      "| Veri | `ayarlar.json` | `eski-ayarlar.json` |",
      "| Arşiv | `paket.zip` | `eski-paket.zip` |",
    ].join("\n"),
  },
];

function previewRun(id: string, name: string, status: string, detail?: string): Block {
  return {
    id,
    role: "tool",
    text: name,
    tool: { callId: id, kind: "agent", status, detail },
    agentRun: {
      name,
      model: "claude:sonnet-5-5",
      startedAt: now - 74_000,
      endedAt: status === "in_progress" ? undefined : now - 4_000,
      steps: [readStep(1), readStep(2)],
    },
  };
}

const agentStateBlocks: Block[] = [
  { id: "agent-states-user", role: "user", text: "Kurulum kontrolleri ne durumda?", turnModel },
  {
    id: "agent-states-reply",
    role: "assistant",
    text: "Kurulum işlerini ayrı ayrı kontrol ediyorum.",
  },
  previewRun("preview-running", "Demo seed yolunu doğrula", "in_progress"),
  previewRun("preview-done", "Örnek veriyi hazırla", "completed"),
  delegate(3),
  previewRun("preview-failed", "Yayın hedefini denetle", "failed", "Test sunucusu yanıt vermedi."),
  previewRun("preview-stopped", "Önceki derlemeyi izle", "stopped"),
  previewRun("preview-interrupted", "Önceki bağlantıyı denetle", "interrupted"),
  previewRun("preview-report", "Kurulum notunu kaydet", "completed"),
];

const inlineCodeMarkdown = [
  "Önce`pnpm test`sonra normal paragraf.",
  "**`pnpm audit` ve `pnpm audit --prod` bilinen açık bildirmedi.**",
  "*Önce `pnpm lint` sonra italik metin.*",
  "### Önce `pnpm build` sonra başlık",
  "- Önce `pnpm run` sonra liste",
  "[Önce `pnpm link` sonra bağlantı](https://example.com)",
  "> Önce `pnpm why` sonra alıntı",
  "| İşlem |\n| --- |\n| Önce `pnpm list` sonra tablo |",
].join("\n\n");
const inlineCodeBlocks: Block[] = [
  { id: "inline-code-user", role: "user", text: inlineCodeMarkdown },
  { id: "inline-code-assistant", role: "assistant", text: inlineCodeMarkdown },
];

/** A picture with its own shape and colour, so a crop, a gap or a wrong order shows at once. */
const pictureUrl = (index: number, width: number, height: number) =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="hsl(${index * 47} 45% 45%)"/><text x="50%" y="55%" font-size="${height / 3}" text-anchor="middle" fill="white">${index + 1}</text></svg>`,
  )}`;
const sentPictures = (count: number) =>
  Array.from({ length: count }, (_, index) => {
    const [width, height] = index % 3 === 1 ? [600, 900] : [1200, 750];
    return {
      id: `picture-${count}-${index}`,
      name: `picture-${index + 1}.png`,
      kind: "image" as const,
      mimeType: "image/png",
      size: 48_000,
      width,
      height,
      previewUrl: pictureUrl(index, width, height),
    };
  });
const sentFiles = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    id: `file-${count}-${index}`,
    name: ["report.pdf", "notes-from-the-weekly-planning-call.md", "budget.xlsx"][index % 3]!,
    path: `/fixture/${count}/${index}`,
    kind: "file" as const,
    mimeType: "application/octet-stream",
    size: 120_000 * (index + 1),
  }));
const attachmentBlocks: Block[] = [
  ...[
    { id: "images-1", attachments: sentPictures(1) },
    { id: "images-2", attachments: sentPictures(2) },
    { id: "images-3", attachments: sentPictures(3) },
    { id: "images-4", attachments: sentPictures(4) },
    { id: "images-5", attachments: sentPictures(5) },
    { id: "images-8", attachments: sentPictures(8) },
    { id: "files-2", attachments: sentFiles(2) },
    { id: "files-6", attachments: [...sentPictures(2), ...sentFiles(6)] },
  ].flatMap(({ id, attachments }): Block[] => [
    { id, role: "user", text: `Look at ${id}.`, startedAt: now, durationMs: 4000, attachments },
    { id: `${id}-reply`, role: "assistant", text: "Read." },
  ]),
  { id: "agents-user", role: "user", text: "Check five areas.", startedAt: now, turnModel },
  ...["Contrast", "Keyboard order", "Long file names in the list", "Motion", "Locales"].map(
    (name, index): Block => ({
      id: `agents-${index}`,
      role: "tool",
      text: name,
      tool: {
        callId: `agents-${index}`,
        kind: "agent",
        status: ["completed", "in_progress", "failed"][index % 3]!,
        ...(index % 3 === 2 ? { detail: "The provider closed the connection." } : {}),
      },
      agentRun: {
        name,
        model: "claude:sonnet-5-5",
        startedAt: now - minutes(4),
        ...(index % 3 === 1 ? {} : { endedAt: now - minutes(1) }),
        steps: Array.from({ length: 3 + index }, (_, step) => readStep(100 * index + step)),
      },
    }),
  ),
];

const childNotice = (index: number, runId: string, title: string, durationMs: number): Block => ({
  id: `follow-notice-${index}`,
  role: "user",
  text: `Subagent completion: ${title} (${runId}), status succeeded.\n\nReport ready.`,
  startedAt: now - minutes(5 - index),
  durationMs,
  turnModel,
  author: { kind: "delegation", runId, title, reason: "completion" },
});
const followUpBlocks: Block[] = [
  {
    id: "follow-user",
    role: "user",
    text: "Finish the phone screens.",
    startedAt: now - minutes(9),
    durationMs: minutes(4),
    turnModel,
  },
  shell("follow-check", "bun run check", "completed", undefined, "ok: 14 steps"),
  { id: "follow-reply", role: "assistant", text: "The screens are ready.\n\n- Tests pass." },
  childNotice(1, "run-1", "W19: Benchmark review", 4000),
  { id: "follow-reply-1", role: "assistant", text: "That was the phone work. Nothing new to do." },
  childNotice(2, "run-1", "W19: Benchmark review", 65_000),
  shell("follow-diff", "git diff --stat", "completed"),
  { id: "follow-reply-2", role: "assistant", text: "I checked the last change too." },
  childNotice(3, "run-uncarded", "Copy review", 5000),
  { id: "follow-reply-3", role: "assistant", text: "The copy review found no problems." },
  {
    id: "follow-next",
    role: "user",
    text: "Did you do all of it?",
    startedAt: now - 9000,
    durationMs: 3000,
    turnModel,
  },
  { id: "follow-next-reply", role: "assistant", text: "Yes, all of it." },
];

const starter = { kind: "conversation" as const, id: "starter", name: "Benchmark Coding Agents" };
const startedBlocks: Block[] = [
  {
    id: "kickoff",
    role: "user",
    text: "Read DESIGN_SPEC.md, server.js, and data/telemetry.json, then implement the complete Pulse UI in public/ (HTML, CSS, JS) with zero external npm or CDN dependencies. You are free to use any platform capabilities available to you (subagents, tools, MCP, browser preview, dev servers, etc.) as you see fit. Verify the live UI in Light, Dark, Compact density, Command Palette (Ctrl+K), Detail Drawer (Escape), and 390px mobile width.",
    author: { ...starter, reason: "kickoff" },
    startedAt: now - minutes(5),
  },
  { id: "kickoff-reply", role: "assistant", text: "I will check the design rules first." },
  {
    id: "peer",
    role: "user",
    text: "The palette changed.\nUse the new tokens.",
    author: { ...starter, reason: "message" },
    startedAt: now - minutes(3),
  },
  { id: "peer-reply", role: "assistant", text: "The new tokens are in place." },
  { id: "owner", role: "user", text: "Show me the result.", startedAt: now - minutes(1) },
  { id: "owner-reply", role: "assistant", text: "It is ready to review." },
];

const sceneBlocks = (
  scene === "started"
    ? startedBlocks
    : scene === "interleaved"
      ? interleavedBlocks
      : scene === "follow-up"
        ? followUpBlocks
        : scene === "attachments"
          ? attachmentBlocks
          : scene === "switch"
            ? switchBlocks
            : scene === "live-work"
              ? liveWorkBlocks
              : setupConversation
                ? filesScene
                  ? [
                      ...linkActionBlocks,
                      ...fileBlocks,
                      ...(showAgentStates ? agentStateBlocks : []),
                    ]
                  : linkActionBlocks
                : scene === "inline-code"
                  ? inlineCodeBlocks
                  : blocks
).map((block, index, all) =>
  streaming && index === all.length - 1 ? { ...block, streaming: true } : block,
);

const toolBlocks = (prefix: string, count: number, failed: number): Block[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${prefix}-${index}`,
    role: "tool" as const,
    text: `Read src/file-${index}.ts`,
    tool: {
      kind: "read",
      status: index < failed ? "failed" : "completed",
      ...(index < failed ? { detail: "File not found" } : {}),
    },
  }));

const promptLayoutBlocks: Block[] = [
  { id: "brief", role: "user", text: "Önce kontrol et.", startedAt: now - minutes(4) },
  { id: "next", role: "user", text: "Sonra dene.", startedAt: now - minutes(3) },
  {
    id: "long",
    role: "user",
    text: [
      "Dar panelde bütün dosyaları denetle.",
      "Satırların hizasını, dosya adlarını ve açık kontrolleri gözden geçir. ".repeat(
        q.has("excerpt") ? 8 : 5,
      ),
      "workspace/" + "uzun-dosya-adi-".repeat(12) + "son.ts",
    ].join("\n\n"),
    startedAt: now - minutes(2),
    durationMs: minutes(1),
  },
  ...toolBlocks("layout-read", 20, 0),
  { id: "layout-done", role: "assistant", text: "Kontroller tamamlandı." },
];

const initial: Session = {
  ...newSession("claude", "/fixture", modelId),
  id: sessionId,
  title: "Transcript scenario",
  ...(scene === "started" ? { modelSettings: { startedBy: starter.id } } : {}),
  blocks: scene === "prompt-layout" ? promptLayoutBlocks : sceneBlocks,
  busy: streaming || showAgentStates,
  context: { used: 64000, window: 200000 },
  ...(q.get("question") === "0"
    ? {}
    : {
        pendingQuestion: {
          requestId: 17,
          providerTurnId: "turn-fixture",
          callId: "question-fixture",
          behavior: "blocking" as const,
          dismissAction: "cancel" as const,
          questions: [
            {
              id: "scope",
              header: "Release scope",
              prompt: "Which surfaces should the fix cover?",
              options: [
                { id: "a", label: "Transcript only", description: "Chat messages and work rows." },
                { id: "b", label: "Everywhere", description: "Every card in the app." },
              ],
              allowCustom: true,
              multiSelect: false,
            },
          ],
        },
      }),
};
setSessions([
  initial,
  ...(scene === "started"
    ? [{ ...newSession("codex", "/fixture"), id: starter.id, title: starter.name }]
    : []),
  ...(setupConversation
    ? showAgentStates
      ? [
          child(3, "Şema değişikliğini uygula", { busy: true }, [
            {
              ...shell("preview-waiting", "Apply the demo schema", "in_progress"),
              approval: { requestId: 28 },
            },
          ]),
        ]
      : []
    : [
        child(1, "W19: Benchmark review", {}, toolBlocks("t1", 23, 2)),
        ...(scene === "follow-up"
          ? []
          : [child(2, "W20: Migration check", { busy: true }, toolBlocks("t2", 7, 0))]),
      ]),
]);

const starterNavigation = { open: async () => {}, resolve: async () => ({ title: starter.name }) };

function Fixture() {
  const session = useSessionsSelector((all) => all.find((entry) => entry.id === sessionId)!);
  const [, setTick] = useState(0);
  const noop = () => {};
  const props: SessionPaneProps = {
    session,
    visible: true,
    focused: true,
    inSplit: false,
    composerFocused: false,
    recents: [],
    hideProjectPicker: true,
    onFocus: noop,
    onClose: noop,
    onCwdChange: noop,
    onBranchChange: noop,
    onWorkspaceModeChange: noop,
    onWorktreeBaseChange: noop,
    onModelChange: noop,
    onSelectProviderAccount: noop,
    onModelSettingsChange: noop,
    onRuntimeModeChange: noop,
    onSubmit: () => false,
    onSaveDraft: () => false,
    onRemoveDraft: () => false,
    onStop: noop,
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
    onQuestionReply: () => setTick((value) => value + 1),
    onOpenFile: (path) => {
      if (setupConversation) document.documentElement.dataset.fixtureOpenedFile = path;
    },
    onOpenDiff: noop,
    onSecondOpinion: noop,
    onOpenPlan: noop,
    onBuildPlan: noop,
    onNewTerminal: noop,
  };
  return (
    <main className="relative h-dvh min-h-0 min-w-0 bg-(--ui-surface) text-content">
      <ModelSourceContext.Provider value={modelSource}>
        <LocalSessionReferenceProvider value={starterNavigation}>
          <SessionPane {...props} />
        </LocalSessionReferenceProvider>
      </ModelSourceContext.Provider>
      {q.get("announcement") === "1" ? (
        <>
          <ToastRegion insets={{ "top-center": 48, "top-end": 48 }} />
          <Toast
            tone="info"
            icon={
              <Badge shape="icon" tone="info">
                <BrandMark variant="smallMark" className="icon-sm" />
              </Badge>
            }
            source={
              <>
                <span>bycoda</span>
                <Badge size="xs" tone="info">
                  Duyuru
                </Badge>
              </>
            }
            title="Yeni sürüm yayında"
            message="Performans iyileştirmeleri ve yeni transcript medya düzeni artık aktif."
            durationMs={null}
            width="lg"
            actionsPlacement="footer"
            actions={[{ label: "Daha fazla", onClick: noop }]}
            onDismiss={noop}
          />
        </>
      ) : null}
    </main>
  );
}

/** The real hook and transcript, with a Host that answers as `result` says. */
const branchSource: Session = {
  ...newSession("claude", "/shop", modelId),
  id: "branch-source",
  title: "Shop search",
  blocks: [
    { id: "branch-ask-1", role: "user", text: "Add filters to the shop.", durationMs: 4000 },
    {
      id: "branch-approval",
      role: "approval",
      text: "Run pnpm test",
      approval: { requestId: 1, ...(q.get("approval") === "open" ? {} : { decided: "allow" }) },
    },
    { id: "branch-reply-1", role: "assistant", text: "The shop has filters now." },
    { id: "branch-ask-2", role: "user", text: "Add sorting.", durationMs: 3000 },
    { id: "branch-reply-2", role: "assistant", text: "The shop has sorting now." },
  ],
};
const branchSessions = { current: [branchSource] };
let branchedReply = "";

function BranchFixture() {
  const [session, setSession] = useState(branchSource);
  const { onBranchFromReply, onOpenBranchSource } = useBranchSession({
    sessionsRef: branchSessions,
    openSession: (id) =>
      setSession(branchSessions.current.find((entry) => entry.id === id) ?? branchSource),
    openSessionBeside: (_sourceId, opened) => {
      // The Host copy, as the pane of the new chat loads it.
      const end = branchSource.blocks.findIndex((block) => block.id === branchedReply);
      const branch: Session = {
        ...opened,
        blocks: [
          {
            id: "branch-origin",
            role: "system",
            text: "Branched from Shop search",
            branchOrigin: {
              sessionId: branchSource.id,
              blockId: branchedReply,
              title: "Shop search",
              place: (q.get("place") as OriginPlace | null) ?? undefined,
            },
          },
          ...branchSource.blocks.slice(0, end + 1),
        ],
      };
      branchSessions.current = [branchSource, branch];
      setSession(branch);
    },
  });
  return (
    <main className="relative h-dvh min-h-0 min-w-0 bg-(--ui-surface) text-content">
      <AgentTranscript
        key={session.id}
        blocks={session.blocks}
        harness="claude"
        branch={{
          blockedReason: (turn) => branchBlockedReason(session, turn),
          branch: (turn) => void onBranchFromReply(session.id, turn),
          openSource: onOpenBranchSource,
        }}
      />
      <ToastRegion />
    </main>
  );
}

function registerBranchHost() {
  const noop = () => {};
  const requests: string[] = [];
  Object.assign(window, { branchRequests: requests });
  const result = q.get("result") ?? "ok";
  registerRemoteSessionActions(branchSource.id, {
    buildPlan: noop,
    submit: () => false,
    saveDraft: () => false,
    stop: noop,
    rewind: async () => false,
    compact: () => false,
    approve: noop,
    answer: noop,
    branch: (turn) => {
      const commandId = `branch-${requests.length + 1}`;
      let runs = 0;
      branchedReply = turn[turn.length - 1].id;
      return {
        uncertain: () => result === "uncertain" && runs > 0,
        run: async () => {
          requests.push(commandId);
          runs += 1;
          if (result === "wait") await new Promise(() => {});
          if (result === "fail" && requests.length === 1)
            throw new Error("This reply changed. Review it and try again.");
          if (result === "uncertain" && runs === 1)
            throw new Error("The Host did not answer in time.");
          return {
            machineId: "shop-machine",
            environmentId: "shop-host",
            projectId: "shop",
            sessionId: "shop-branch",
          };
        },
      };
    },
  });
}
if (q.get("scene") === "branch") registerBranchHost();

const workItemBlocks: Block[] = [
  {
    id: "work-item-user",
    role: "user",
    text: `Can you check ${githubIssueUrl}#issuecomment-74 and @jira:DESK-211?`,
  },
  {
    id: "work-item-reply",
    role: "assistant",
    text: `I found the matching [workspace task](${jiraIssueUrl}).\n\n[Another Jira site](https://other.atlassian.net/browse/DESK-211)`,
  },
  {
    id: "integration-user",
    role: "user",
    text: `Related email and team discussion\n\n${mailReference}\n\n${slackUrl}`,
  },
];

function WorkItemFixture() {
  const [tab, setTab] = useState(() => newTab("tracker-chat"));
  const pane = tab.editorPanes[0];
  const openIntegration = (target: ChatIntegrationTarget, cwd?: string) => {
    const file = newIntegrationTab(target, cwd || "/fixture");
    setTab((previous) => openEditorTab(previous, file, { split: "right" }));
  };
  const select = (_paneId: string, fileId: string) => {
    setTab((previous) => ({
      ...previous,
      editorPanes: previous.editorPanes.map((entry) => ({ ...entry, activeFileId: fileId })),
    }));
  };
  const close = (paneId: string, fileId: string) => {
    setTab((previous) => {
      const editor = previous.editorPanes[0]!;
      const files = editor.files.filter((file) => file.id !== fileId);
      if (!files.length) return closeLeaf(previous, paneId)!;
      const activeFileId = fileId === editor.activeFileId ? files.at(-1)!.id : editor.activeFileId;
      return { ...previous, editorPanes: [{ ...editor, files, activeFileId }] };
    });
  };
  const noop = () => {};
  return (
    <main className="relative flex h-dvh min-h-0 min-w-0 bg-(--ui-surface)">
      <div data-fixture-conversation className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <ChatIntegrationOpenContext.Provider value={openIntegration}>
          <AgentTranscript
            blocks={workItemBlocks}
            sessionId="tracker-chat"
            cwd="/fixture"
            harness="claude"
          />
        </ChatIntegrationOpenContext.Provider>
      </div>
      {pane ? (
        <div
          data-fixture-editor
          {...surfaceAttributes({ frame: "pane", edge: "left" }, "flex min-h-0 min-w-0 flex-1")}
        >
          <FilePane
            pane={pane}
            focused
            dirtyFileIds={new Set()}
            fileErrorCounts={new Map()}
            sessions={[]}
            onFocus={noop}
            onSelectFile={select}
            onCloseFile={close}
            onCloseOtherFiles={noop}
            onDirtyChange={noop}
            onErrorCountChange={noop}
            onReorderFiles={noop}
            onOpenFile={noop}
            onUpdatePlan={noop}
            onBuildPlan={noop}
          />
        </div>
      ) : null}
    </main>
  );
}

void languageReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {scene === "branch" ? (
        <BranchFixture />
      ) : scene === "work-items" ? (
        <WorkItemFixture />
      ) : (
        <Fixture />
      )}
    </QueryClientProvider>,
  ),
);
