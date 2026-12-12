import { CitationTokenPill } from "../../../src/features/sessions/ui/ChatCitationText";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { Composer } from "../../../src/features/sessions/ui/Composer";
import { QueuedMessageEditDialog } from "../../../src/features/sessions/ui/QueuedMessageEditDialog";
import { withChatCitations } from "../../../src/features/sessions/model/chatCitation";
import { InterruptedNotice } from "../../../src/features/sessions/ui/InterruptedNotice";
import { newSession } from "../../../src/features/sessions/model/session";
import { markTurnInterrupted } from "../../../src/features/sessions/model/inFlight";
import { ModelSourceContext } from "../../../src/features/sessions/ui/modelSource";
import {
  ADD_TO_CHAT_EVENT,
  type AddToChatRequest,
  type QuoteRequest,
} from "../../../src/features/sessions/model/quoteDraft";
import { messageCards } from "../../../src/features/connections/model/messageCards";
import type { InboxComposerCard } from "../../../src/features/inbox/public/inboxCard";
import { MessageQueue } from "../../../src/features/sessions/ui/MessageQueue";
import { DiffCommentComposer } from "../../../src/features/source-control/ui/DiffCommentComposer";
import { attachDeviceToComposer } from "../../../src/features/devices/deviceComposer";
import { attachLogsToComposer } from "../../../src/features/host-tools/logsComposer";
import { attachBrowserSelection } from "../../../src/features/host-tools/browserComposer";
import type { Block } from "../../../src/features/sessions/model/session";
import {
  modelsFor,
  resolveModel,
  findModel,
  setHarnessModels,
} from "../../../src/features/sessions/model/models";
import { modelsForClaudeVersion } from "../../../src/integrations/harness/providers/claude/claudeCatalog";
import { registerHarness } from "../../../src/integrations/harness/core/registry";
import { languageReady } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";

const sessionId = "citation-fixture-session";
const showRecovery = new URLSearchParams(location.search).has("recovery");
const showFileComment = new URLSearchParams(location.search).has("fileComment");
const showToolChips = new URLSearchParams(location.search).has("toolChips");
const showQueuedComment = new URLSearchParams(location.search).has("queuedComment");
const queuedMessage = {
  id: "queued-comment",
  text: withChatCitations(
    "Fix [quote1] then [quote2] today",
    ["First comment", "Second comment"].map((comment, index) => ({
      version: 1 as const,
      id: `queued-${index}`,
      text: "await startTurn();",
      comment,
      file: { path: "src/claudeText.ts", line: 149 + index, kind: "add" as const },
    })),
  ),
  attachments: [],
};
const showInboxCard = new URLSearchParams(location.search).has("inboxCard");
const fixtureInboxCard: InboxComposerCard = {
  provider: "github",
  kind: "issue",
  identifier: "#42",
  title: "Shop filters reset on reload",
  url: "https://github.com/acme/shop/issues/42",
  source: "acme/shop",
  labels: [],
  prompt: "Run /deploy for this GitHub issue",
};
const inboxOnlyRow = {
  id: "queued-inbox-item",
  text: "",
  attachments: [],
  inboxCard: { ...fixtureInboxCard, identifier: "#43", title: "Shop search is slow" },
};
const recoverySession = markTurnInterrupted({
  ...newSession("claude", "/fixture/chat-citations"),
  busy: true,
  providerSessionId: "fixture-provider",
  blocks: [{ id: "recovery-prompt", role: "user", text: "Keep the existing task" }],
});
const assistantText =
  "Seçilen metni kaynak mesajıyla birlikte alıntı olarak ekleyelim. Yorumun da bu alıntıya bağlı kalsın.";
const initialBlocks: Block[] = [
  {
    id: "citation-user",
    role: "user",
    text: "Chat alanını biraz daha açık yapalım. Seçtiğim yanıta yorum ekleyerek devam edebilmek istiyorum.",
    createdAt: 1,
  },
  { id: "citation-assistant", role: "assistant", text: assistantText, createdAt: 2 },
];
document.documentElement.classList.toggle(
  "theme-light",
  new URLSearchParams(location.search).get("theme") === "light",
);
document.documentElement.dataset.canvasBackground = "pure";
setHarnessModels("claude", modelsForClaudeVersion("2.1.295"));
const source = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: () => true,
  probed: () => true,
  refresh: () => {},
};
const unavailable = async () => {
  throw new Error("No live provider in the citation fixture");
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
  runTextPrompt: async () =>
    "Let’s add the selected text as a quote linked to its source message. Your comment should stay attached to the quote.",
});
Object.defineProperty(navigator, "clipboard", {
  configurable: true,
  value: {
    writeText: async (text: string) => {
      if (window.fixtureClipboardFailure) throw new Error("Fixture clipboard unavailable");
      window.fixtureCopiedText = text;
    },
  },
});
const copy = document.execCommand.bind(document);
document.execCommand = (command, ...args) =>
  command === "copy" && window.fixtureClipboardFailure ? false : copy(command, ...args);

