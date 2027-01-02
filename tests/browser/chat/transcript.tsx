import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { TranscriptSkillGroups } from "../../../src/features/sessions/ui/SkillTokenText";
import { ActivityDock } from "../../../src/features/sessions/ui/ActivityDock";
import {
  PooledTranscript,
  TranscriptPool,
  TranscriptPoolOutlet,
} from "../../../src/features/sessions/ui/TranscriptPool";
import { SubagentSheet } from "../../../src/features/sessions/ui/SubagentSheet";
import { ComposerNoticeStack } from "../../../src/features/sessions/ui/ComposerNoticeStack";
import { newSession, type Block } from "../../../src/features/sessions/model/session";
import { withWaitingSteers } from "../../../src/features/sessions/model/messageQueue";
import {
  appendSteerUser,
  applyHarnessEvent,
  stopStreaming,
} from "../../../src/integrations/harness/core/apply";
import { Button } from "../../../src/shared/ui/Button";
import {
  saveTranscriptAnchor,
  saveTranscriptLayout,
} from "../../../src/features/settings/model/appearance";
import { installInputModality } from "../../../src/shared/ui/inputModality";
import "../../../src/styles/index.css";

installInputModality();
import { lazy, Suspense } from "react";
const CodeTerminalFixture = lazy(async () => ({
  default: (await import("./code-terminal-fixture")).CodeTerminalFixture,
}));

const anchor = new URLSearchParams(location.search).has("anchor");
saveTranscriptAnchor(anchor);
saveTranscriptLayout(new URLSearchParams(location.search).has("full-width") ? "full" : "chat");

// Settled plain text isolates layout during scrolling from streaming, image
// loading and asynchronous syntax highlighting. Turns deliberately vary in size.
const blocks: Block[] = Array.from({ length: 20 }, (_, index): Block[] => [
  {
    id: `user-${index}`,
    role: "user",
    text: `Prompt ${index}: explain this behavior and preserve my place while reading.`,
  },
  {
    id: `reply-${index}`,
    role: "assistant",
    text: Array.from(
      { length: 8 + (index % 5) * 8 },
      (_, paragraph) =>
        `Paragraph ${paragraph}. This is a settled answer with enough text to exercise variable message heights.`,
    ).join("\n\n"),
  },
]).flat();

// Like the transcript pool, parking detaches the transcript from the page.
const root = document.getElementById("root")!;
if (
  new URLSearchParams(window.location.search).has("artifacts") ||
  new URLSearchParams(window.location.search).has("rewind") ||
  new URLSearchParams(location.search).has("streaming") ||
  new URLSearchParams(location.search).has("chat-layout") ||
  new URLSearchParams(location.search).has("image-gallery") ||
  new URLSearchParams(location.search).has("user-images") ||
  new URLSearchParams(location.search).has("working-followup") ||
  new URLSearchParams(location.search).has("message-bubbles") ||
  new URLSearchParams(location.search).has("technical-errors") ||
  new URLSearchParams(location.search).has("find") ||
  new URLSearchParams(location.search).has("code-terminal")
) {
  root.style.width = "100%";
  root.style.height = "100dvh";
}
const host = document.createElement("div");
host.className = "contents";
root.appendChild(host);

function ImageGalleryFixture() {
  const [images] = useState(() =>
    Array.from({ length: 4 }, (_, index) => {
      const canvas = document.createElement("canvas");
      canvas.width = 480;
      canvas.height = 270;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = ["#155e75", "#6d28d9", "#9a3412", "#166534"][index];
      ctx.fillRect(0, 0, 480, 270);
      ctx.fillStyle = "white";
      ctx.font = "44px system-ui";
      ctx.fillText(`Sample ${index + 1}`, 42, 146);
      const previewUrl = canvas.toDataURL("image/png");
      return { previewUrl, data: previewUrl.split(",")[1] };
    }),
  );
  const conversation: Block[] = [
    {
      id: "gallery-user",
      role: "user",
      text: "Place these four screenshots together.",
      attachments: images.map(({ previewUrl }, index) => ({
        id: `attachment-${index}`,
        kind: "image",
        mimeType: "image/png",
        name: `screenshot-${index + 1}.png`,
        size: 42,
        previewUrl,
      })),
    },
    { id: "gallery-reply", role: "assistant", text: "Here are the four variations." },
    ...images.map(({ data }, index): Block => ({
      id: `generated-${index}`,
      role: "image",
      text: "",
      image: {
        path: `/fixture/variation-${index + 1}.png`,
        name: `variation-${index + 1}.png`,
        mimeType: "image/png",
        size: data.length,
        data,
      },
    })),
  ];
  return (
    <main className="h-dvh min-w-0 bg-background-base text-content">
      <AgentTranscript blocks={conversation} cwd="/fixture" />
    </main>
  );
}

