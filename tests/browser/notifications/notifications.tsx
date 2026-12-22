import { useState, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { ApprovalToasts } from "../../../src/features/sessions/ui/ApprovalToasts";
import { resetSessionsStore } from "../../../src/features/sessions/model/sessionsStore";
import { SessionProjectIcon } from "../../../src/features/projects/ui/useSessionProjectAppearance";
import { OwnerRequestSource } from "../../../src/features/sessions/ui/OwnerRequestSource";
import { NotificationProjectIconContext } from "../../../src/features/sessions/ui/NotificationHistoryItem";
import { ActivityDock } from "../../../src/features/sessions/ui/ActivityDock";
import { ComposerNoticeStack } from "../../../src/features/sessions/ui/ComposerNoticeStack";
import { requestOwnerApproval } from "../../../src/features/notifications/model/ownerApprovals";
import {
  OwnerApprovalChat,
  OwnerApprovalInbox,
} from "../../../src/features/notifications/ui/OwnerApprovalRequests";
import { NOTIFICATION_HISTORY_KEY } from "../../../src/features/notifications/model/notificationHistory";
import { rememberNotificationProjects } from "../../../src/features/notifications/model/notificationProjects";
import { HarnessUpdateNotice } from "../../../src/features/providers/ui/HarnessUpdateNotice";
import { LinkedWorkItemUpdateNotice } from "../../../src/features/inbox/ui/LinkedWorkItemUpdateNotice";
import { WaitingSend } from "../../../src/features/connections/ui/WaitingSend";
import { UnsentMessages } from "../../../src/features/connections/ui/UnsentMessages";
import {
  applyThemePreference,
  applyThemeTint,
} from "../../../src/features/settings/model/appearance";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import { configureHostCommand } from "../../../src/platform/tauri/hostCommand";
import { setLanguagePreference } from "../../../src/shared/i18n";
import { createApprovalOccurrenceId } from "../../../src/shared/model/approvalOccurrence";
import { Toast, ToastRegion } from "../../../src/shared/ui/ToastRegion";
import { logToastAnnouncement } from "../../../src/features/notifications/model/notificationLog";
import { Text } from "../../../src/shared/ui/Text";
import { Button } from "../../../src/shared/ui/Button";
import { Surface } from "../../../src/shared/ui/Surface";
import "../../../src/features/sessions/ui/BycodaSession.css";
import "../../../src/styles/index.css";

// Synthetic requests only; native actions cannot reach the owner's host.
mockWindows("main");
const params = new URLSearchParams(location.search);
// `?localHost=updating` shows the local Host notice in the pending card.
const localHost = params.get("localHost");
mockIPC((command) => (command === "local_host_status" && localHost ? { state: localHost } : []));
setLanguagePreference("en");
applyThemePreference(params.get("theme") === "light" ? "light" : "dark");
type Notice = ComponentProps<typeof ApprovalToasts>["notices"][number];
const titles = [
  "Dev uygulamasının yavaş açılma nedeni",
  "Tek commit ve yeni sürüm yayını (local copy)",
  "A very long conversation title with multiple words and a repository name that must remain readable on narrow screens",
];
const cwd = "G:/Projects/work/upstream";
rememberNotificationProjects([
  { id: "repository:fixture", name: "bycoda", detail: "fixture", kind: "repository", paths: [cwd] },
]);
const label =
  "Yavaşlık hangi aşamada: pnpm tauri dev komutundan pencerenin açılmasına kadar mı, pencere açıldıktan sonra yükleme ekranında mı? Yaklaşık kaç saniye sürüyor?";
const notices: Notice[] = titles.map((title, index) => ({
  sessionId: `fixture-${index}`,
  requestId: 1,
  kind: index === 1 ? "approval" : "question",
  label,
  session: {
    id: `fixture-${index}`,
    cwd,
    title,
    harness: "codex",
    model: "",
    modelSettings: {},
    runtimeMode: "supervised",
    // Decisions bind to the open approval occurrence in the session, as in the real app.
    blocks:
      index === 1
        ? [
            {
              id: `approval-${index}`,
              role: "approval",
              text: label,
              approval: { requestId: 1, occurrenceId: createApprovalOccurrenceId() },
            },
          ]
        : [],
  },
}));
if (!params.has("toasts") && !localStorage.getItem(NOTIFICATION_HISTORY_KEY)) {
  localStorage.setItem(
    NOTIFICATION_HISTORY_KEY,
    JSON.stringify(
      Array.from({ length: 30 }, (_, index) => ({
        key: `history-${index}`,
        sessionId: `old-${index}`,
        cwd,
        title: index === 1 ? "codex · old-gone" : `codex · ${titles[index % titles.length]}`,
        label: index === 2 ? "long_unbroken_value_".repeat(80) : label,
        kind: (
          [
            "question",
            "approval",
            "failed",
            "finished",
            "reminder",
            "assistant",
            "background",
            "account",
          ] as const
        )[index % 8],
        occurredAt: Date.UTC(2026, 9, 18, 1, 27) - index * 3600000,
        ...(index === 1 ? { count: 2, earlier: [Date.UTC(2026, 9, 17, 23, 27)] } : {}),
      })),
    ),
  );
}
// A live owner approval: the pending card lists its title and time left, never its message.
if (!params.has("empty") && !params.has("toasts") && !params.has("owner")) {
  // The row names the project and conversation that asked from the open sessions.
  resetSessionsStore(notices.map((notice) => notice.session));
  requestOwnerApproval({
    id: "fixture-owner",
    sessionId: "fixture-0",
    input: {
      title: "bycoda — Run the release script",
      message: "Command: pnpm release",
      confirmLabel: "Run",
      cancelLabel: "Cancel",
      deadline: Date.now() + 200_000,
    },
  }).catch(() => undefined);
}
// The owner scenario's conversation, so the dialog can name the project and conversation that asked.
if (params.has("owner"))
  resetSessionsStore([
    { ...notices[0].session, id: "fixture-chat", title: "Release checklist review" },
  ]);
function OwnerApprovalScenario() {
  const [inChat, setInChat] = useState(true);
  const [batchResult, setBatchResult] = useState("");
  const [result, setResult] = useState("");
  const request = () => {
    setResult("Pending");
    const body = [
      "The onboarding form now checks free-text fields before saving.",
      ...Array.from(
        { length: 24 },
        (_, index) => `${index + 1}. Verify the field in the merchant portal.`,
      ),
      "End of comment",
    ].join("\n\n");
    requestOwnerApproval({
      id: "fixture-jira",
      sessionId: "fixture-chat",
      cwd,
      input: {
        title: "bycoda — Inbox operation approval",
        message: `Exact request for PFDEV-1123\n\n${body}`,
        confirmLabel: "Approve this operation",
        cancelLabel: "Cancel",
        deadline: Date.now() + 60_000,
        details: {
          kind: "inbox",
          action: "comment",
          project: cwd,
          provider: "jira",
          target: "PFDEV-1123",
          body,
        },
      },
    }).then(
      (approved) => setResult(approved ? "Approved" : "Cancelled"),
      () => setResult("Expired"),
    );
  };
  const requestSeveral = () => {
    setBatchResult("Pending");
    const commands = ["git status", "pnpm install", "rm -rf dist", "git push origin main"];
    void Promise.allSettled(
      commands.map((command, index) =>
        requestOwnerApproval({
          id: `fixture-batch-${Date.now()}-${index}`,
          sessionId: "fixture-chat",
          input: {
            title: "bycoda — Command approval",
            message: `Run in ${cwd}
Command: ${command}`,
            confirmLabel: "Approve",
            cancelLabel: "Cancel",
            deadline: Date.now() + 60_000,
          },
        }),
      ),
    ).then((answers) =>
      setBatchResult(
        answers
          .map((answer) => (answer.status === "fulfilled" && answer.value ? "A" : "D"))
          .join(""),
      ),
    );
  };
  return (
    <main className="chat-pane-background flex h-dvh min-h-0 flex-col gap-2 p-4">
      <div className="flex gap-2">
        <Button onClick={() => setInChat((value) => !value)}>
          {inChat ? "Open settings" : "Open chat"}
        </Button>
        <Button onClick={request}>Request approval</Button>
        <Button onClick={requestSeveral}>Request several approvals</Button>
        <output>{result}</output>
        <output aria-label="Batch result">{batchResult}</output>
      </div>
      <div className="@container flex min-h-0 flex-1 flex-col">
        <OwnerApprovalChat sessionId="fixture-chat" visible={inChat}>
          <div className="min-h-0 flex-1">{inChat ? "Conversation" : "Settings"}</div>
        </OwnerApprovalChat>
      </div>
      {inChat ? (
        <div data-session-composer className="mx-auto w-full max-w-4xl shrink-0 px-3">
          <ComposerNoticeStack>
            <ActivityDock
              sessionId="fixture-chat"
              harness="claude"
              blocks={[]}
              pendingOwnerApproval={result === "Pending" || batchResult === "Pending"}
              pendingQuestion={false}
              busy={false}
              atEnd
              onOpenAgent={() => {}}
            />
          </ComposerNoticeStack>
          <Surface variant="card" padding="md">
            <Text as="p">Message</Text>
          </Surface>
        </div>
      ) : null}
      <NotificationProjectIconContext value={SessionProjectIcon}>
        <OwnerApprovalInbox
          onOpenSession={() => setInChat(true)}
          source={(request) => (
            <Text as="div" size="secondary" tone="secondary">
              <OwnerRequestSource
                sessionId={request.sessionId}
                threadId={request.threadId}
                cwd={request.cwd}
              />
            </Text>
          )}
        />
      </NotificationProjectIconContext>
    </main>
  );
}
function Fixture() {
  const [pending, setPending] = useState(
    params.has("empty") || params.has("toasts") ? [] : notices,
  );
  const [result, setResult] = useState("");
  return (
    <>
      {params.has("toasts") ? <ToastScenario /> : null}
      <ApprovalToasts
        notices={pending}
        popupNotices={params.has("popup") ? pending : []}
        onFocusSession={(id) => setResult(`Opened ${id}`)}
        // As in the app: a recorded conversation may no longer exist.
        onOpenHistorySession={(id) => {
          setResult(`History ${id}`);
          return id !== "old-1";
        }}
        onApproval={(id, requestId, decision) => {
          setResult(`${id}:${requestId}:${decision}`);
          setPending((current) => current.filter((notice) => notice.sessionId !== id));
        }}
        projectIcon={SessionProjectIcon}
      />
      <output aria-label="Fixture result">{result}</output>
    </>
  );
}
function ToastScenario() {
  const [visible, setVisible] = useState(["update", "success", "warning", "error"]);
  const dismiss = (id: string) => setVisible((current) => current.filter((item) => item !== id));
  return (
    <>
      {visible.includes("update") ? (
        <Toast
          title="Harness updates available"
          tone="info"
          durationMs={null}
          historyMessage="Claude Code: 2.1.325 → 2.1.326; Grok Build: 1.0.77 → 1.0.88"
          onDismiss={() => dismiss("update")}
        >
          <Text as="p">Grok Build · Updating 1.0.77 → 1.0.88</Text>
        </Toast>
      ) : null}
      {visible.includes("success") ? (
        <Toast
          title="Update complete"
          message="Claude Code updated to 2.1.326"
          tone="success"
          durationMs={null}
          onDismiss={() => dismiss("success")}
        />
      ) : null}
      {visible.includes("warning") ? (
        <Toast
          title="Connection interrupted"
          message="Check the connection before retrying."
          tone="warning"
          durationMs={null}
          onDismiss={() => dismiss("warning")}
        />
      ) : null}
      {visible.includes("error") ? (
        <Toast
          title="Update failed"
          message="Grok Build: access denied. Retry in Providers."
          tone="danger"
          durationMs={null}
          onDismiss={() => dismiss("error")}
        />
      ) : null}
      <ToastRegion onRecord={logToastAnnouncement} insets={{ "top-center": 48, "top-end": 48 }} />
    </>
  );
}
/** The notices a chat raises about its linked work item and unsent messages; invented content. */
function ChatNotice({ kind }: { kind: string }) {
  const done = async () => true;
  const noop = () => {};
  if (kind === "waiting")
    return <WaitingSend hostLabel="Studio PC" name="Check the shop totals" onTakeBack={noop} />;
  if (kind === "unsent")
    return (
      <UnsentMessages
        messages={["Check the shop totals and compare them", "Add a test for the shop cart"].map(
          (text, index) => ({
            reason: "The shared queue changed. Refresh it before sending.",
            turn: {
              commandId: `unsent-${index}`,
              text,
              attachments: [],
              intent: "default",
              startedAt: 1,
              turnModel: { harness: "codex", id: "codex:test", name: "Test" },
              refused: true,
            },
          }),
        )}
        hostLabel="Studio PC"
        disabled={false}
        onRetry={noop}
        onRemove={noop}
      />
    );
  const entry = (id: string, entryKind: "comment" | "review" | "commit", text: string) => ({
    id,
    kind: entryKind,
    author: "maya",
    text,
    createdAt: "2026-10-18T01:00:00Z",
    url: "https://example.com",
  });
  return (
    <LinkedWorkItemUpdateNotice
      sessionId="fixture-chat"
      card={{
        kind: "pr",
        repo: "acme/app",
        number: 42,
        title: "Update sidebar activity so long titles still fit on one line",
        url: "https://example.com",
        state: "merged",
        since: 1,
        updatedAt: 2,
        status: "ready",
        counts: { comments: 1, reviews: 1, commits: 1 },
        truncated: false,
        entries: [
          entry("c1", "comment", "Please cover the empty state and check the narrow width too."),
          entry("r1", "review", "Looks close."),
          entry("abcdef123456", "commit", "Handle linked activity"),
        ],
      }}
      onAcknowledge={noop}
      onDismiss={noop}
      onOpenDiscussion={noop}
      onAddToChat={() => true}
      onArchiveSession={done}
      onDeleteSession={done}
    />
  );
}

const root = createRoot(document.getElementById("root")!);
const chatNotice = params.get("notice");
if (chatNotice) {
  root.render(
    <>
      <ToastRegion />
      <ChatNotice kind={chatNotice} />
    </>,
  );
} else if (params.has("harnessUpdate")) {
  const providers = params.get("harnessUpdate") === "several" ? ["claude", "codex"] : ["codex"];
  const installed: Record<string, string> = {};
  applyThemeTint(265, 40);
  registerBuiltinHarnesses();
  configureHostCommand(async <T,>(command: string, args?: Record<string, unknown>) => {
    if (command === "update.claimLaunchCheck") return true as T;
    const provider = String(args?.provider);
    if (!providers.includes(provider)) throw new Error("binary not found");
    switch (command) {
      case "binary.resolve":
        return { path: `/fixture/${provider}` } as T;
      case "binary.inspect":
        return {
          path: `/fixture/${provider}`,
          version: installed[provider] ?? "0.176.0",
        } as T;
      case "update.latestVersion":
        return "0.177.0" as T;
      case "update.run":
        await new Promise<void>((resolve) => {
          window.addEventListener("fixture-update-finished", () => resolve(), { once: true });
        });
        installed[provider] = "0.177.0";
        return {} as T;
      default:
        throw new Error(`Unexpected fixture command ${command}`);
    }
  });
  root.render(
    <>
      <ToastRegion />
      <HarnessUpdateNotice />
    </>,
  );
} else {
  root.render(params.has("owner") ? <OwnerApprovalScenario /> : <Fixture />);
}