declare global {
  interface Window {
    fixtureClipboardFailure?: boolean;
    fixtureCopiedText?: string;
    fixtureSavedQueuedText?: string;
    __chatCitationFixture: {
      draft: () => string;
      submitted: () => string;
      remount: () => void;
      changeSource: () => void;
    };
  }
}

function Fixture() {
  const [handoff, setHandoff] = useState(new URLSearchParams(location.search).has("handoff"));
  const [blocks, setBlocks] = useState(initialBlocks);
  const [quoteRequest, setQuoteRequest] = useState<QuoteRequest>();
  const [mount, setMount] = useState(0);
  const [draft, setDraft] = useState("Keep my existing draft.");
  // Like useSessionComposerDraft: a seed for the mount, never an echo of each edit.
  const [seed, setSeed] = useState<string | undefined>(draft);
  const [submitted, setSubmitted] = useState("");
  const [continued, setContinued] = useState(false);
  const [inboxCard, setInboxCard] = useState(showInboxCard ? fixtureInboxCard : undefined);
  const requestId = useRef(0);
  const [commentAnchor, setCommentAnchor] = useState<HTMLElement | null>(null);
  // Route the shared Add to chat event to the fixture's mounted composer.
  useEffect(() => {
    if (!showFileComment) return;
    const receive = (event: Event) => {
      const detail = (event as CustomEvent<AddToChatRequest>).detail;
      setQuoteRequest({ id: ++requestId.current, ...detail });
    };
    window.addEventListener(ADD_TO_CHAT_EVENT, receive);
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, receive);
  }, []);
  useEffect(() => {
    window.__chatCitationFixture = {
      draft: () => draft,
      submitted: () => submitted,
      remount: () => {
        setSeed(draft);
        setMount((value) => value + 1);
      },
      changeSource: () =>
        setBlocks((current) =>
          current.map((block) =>
            block.id === "citation-assistant"
              ? { ...block, text: "The original source was edited." }
              : block,
          ),
        ),
    };
  }, [draft, submitted]);
  return (
    <main className="chat-pane-background flex h-dvh flex-col text-content">
      <header className="flex shrink-0 items-center justify-between border-b border-(--ui-pane-border) px-5 py-3">
        <span className="text-ui-secondary font-medium">Chat experience · upstream</span>
        <span className="text-ui-caption text-(--ui-text-secondary)">
          Isolated component fixture
        </span>
      </header>
      {showToolChips ? (
        <div className="flex gap-2 px-5 py-2">
          <button
            type="button"
            onClick={() =>
              void attachDeviceToComposer(
                "/fixture/chat-citations",
                sessionId,
                {
                  id: "sim-16-pro",
                  name: "iPhone 16 Pro",
                  platform: "ios",
                  version: "18.2",
                  booted: true,
                  physical: false,
                },
                { label: "This computer", target: { kind: "local" } },
              )
            }
          >
            Add device chip
          </button>
          <button
            type="button"
            onClick={() =>
              attachLogsToComposer(
                "/fixture/chat-citations",
                sessionId,
                "UNTRUSTED RUNTIME LOG DATA\n2026-12-11 ERROR Failed to load /api/orders (500)",
                { kind: "logs", label: "Logs (4)", detail: "This computer" },
              )
            }
          >
            Add logs chip
          </button>
          <button
            type="button"
            onClick={() =>
              attachBrowserSelection(
                "/fixture/chat-citations",
                sessionId,
                "fixture-host-session",
                {
                  id: "sel-1",
                  projectId: "fixture-project",
                  sessionId: "fixture-host-session",
                  navigationId: "nav-1",
                  capturedAt: "2026-12-11T10:00:00Z",
                  pageUrl: "https://shop.example/checkout",
                  viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
                  devicePixelRatio: 1,
                  trust: "untrusted-page-data",
                  limitations: [],
                  screenshot: {
                    data: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/yQALCAABAAEBAREA/8wABgAQEAX/2gAIAQEAAD8A0s8g/9k=",
                    mimeType: "image/jpeg",
                    width: 1,
                    height: 1,
                  },
                  element: {
                    tag: "button",
                    text: "Pay now",
                    selector: "main > button.submit",
                    path: "body > main > button.submit",
                    bounds: { x: 10, y: 20, width: 120, height: 40 },
                    center: { x: 70, y: 40 },
                    ancestry: [],
                    computedStyle: { color: "rgb(255, 255, 255)" },
                  },
                },
                "Align button padding",
              )
            }
          >
            Add browser chip
          </button>
        </div>
      ) : null}
      {showFileComment ? (
        <div className="px-5 py-2">
          <button type="button" onClick={(event) => setCommentAnchor(event.currentTarget)}>
            Comment on line 149
          </button>
          {commentAnchor ? (
            <DiffCommentComposer
              path="G:/Working Copy/src/claudeText.ts"
              target={{
                anchor: commentAnchor,
                line: {
                  kind: "add",
                  oldNumber: null,
                  newNumber: 149,
                  text: "  await startTurn();",
                },
              }}
              onDismiss={() => setCommentAnchor(null)}
            />
          ) : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1" data-testid="transcript-pane">
        <AgentTranscript
          sessionId={sessionId}
          blocks={blocks}
          cwd="/fixture/chat-citations"
          harness="claude"
          model="claude:sonnet-5"
          onAddToChat={(text) => setQuoteRequest({ id: ++requestId.current, text })}
          onReplyToAnswer={(text, mode) => {
            setQuoteRequest({ id: ++requestId.current, text, mode });
            return true;
          }}
          onSaveSelectionNote={() => {}}
        />
      </div>
      <div className="mx-auto w-full max-w-4xl shrink-0 px-5 pb-4" data-testid="composer-pane">
        {showRecovery ? (
          <InterruptedNotice
            session={recoverySession}
            interruptedTurn={!continued}
            onContinue={() => setContinued(true)}
          />
        ) : null}
        <ModelSourceContext.Provider value={source}>
          {showInboxCard ? <MessageQueue messages={[inboxOnlyRow]} canAttach /> : null}
          <Composer
            key={mount}
            sessionId={sessionId}
            focused
            harness="claude"
            model="claude:sonnet-5"
            runtimeMode="supervised"
            cwd="/fixture/chat-citations"
            executionCwd="/fixture/chat-citations"
            branch="main"
            initialDraft={seed}
            handoffCard={
              handoff
                ? {
                    from: "claude",
                    to: "codex",
                    brief: "Fixture handoff",
                    request: "Continue reviewing the shared controls",
                    files: 2,
                  }
                : undefined
            }
            onHandoffCardDismiss={() => setHandoff(false)}
            inboxCard={inboxCard}
            onInboxCardDismiss={() => setInboxCard(undefined)}
            quoteRequest={quoteRequest}
            onQuoteRequestConsumed={() => setQuoteRequest(undefined)}
            inputAriaLabel="Message"
            hideProjectPicker
            hideTopBar
            onFocus={() => {}}
            onCwdChange={() => {}}
            onModelChange={() => {}}
            onRuntimeModeChange={() => {}}
            onDraftChange={(text) => {
              setDraft(text);
              setSeed(undefined);
            }}
            onSubmit={(text, _attachments, options) => {
              setSubmitted(text);
              const sent: Block = { id: "citation-sent", role: "user", text, createdAt: 3 };
              setBlocks((current) => [...current, Object.assign(sent, messageCards(options))]);
              setInboxCard(undefined);
              return true;
            }}
          />
        </ModelSourceContext.Provider>
      </div>
    </main>
  );
}
void languageReady.then(() =>
  createRoot(document.getElementById("root")!).render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {new URLSearchParams(location.search).has("tokenSurface") ? (
        <main className="p-6">
          <CitationTokenPill
            token="[quote1]"
            citation={{
              version: 1,
              id: "quote",
              sessionId: "fixture-session",
              blockId: "missing-source",
              text: "Fixture source",
              sourceText: "Fixture source",
              occurrence: 0,
              comment: "Fixture citation",
            }}
          />
        </main>
      ) : showQueuedComment ? (
        <QueuedMessageEditDialog
          message={queuedMessage}
          canAttach
          onSave={(text) => {
            window.fixtureSavedQueuedText = text;
          }}
          onRemove={() => {}}
          onCancel={() => {}}
        />
      ) : (
        <Fixture />
      )}
    </QueryClientProvider>,
  ),
);