function makeFixtureScreenshot(
  width: number,
  height: number,
  title: string,
  accent: string,
): { previewUrl: string; data: string } {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#161922";
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = "#202533";
  ctx.fillRect(0, 0, width, Math.max(44, Math.round(height * 0.1)));
  ctx.fillStyle = accent;
  ctx.fillRect(24, Math.max(60, Math.round(height * 0.15)), width - 48, 8);
  ctx.fillStyle = "#f4f6fb";
  ctx.font = `600 ${Math.max(20, Math.round(Math.min(width, height) * 0.055))}px system-ui`;
  ctx.fillText(title, 28, Math.max(110, Math.round(height * 0.25)));
  ctx.fillStyle = "#9aa4b8";
  ctx.font = `${Math.max(15, Math.round(Math.min(width, height) * 0.036))}px ui-monospace, monospace`;
  ctx.fillText(`${width} × ${height}`, 28, Math.max(146, Math.round(height * 0.34)));
  for (let row = 0; row < 4; row++) {
    ctx.fillStyle = row % 2 === 0 ? "#242a3a" : "#1d2230";
    const y = Math.round(height * (0.44 + row * 0.12));
    ctx.fillRect(28, y, width - 56, Math.max(22, Math.round(height * 0.075)));
  }
  const previewUrl = canvas.toDataURL("image/png");
  return { previewUrl, data: previewUrl.split(",")[1] };
}

function UserImageAttachmentsFixture() {
  const [fixtures] = useState(() => {
    const desktop = makeFixtureScreenshot(1280, 800, "Settings · Appearance", "#38bdf8");
    const mobile = makeFixtureScreenshot(390, 844, "Mobile Session", "#a78bfa");
    const remote = makeFixtureScreenshot(960, 540, "Remote Host Capture", "#34d399");
    const pairA = makeFixtureScreenshot(800, 500, "Before Fix", "#fb923c");
    const pairB = makeFixtureScreenshot(800, 500, "After Fix", "#4ade80");
    const gallery = [
      makeFixtureScreenshot(640, 400, "Panel 1", "#0284c7"),
      makeFixtureScreenshot(640, 400, "Panel 2", "#7c3aed"),
      makeFixtureScreenshot(640, 400, "Panel 3", "#d97706"),
      makeFixtureScreenshot(640, 400, "Panel 4", "#059669"),
    ];
    let resolveRemote!: (data: string) => void;
    const remotePromise = new Promise<string>((resolve) => {
      resolveRemote = resolve;
    });
    (window as Window & { __resolveRemoteImage?: () => void }).__resolveRemoteImage = () =>
      resolveRemote(remote.data);
    return { desktop, mobile, pairA, pairB, gallery, remotePromise };
  });
  const conversation: Block[] = [
    {
      id: "single-desktop-user",
      role: "user",
      text: "Check the alignment on this settings screenshot.",
      attachments: [
        {
          id: "single-desktop",
          kind: "image",
          mimeType: "image/png",
          name: "settings-desktop.png",
          size: 84_200,
          previewUrl: fixtures.desktop.previewUrl,
        },
      ],
    },
    { id: "single-desktop-reply", role: "assistant", text: "Looks sharp and uncropped." },
    {
      id: "single-portrait-user",
      role: "user",
      text: "Here is the portrait phone view.",
      attachments: [
        {
          id: "single-portrait",
          kind: "image",
          mimeType: "image/png",
          name: "mobile-portrait.png",
          size: 51_400,
          previewUrl: fixtures.mobile.previewUrl,
        },
      ],
    },
    {
      id: "single-remote-user",
      role: "user",
      text: "Remote preview from another host.",
      attachments: [
        {
          id: "single-remote",
          kind: "image",
          mimeType: "image/png",
          name: "remote-capture.png",
          size: 62_100,
          loadPreview: () => fixtures.remotePromise,
        },
      ],
    },
    {
      id: "pair-user",
      role: "user",
      text: "Compare before and after.",
      attachments: [
        {
          id: "pair-before",
          kind: "image",
          mimeType: "image/png",
          name: "before.png",
          size: 40_000,
          previewUrl: fixtures.pairA.previewUrl,
        },
        {
          id: "pair-after",
          kind: "image",
          mimeType: "image/png",
          name: "after.png",
          size: 40_000,
          previewUrl: fixtures.pairB.previewUrl,
        },
      ],
    },
    {
      id: "mixed-gallery-user",
      role: "user",
      text: "Logs and four screenshots from the run.",
      attachments: [
        {
          id: "mixed-report",
          kind: "file",
          mimeType: "text/plain",
          name: "report.txt",
          size: 312,
          data: btoa("Run summary log"),
        },
        ...fixtures.gallery.map(({ previewUrl }, index) => ({
          id: `mixed-shot-${index}`,
          kind: "image" as const,
          mimeType: "image/png",
          name: `panel-${index + 1}.png`,
          size: 35_000,
          previewUrl,
        })),
      ],
    },
  ];
  return (
    <main className="h-dvh min-w-0 bg-background-base text-content">
      <AgentTranscript blocks={conversation} cwd="/fixture" />
    </main>
  );
}

function Fixture() {
  const [parked, setParked] = useState(false);
  const params = new URLSearchParams(location.search);
  const streaming = params.has("streaming");
  const [streamText, setStreamText] = useState(params.has("waiting") ? "" : "Streaming response");
  const [startedAt, setStartedAt] = useState<number>();
  const [steers, setSteers] = useState<Block[]>([]);
  const [running, setRunning] = useState(true);
  const [showJump, setShowJump] = useState(false);
  const jumpToBottom = useRef<(() => void) | null>(null);
  const longText = new URLSearchParams(window.location.search).has("longText");
  const artifacts = new URLSearchParams(window.location.search).has("artifacts");
  const rewind = new URLSearchParams(window.location.search).has("rewind");
  useEffect(() => {
    Object.assign(window, {
      appendFixtureStream: (text: string) => setStreamText((value) => value + text),
      startFixtureThinking: () => setStartedAt(Date.now()),
      steerFixtureStream: (id: string) =>
        setSteers((value) => [
          ...value,
          { id, role: "user", text: `Follow-up ${id}.`, continuationOf: "stream-user" },
        ]),
      replyToFixtureSteer: (id: string, text: string) =>
        setSteers((value) => [...value, { id, role: "assistant", text }]),
      finishFixtureStream: () => setRunning(false),
      savedFixtureNotes: [] as string[],
      // The app's pool moves the node and hides or shows the transcript in one commit.
      parkTranscript: () => {
        host.remove();
        flushSync(() => setParked(true));
      },
      showTranscript: () => {
        root.appendChild(host);
        flushSync(() => setParked(false));
      },
    });
  }, []);
  const transcript = (
    <AgentTranscript
      blocks={
        streaming
          ? [
              ...blocks,
              {
                id: "stream-user",
                role: "user",
                text: "Preserve my place while streaming.",
                startedAt,
                durationMs: running ? undefined : 1200,
              },
              // `notes`: the running turn writes progress notes between its calls.
              ...(params.has("notes")
                ? Array.from({ length: 6 }, (_, index): Block[] => [
                    {
                      id: `stream-note-${index}`,
                      role: "assistant",
                      text: `Checking part ${index + 1} of the work.`,
                    },
                    {
                      id: `stream-call-${index}`,
                      role: "tool",
                      text: `Run check ${index + 1}`,
                      tool: { kind: "shell", status: "completed" },
                    },
                  ]).flat()
                : []),
              ...(streamText
                ? [{ id: "stream-reply", role: "assistant" as const, text: streamText }]
                : []),
              ...steers,
            ]
          : rewind
            ? [
                { id: "prior-request", role: "user", text: "Keep this conversation." },
                { id: "prior-answer", role: "assistant", text: "Earlier response." },
                {
                  id: "wrong-request",
                  role: "user",
                  text: "Sent to the wrong session.",
                  turnOutcome: "stopped",
                },
              ]
            : artifacts
              ? [
                  {
                    id: "artifact-user",
                    role: "user",
                    text: "Inspect these results and the attached table.",
                    attachments: [
                      {
                        id: "table",
                        kind: "file",
                        name: "results.csv",
                        mimeType: "text/csv",
                        size: 26,
                        data: btoa("Name,Result\nBuild,passed\n"),
                      },
                    ],
                  },
                  {
                    id: "artifact-write",
                    role: "tool",
                    text: "Write src/App.tsx",
                    tool: {
                      kind: "write",
                      status: "completed",
                      preview: {
                        kind: "write",
                        path: "src/App.tsx",
                        contentOnly: true,
                        lines: [{ kind: "context", text: "export const ready = true;" }],
                        inspection: {
                          kind: "content",
                          text: "export function App() {\n  return <main>Connected workspace</main>;\n}\n// saved-code-marker",
                        },
                      },
                    },
                  },
                  {
                    id: "artifact-output",
                    role: "tool",
                    text: "Run pnpm build",
                    tool: {
                      kind: "shell",
                      status: "completed",
                      detail: "Build succeeded: output-marker",
                    },
                  },
                ]
              : longText
                ? [
                    {
                      id: "long-text",
                      role: "user",
                      text: "# Selectable excerpt\n\n" + "Long content ".repeat(200),
                    },
                  ]
                : blocks
      }
      visible={!parked}
      busy={streaming ? running : artifacts}
      onJumpToBottomChange={anchor ? setShowJump : undefined}
      onJumpToBottomReady={
        anchor
          ? (jump) => {
              jumpToBottom.current = jump;
            }
          : undefined
      }
      onSaveNote={
        streaming
          ? async (text) => {
              (window as unknown as { savedFixtureNotes: string[] }).savedFixtureNotes.push(text);
            }
          : undefined
      }
      canRewindMessage={rewind ? () => true : undefined}
      onRewindMessage={
        rewind
          ? (block, action) => {
              Object.assign(window, { lastRewind: { blockId: block.id, action } });
            }
          : undefined
      }
      parked={parked}
    />
  );
  return anchor ? (
    <div className="relative h-full">
      {transcript}
      {showJump ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <Button className="pointer-events-auto" onClick={() => jumpToBottom.current?.()}>
            Jump to latest
          </Button>
        </div>
      ) : null}
    </div>
  ) : (
    transcript
  );
}

/** The app's own path: the pool lends one mounted transcript to whichever pane shows the chat. */
function PooledFixture() {
  const [pool] = useState(() => new TranscriptPool());
  const [pane, setPane] = useState<string | null>("first");
  useEffect(() => {
    Object.assign(window, { showTranscriptIn: setPane });
  }, []);
  return (
    <div className="h-full">
      {pane ? (
        <div key={pane} data-fixture-pane={pane} className="h-full">
          <PooledTranscript pool={pool} sessionId="pooled">
            <AgentTranscript blocks={blocks} />
          </PooledTranscript>
        </div>
      ) : null}
      <TranscriptPoolOutlet pool={pool} />
    </div>
  );
}

function ChatLayoutFixture() {
  const params = new URLSearchParams(location.search);
  const commandStates = params.has("background-work-states");
  const backgroundWork = commandStates || params.has("background-work");
  const commandCount = commandStates ? 5 : 10;
  const runningCommand = commandCount - 1;
  const [openCommand, setOpenCommand] = useState<string>();
  const dockInNotices = new URLSearchParams(location.search).has("dock-in-notices");
  const startedAt = Date.now() - 269_000;
  const layoutBlocks: Block[] = [
    {
      id: "layout-user",
      role: "user",
      startedAt,
      text: `${new URLSearchParams(location.search).has("mixed-attachments") ? "[file1] " : ""}[image1] Sohbet ekranındaki mesajları daha okunabilir yap. [image2] [image3] [image4] [image5] [image6] [image7] Ekler ve çalışan işlemler de anlaşılır olmalı.`,
      attachments: [
        ...(new URLSearchParams(location.search).has("mixed-attachments")
          ? [
              {
                id: "layout-file",
                name: "notes.txt",
                kind: "file" as const,
                mimeType: "text/plain",
                size: 20,
                data: btoa("Attachment file content"),
              },
            ]
          : []),
        ...Array.from({ length: 7 }, (_, index) => ({
          id: `layout-image-${index}`,
          name: `screenshot-${index + 1}.png`,
          kind: "image" as const,
          mimeType: "image/png",
          size: 42,
          previewUrl: "/brand/bycoda/mark-light.svg",
        })),
      ],
    },
    {
      id: "layout-intro",
      role: "assistant",
      text: "Mesajları, ekleri ve çalışma durumunu ayrı bir hiyerarşide düzenliyorum. Komut ayrıntıları gerektiğinde açılabilir kalacak.",
    },
    ...Array.from({ length: commandCount }, (_, index): Block => ({
      id: `layout-command-${index}`,
      role: "tool",
      text: backgroundWork
        ? `cd G:/Projects/work/upstream && pnpm exec vitest run ${"src/features/sessions/very-long-unbroken-command-path/".repeat(5)}task-${index}.test.ts > temp/verification/background-work/task-${index}.log 2>&1`
        : `pnpm exec check src/features/sessions/ui/very-long-command-path-${index}.tsx`,
      tool: {
        kind: "shell",
        background: backgroundWork,
        callId: backgroundWork ? `layout-call-${index}` : undefined,
        status: commandStates
          ? ["completed", "failed", "stopped", "interrupted", "in_progress"][index]
          : index === runningCommand
            ? "in_progress"
            : "completed",
        detail: `Command result ${index}: readable-output-marker`,
      },
    })),
    // An answer after the work folds it behind the turn's work line.
    ...(new URLSearchParams(location.search).has("answered")
      ? [{ id: "layout-answer", role: "assistant" as const, text: "Komutlar tamamlandı." }]
      : []),
  ];
  const dock = (
    <ActivityDock
      sessionId="layout-session"
      blocks={layoutBlocks}
      busy
      backgroundTasks={backgroundWork ? [`layout-command-${runningCommand}`] : undefined}
      backgroundAgents={backgroundWork ? 0 : undefined}
      perItemStop={backgroundWork}
      onStopAgent={backgroundWork ? async () => {} : undefined}
      onStopAll={backgroundWork ? async () => {} : undefined}
      pendingQuestion={false}
      atEnd
      onOpenAgent={(agent) => setOpenCommand(agent.blockId)}
    />
  );
  const selectedCommand = openCommand && layoutBlocks.find((block) => block.id === openCommand);
  return (
    <div
      className="relative flex h-dvh min-w-0 flex-col bg-background-base text-content"
      style={{
        backgroundImage:
          "repeating-linear-gradient(0deg, transparent, transparent 7px, var(--color-stroke) 8px)",
      }}
    >
      <div className="min-h-0 min-w-0 flex-1">
        <AgentTranscript
          blocks={layoutBlocks}
          busy
          liveStatusInDock
          harness="codex"
          model="gpt-6.1"
        />
      </div>
      <div data-composer className="mx-auto w-full max-w-4xl px-4 py-2">
        {dockInNotices ? <ComposerNoticeStack>{dock}</ComposerNoticeStack> : dock}
      </div>
      {selectedCommand ? (
        <SubagentSheet
          block={selectedCommand}
          busy
          visible
          onClose={() => setOpenCommand(undefined)}
        />
      ) : null}
    </div>
  );
}

function WorkingFollowupFixture() {
  const [session, setSession] = useState(() => {
    let initial = newSession("codex", "/fixture");
    initial = {
      ...initial,
      busy: true,
      blocks: [
        {
          id: "working-owner",
          role: "user",
          text: "Research the feature and keep the development server running.",
          startedAt: Date.now() - 30_000,
        },
      ],
    };
    initial = applyHarnessEvent(initial, {
      type: "tool.started",
      callId: "research-agent",
      title: "Product research",
      kind: "agent",
      status: "in_progress",
    });
    initial = applyHarnessEvent(initial, {
      type: "tool.started",
      callId: "development-server",
      title: "Run pnpm dev",
      kind: "execute",
      status: "in_progress",
      background: true,
    });
    return initial;
  });
  return (
    <div className="flex h-dvh min-w-0 flex-col bg-background-base text-content">
      <div className="min-h-0 min-w-0 flex-1">
        <AgentTranscript
          blocks={
            new URLSearchParams(location.search).has("steer-waiting")
              ? withWaitingSteers(session.blocks, [
                  { id: "waiting-steer", text: "Also check the API behavior.", attachments: [] },
                ])
              : session.blocks
          }
          busy={session.busy}
          liveStatusInDock
          harness="codex"
          model="gpt-6.1"
        />
      </div>
      <div data-composer className="mx-auto w-full max-w-4xl px-4 py-2">
        <ActivityDock
          sessionId={session.id}
          blocks={session.blocks}
          busy={session.busy}
          pendingQuestion={false}
          atEnd
          onOpenAgent={() => {}}
          onStopAll={async () => setSession((current) => stopStreaming(current))}
        />
        <Button
          onClick={() =>
            setSession((current) => appendSteerUser(current, "Also check the API behavior."))
          }
        >
          Send follow-up
        </Button>
      </div>
    </div>
  );
}

function MessageBubblesFixture() {
  return (
    <div className="h-full min-w-0">
      <AgentTranscript
        onSaveNote={() => {}}
        onSendDraft={() => true}
        onEditDraft={() => true}
        onRemoveDraft={() => true}
        blocks={[
          { id: "short-user", role: "user", text: "Merhaba", startedAt: 1792612800000 },
          { id: "short-reply", role: "assistant", text: "Merhaba, nasıl yardımcı olabilirim?" },
          {
            id: "long-user",
            role: "user",
            text: "Bu uzun mesaj ekran genişliğine göre satırlara bölünmeli. ".repeat(8),
          },
          { id: "long-reply", role: "assistant", text: "Uzun mesajı aldım." },
          { id: "draft-user", role: "user", text: "Bekleyen taslak", draft: true },
          {
            id: "agent-draft",
            role: "user",
            text: "Ajanın önerdiği mesaj",
            draft: true,
            agentText: true,
          },
          {
            id: "sending-user",
            role: "user",
            text: "Gönderilen mesaj",
            draft: true,
            followUpDelivery: "pending",
          },
        ]}
      />
    </div>
  );
}

// A usage limit no longer offers Details (its title and reset line say it all), so the long
// diagnostic payload rides on a non-limit provider failure that still does.
const technicalError = JSON.stringify({
  error: {
    type: "api_error",
    message: "Provider quota check failed. Choose another account.",
  },
  request_id: "req_weekly_42",
  diagnostic: "Aleksandra Wiśniewska-Kowalczyk / çalışma alanı / الحساب 👩🏽‍💻\n".repeat(80),
});
const rawTechnicalError = `API Error: HTTP 502 ${technicalError}`;
Object.assign(window, { fixtureTechnicalError: rawTechnicalError });

function TechnicalErrorsFixture() {
  const weeklyLimit = "You've hit your weekly limit · resets Dec 5, 8am (Europe/Istanbul)";
  return (
    <div className="h-full min-w-0 overflow-auto">
      <AgentTranscript
        blocks={[
          { id: "technical-prompt", role: "user", text: "Continue the project review" },
          { id: "technical-error", role: "system", notice: "error", text: rawTechnicalError },
          {
            id: "usage-limit-error",
            role: "system",
            notice: "error",
            text: weeklyLimit,
          },
          { id: "quota-retry", role: "user", text: "Try the review again" },
          {
            id: "repeated-usage-limit-error",
            role: "system",
            notice: "error",
            text: `API Error: HTTP 429 ${JSON.stringify({ error: { message: weeklyLimit } })}`,
          },
          {
            id: "provider-error",
            role: "system",
            notice: "error",
            text: 'API Error: HTTP 503 {"error":{"message":"The provider is temporarily unavailable."},"request_id":"req_503"}',
          },
          { id: "plain-prompt", role: "user", text: "Continue in the selected working copy" },
          {
            id: "plain-error",
            role: "system",
            notice: "error",
            text: "Workspace policy changed. Select a working copy before sending.",
          },
        ]}
      />
    </div>
  );
}

function SkillGroupFixture() {
  const members = [
    "brag",
    "brag-slim",
    "product-launch-video",
    "video-shotcraft",
    "motion-graphics",
  ];
  const context = new URLSearchParams(location.search).has("longText")
    ? "Reference material for the video. ".repeat(20)
    : "";
  return (
    <TranscriptSkillGroups
      value={[
        {
          kind: "template",
          scope: "template",
          source: "bycoda",
          templateId: "skill-group:video",
          groupId: "video",
          name: "Video",
          invocation: "group-video",
          memberCount: members.length,
          members,
          description: "",
          body: "",
        },
      ]}
    >
      <AgentTranscript
        blocks={[
          {
            id: "skill-group",
            role: "user",
            text: `Create a short product video.\n\n${members.map((name) => `/${name}`).join(" ")} Use these skills.\n\n${context}`,
          },
        ]}
      />
    </TranscriptSkillGroups>
  );
}

/** Matches that start out of sight: in inner scrollers, folded or cut blocks and late-mounted text. */
const findBlocks: Block[] = [
  { id: "find-code-prompt", role: "user", text: "Show the code" },
  {
    id: "find-code",
    role: "assistant",
    text: `\`\`\`ts\n${Array.from({ length: 300 }, (_, i) => `const variable${i} = ${i};`).join("\n")}\n\`\`\``,
  },
  { id: "find-table-prompt", role: "user", text: "Show the table" },
  {
    id: "find-table",
    role: "assistant",
    text: `| Row | Title |\n| --- | --- |\n${Array.from({ length: 200 }, (_, i) => `| ${i} | Row number ${i} |`).join("\n")}`,
  },
  { id: "find-long-prompt", role: "user", text: "Explain at length" },
  {
    id: "find-long",
    role: "assistant",
    text: Array.from(
      { length: 245 },
      (_, i) => `Passage ${i}. ${"Enough words to fill a line. ".repeat(4)}`,
    ).join("\n\n"),
  },
  { id: "find-tools-prompt", role: "user", text: "Run the checks" },
  ...Array.from({ length: 300 }, (_, i): Block => ({
    id: `find-tool-${i}`,
    role: "tool",
    text: `Run pnpm check ${i}`,
    tool: {
      kind: "shell",
      status: "completed",
      preview: { kind: "shell", title: `pnpm check ${i}`, output: `Compiled.\nresult-${i}-ok` },
    },
  })),
  { id: "find-tools-done", role: "assistant", text: "Done" },
  ...Array.from({ length: 30 }, (_, i): Block[] => [
    { id: `find-later-prompt-${i}`, role: "user", text: `Later prompt ${i}` },
    { id: `find-later-${i}`, role: "assistant", text: `Later answer ${i}` },
  ]).flat(),
];

function FindFixture() {
  return (
    <AgentTranscript
      blocks={findBlocks}
      onNavigateReady={(navigate) => Object.assign(window, { findInTranscript: navigate })}
    />
  );
}

createRoot(host).render(
  new URLSearchParams(location.search).has("code-terminal") ? (
    <Suspense>
      <CodeTerminalFixture />
    </Suspense>
  ) : new URLSearchParams(location.search).has("technical-errors") ? (
    <TechnicalErrorsFixture />
  ) : new URLSearchParams(location.search).has("find") ? (
    <FindFixture />
  ) : new URLSearchParams(location.search).has("working-followup") ? (
    <WorkingFollowupFixture />
  ) : new URLSearchParams(location.search).has("message-bubbles") ? (
    <MessageBubblesFixture />
  ) : new URLSearchParams(location.search).has("image-gallery") ? (
    <ImageGalleryFixture />
  ) : new URLSearchParams(location.search).has("user-images") ? (
    <UserImageAttachmentsFixture />
  ) : new URLSearchParams(location.search).has("chat-layout") ? (
    <ChatLayoutFixture />
  ) : new URLSearchParams(location.search).has("skill-group") ? (
    <SkillGroupFixture />
  ) : new URLSearchParams(location.search).has("pooled") ? (
    <PooledFixture />
  ) : (
    <Fixture />
  ),
);
