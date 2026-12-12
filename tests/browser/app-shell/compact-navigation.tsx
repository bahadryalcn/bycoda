import { ControlLayoutFixture } from "./control-layout";
import { useState, type ComponentProps, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { CheckCheck, Link2, Search, StickyNote } from "lucide-react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Sidebar } from "../../../src/app/shell/Sidebar";
import { TitleBar } from "../../../src/app/shell/TitleBar";
import {
  setTitleBarOverflowMenu,
  useTitleBarActionsSlot,
  useTitleBarNotificationsSlot,
} from "../../../src/app/shell/TitleBarActionsSlot";
import { ProjectQuickActions } from "../../../src/features/projects/public/ProjectQuickActions";
import { BelowWindowChrome } from "../../../src/app/shell/WindowControls";
import { APP_MENU_TOGGLE_EVENT, MenuBar } from "../../../src/app/shell/MenuBar";
import { SessionRecoveryControl } from "../../../src/app/shell/SessionRecoveryControl";
import { ApprovalToasts } from "../../../src/features/sessions/ui/ApprovalToasts";
import { Badge } from "../../../src/shared/ui/Badge";
import { SearchView } from "../../../src/features/search/ui/SearchView";
import type { SearchRequest } from "../../../src/features/search/model/appSearch";
import {
  saveProjectGroups,
  saveProjectGroupAssignments,
} from "../../../src/features/projects/model/projectGroups";
import { languageReady } from "../../../src/shared/i18n";
import { Button } from "../../../src/shared/ui/Button";
import { TextareaField } from "../../../src/shared/ui/TextareaField";
import { setComposerDraft } from "../../../src/features/sessions/model/draftCache";
import { savePinnedProjects } from "../../../src/features/projects/model/recents";
import { setLinkedGroupStatus } from "../../../src/features/projects/model/linkedWorkspace";
import type { LiveAgent } from "../../../src/features/sessions/model/liveAgents";
import { WorkspaceFooter } from "../../../src/app/workspace/layout/WorkspaceFooter";
import type { ProviderRateLimits } from "../../../src/features/providers/model/rateLimits";
import { setCachedRateLimits } from "../../../src/features/providers/model/rateLimitsCache";
import { setWorktreeFocus } from "../../../src/features/source-control/model/worktreeFocus";
import "./compact-navigation.css";

// Browser-local fixture only. Actions record selections; no Host, filesystem or provider writes.
const railPolish = new URLSearchParams(location.search).has("railPolish");
const waitingRail = new URLSearchParams(location.search).has("waitingRail");
const projects = [
  "/fixture/bycoda",
  "/fixture/mobile",
  "/fixture/service",
  ...(railPolish ? ["/fixture/workspace", "/fixture/workspace/core"] : []),
];
if (new URLSearchParams(location.search).has("railPolish")) savePinnedProjects([projects[2]]);
saveProjectGroups([
  { id: "product", name: "Product team", collapsed: waitingRail },
  ...(railPolish
    ? [
        {
          id: "workspace",
          name: "Linked workspace",
          collapsed: false,
          workspaceFile: "/fixture/workspace/project.code-workspace",
          workspaceFolders: ["/fixture/workspace/core"],
        },
      ]
    : []),
]);
saveProjectGroupAssignments({
  "/fixture/bycoda": "product",
  "/fixture/mobile": "product",
  ...(railPolish
    ? { "/fixture/workspace": "product", "/fixture/workspace/core": "workspace" }
    : {}),
});
if (railPolish)
  setLinkedGroupStatus("workspace", {
    state: "missing",
    message: "Workspace file not found or unreadable: /fixture/workspace/project.code-workspace",
  });
const history = Array.from({ length: 9 }, (_, index) => ({
  id: `discussion-${index}`,
  cwd: projects[0],
  harness: "codex" as const,
  model: "gpt-6.1",
  runtimeMode: "supervised" as const,
  title:
    index === 0
      ? "Review compact navigation and unified search"
      : `Product discussion ${index + 1}`,
  createdAt: Date.now() - index * 60_000,
  updatedAt: Date.now() - index * 60_000,
  // Deliberately distinct from the synchronization stamp for detail-card checks.
  ...(new URLSearchParams(location.search).has("activityDate")
    ? { lastActivityAt: new Date(2026, 9, 17, 15, 37).getTime() - index * 60_000 }
    : {}),
}));
// ?draft=1 leaves unsent composer text in a listed, idle discussion.
if (new URLSearchParams(location.search).has("draft"))
  setComposerDraft(history[7].id, "Unsent follow-up");
// ?pickerWidth tests dual project+branch truncation, which appears on secondary worktrees.
if (new URLSearchParams(location.search).has("pickerWidth"))
  setWorktreeFocus(projects[0], {
    path: "/fixture/bycoda-wt",
    branch: new URLSearchParams(location.search).get("pickerBranch") ?? "main",
  });
const attentionCase = new URLSearchParams(location.search).get("attention") ?? "failed";
const railAgents: LiveAgent[] = railPolish
  ? [
      {
        id: "running",
        cwd: projects[0],
        title: "Implement sidebar alignment",
        harness: "codex",
        activity: "Editing",
        needsApproval: false,
        done: false,
      },
      {
        id: "attention",
        cwd: projects[0],
        title: "Review interrupted work",
        harness: "codex",
        activity: "Needs review",
        needsApproval: attentionCase === "warning",
        done: false,
        ...(attentionCase === "warning" ? {} : { issue: "failed" as const }),
      },
      ...(attentionCase === "multiple"
        ? [
            {
              id: "retrying",
              cwd: projects[0],
              title: "Retry interrupted connection",
              harness: "codex" as const,
              activity: "Retrying",
              needsApproval: false,
              issue: "retrying" as const,
              done: false,
            },
            {
              id: "approval",
              cwd: projects[0],
              title: "Approve next step",
              harness: "codex" as const,
              activity: "Needs permission",
              needsApproval: true,
              done: false,
            },
          ]
        : []),
    ]
  : [];
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const badgeCount = Number(new URLSearchParams(location.search).get("badgeCount"));
const expandedRail = new URLSearchParams(location.search).has("expandedRail");
const compactProjectRail = !new URLSearchParams(location.search).has("hiddenRail");
const notificationFixture = new URLSearchParams(location.search).has("notificationBell");
const notificationCount = Number(new URLSearchParams(location.search).get("notificationCount"));
const lastSessionsHeader = new URLSearchParams(location.search).has("lastSessionsHeader");
const projectHeader = new URLSearchParams(location.search).has("projectHeader");
const titleBar = new URLSearchParams(location.search).has("titleBar") || notificationFixture;
const chatActions = new URLSearchParams(location.search).has("chatActions");
// ?statusBand mounts the workspace footer: its tenants land in the title bar and beside the
// navigation. ?statusBand=limit puts one provider at a warning and one at its limit.
const statusBand = new URLSearchParams(location.search).get("statusBand");
if (statusBand != null) {
  // The window controls read native window state. A spec installs its own bridge first; a
  // plain capture of this mode gets one that answers nothing.
  if (!("__TAURI_INTERNALS__" in window))
    Object.assign(window, {
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
      __TAURI_INTERNALS__: {
        metadata: { currentWebview: { label: "fixture" }, currentWindow: { label: "fixture" } },
        transformCallback: () => 1,
        unregisterCallback: () => {},
        invoke: async (command: string) => {
          throw new Error(`Unmocked fixture command: ${command}`);
        },
      },
    });
  const now = Date.now();
  const used =
    statusBand === "limit"
      ? { claude: [58, 84], codex: [24, 93] }
      : { claude: [58, 19], codex: [24, 39] };
  for (const provider of ["claude", "codex"] as const) {
    const limits: ProviderRateLimits = {
      provider,
      session: { usedPercent: used[provider][0], windowMinutes: 300, resetsAt: now + 3_600_000 },
      weekly: { usedPercent: used[provider][1], windowMinutes: 10080, resetsAt: now + 86_400_000 },
      monthly: null,
      resetCredits: null,
      updatedAt: now,
      error: null,
      status: "ok",
    };
    client.setQueryData(["rate-limits", provider, "default"], limits);
    setCachedRateLimits(provider, "default", limits);
  }
}

const WINDOW_FRAME = "flex h-dvh min-w-0 overflow-hidden bg-background-base text-content";

/** With `?titleBar` the fixture is a whole main window: the title bar above the rail and panes. */
function WindowFrame({
  cwd,
  sidebarOpen,
  onPick,
  onSearch,
  children,
}: {
  cwd: string;
  sidebarOpen: boolean;
  onPick: (action: string) => void;
  onSearch: () => void;
  children: ReactNode;
}) {
  if (!titleBar) return <div className={WINDOW_FRAME}>{children}</div>;
  return (
    <div className={`${WINDOW_FRAME} flex-col`}>
      <TitleBar
        spansWindow
        tabs={[
          {
            id: "open",
            project: "clinic",
            title: "Fix Clinic pre-commit failure",
            more: [],
            sessionCount: 1,
            harnesses: ["claude"],
            busyHarnesses: [],
            files: [],
          },
        ]}
        activeId="open"
        cwd={cwd}
        projectRailOpen={expandedRail}
        sessionSidebarOpen={sidebarOpen}
        compactProjectRail={compactProjectRail}
        canGoBack
        onGoBack={() => onPick("Back")}
        onGoForward={() => onPick("Forward")}
        onToggleSidebar={() => onPick("Toggle sidebar")}
        onSearch={onSearch}
        onSelect={onPick}
        onNew={() => onPick("New session")}
        onClose={onPick}
        onCloseMany={() => onPick("Close tabs")}
        onReorder={() => onPick("Reorder tabs")}
        layout={
          statusBand != null || notificationFixture
            ? { current: null, canArrange: true, onArrange: onPick, onSplit: onPick }
            : undefined
        }
      />
      <BelowWindowChrome titleBarAbove>
        <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">{children}</div>
      </BelowWindowChrome>
    </div>
  );
}

function ApplicationMenuFixture() {
  const [selected, setSelected] = useState("");
  return (
    <>
      <Button
        onClick={({ currentTarget }) => {
          const { left, bottom } = currentTarget.getBoundingClientRect();
          window.dispatchEvent(
            new CustomEvent(APP_MENU_TOGGLE_EVENT, { detail: { x: left, y: bottom } }),
          );
        }}
      >
        Application menu
      </Button>
      <MenuBar
        onNew={() => setSelected("New session")}
        onOpenInbox={() => setSelected("Inbox")}
        onOpenNotes={() => setSelected("Notes")}
        onToggleSidebar={() => setSelected("Toggle Sidebar")}
        onToggleSessionSidebar={() => setSelected("Toggle Session Sidebar")}
        onNewTerminal={() => setSelected("New Terminal")}
        onCloseIdleTabs={() => setSelected("Close Idle Tabs")}
        layout={{ current: null, canArrange: true, onArrange: setSelected, onSplit: setSelected }}
      />
      <output aria-label="Selected action">{selected}</output>
    </>
  );
}

function ChatTitleBarActions({ cwd, onPick }: { cwd: string; onPick: (action: string) => void }) {
  const slot = useTitleBarActionsSlot();
  if (!slot) return null;
  return createPortal(
    <ProjectQuickActions
      cwd={cwd}
      additionalItems={[
        {
          id: "settle",
          label: "Settle",
          icon: <CheckCheck className="icon-sm" />,
          onClick: () => onPick("Settle"),
        },
      ]}
      overflowItems={[
        {
          id: "find",
          label: "Find",
          icon: <Search className="icon-sm" />,
          onSelect: () => onPick("Find"),
        },
        {
          id: "notes",
          label: "Notes",
          icon: <StickyNote className="icon-sm" />,
          onSelect: () => onPick("Notes"),
        },
        {
          id: "copy-link",
          label: "Copy link",
          icon: <Link2 className="icon-sm" />,
          onSelect: () => onPick("Copy link"),
        },
      ]}
      onOverflowMenu={(read) => setTitleBarOverflowMenu("fixture-chat", read)}
    />,
    slot,
  );
}

function Fixture() {
  const [cwd, setCwd] = useState(projects[0]);
  const [tab, setTab] = useState<ComponentProps<typeof Sidebar>["tab"]>("sessions");
  const [selected, setSelected] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [request, setRequest] = useState<SearchRequest>();
  const [sidebarOpen, setSidebarOpen] = useState(
    !new URLSearchParams(location.search).has("closed"),
  );
  const [view, setView] = useState("workspace");
  const [notificationTarget, setNotificationTarget] = useState<HTMLSpanElement | null>(null);
  const titleBarNotificationsSlot = useTitleBarNotificationsSlot();
  const [extraNotification, setExtraNotification] = useState(false);
  const openSearch = () => {
    setRequest(undefined);
    setSearchOpen(true);
  };
  return (
    <QueryClientProvider client={client}>
      <WindowFrame cwd={cwd} sidebarOpen={sidebarOpen} onPick={setSelected} onSearch={openSearch}>
        <Sidebar
          cwd={cwd}
          open={sidebarOpen}
          projectRailOpen={expandedRail}
          notificationTriggerRef={
            notificationFixture || statusBand != null ? setNotificationTarget : undefined
          }
          compactProjectRail={
            compactProjectRail && !new URLSearchParams(location.search).has("standalonePicker")
          }
          lastSessionsOpen={lastSessionsHeader && !projectHeader}
          sessions={history}
          liveAgents={railAgents}
          busyProjectPaths={waitingRail ? [projects[0], projects[2]] : undefined}
          waitingProjectPaths={waitingRail ? [projects[1], projects[2]] : undefined}
          recentSessions={
            railPolish
              ? {
                  history,
                  live: history.map((session) => ({
                    ...session,
                    status: "done" as const,
                    activityAt: session.updatedAt,
                  })),
                }
              : undefined
          }
          busySessionIds={new Set(history.slice(0, badgeCount || 6).map((session) => session.id))}
          recoveryControl={
            badgeCount ? (
              <SessionRecoveryControl
                count={badgeCount}
                onOpen={() => setSelected("Recovered sessions")}
              />
            ) : undefined
          }
          approvalSessionIds={new Set()}
          activeSessionId={history[0].id}
          status="idle"
          pending={false}
          onSelectSession={setSelected}
          onSetSessionLinkedWorkItem={
            new URLSearchParams(location.search).has("linkGithub")
              ? (_id, item) => setSelected(item?.url ?? "")
              : undefined
          }
          onOpenFile={async () => {}}
          onOpenRepository={
            new URLSearchParams(location.search).has("gitCompact")
              ? (request) => setSelected(`${request.type} ${request.cwd}`)
              : undefined
          }
          tab={tab}
          onTabChange={setTab}
          filesSearchOpen={false}
          onFilesSearchOpenChange={() => {}}
          recents={projects.map((path) => ({ path, openedAt: 1 }))}
          onSelectProject={setCwd}
          onOpenProject={() => setSelected("Add project")}
          onToggleProjectRail={() => setSelected("Expand projects")}
          onOpenLastSessions={() => setSelected("Last sessions")}
          onShowWorkspace={() => setView("workspace")}
          onOpenCrewSession={() => setSelected("Crew")}
          onSearch={openSearch}
          onSearchConversations={(query) => {
            setRequest({ scope: "conversations", conversationScope: "project", query });
            setSearchOpen(true);
          }}
          onOpenInbox={() => {
            setSelected("Inbox");
            setView("inbox");
          }}
          inboxActive={view === "inbox"}
          onGoBack={() => setView("workspace")}
          onOpenNotes={() => setSelected("Notes")}
          onOpenServers={() => setSelected("Servers")}
          onOpenTasks={() => setSelected("Workflows")}
          notesEnabled
          onOpenSettings={() => setSelected("Settings")}
          onSelectSettingsSection={(section) => setSelected(section)}
          onNew={() => setSelected("New session")}
        />
        <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-(--ui-surface)">
          {notificationFixture ? (
            <ApprovalToasts
              triggerTarget={titleBarNotificationsSlot ?? notificationTarget}
              notices={(extraNotification
                ? [...history, { ...history[0], id: "extra-notification" }]
                : notificationCount > 0
                  ? Array.from({ length: notificationCount }, (_, index) => ({
                      ...history[index % history.length],
                      id: `notification-${index}`,
                    }))
                  : history
              ).map((session) => ({
                sessionId: session.id,
                requestId: 1,
                label: "Fixture question",
                kind: "question",
                session: { ...session, modelSettings: {}, blocks: [] },
              }))}
              popupNotices={[]}
              onFocusSession={setSelected}
              onApproval={() => false}
            />
          ) : null}
          <div className="flex h-10 shrink-0 items-center gap-2 border-b border-stroke px-4">
            {notificationFixture ? (
              <Button onClick={() => setExtraNotification(true)}>Add fixture notification</Button>
            ) : null}
            <span className="min-w-0 flex-1 truncate text-ui-body">
              Review workspace navigation
            </span>
            <Button variant="ghost" motion="none" onClick={() => setSidebarOpen((open) => !open)}>
              {sidebarOpen ? "Hide session list" : "Pin session list"}
            </Button>
          </div>
          <div className="fixture-conversation flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto p-6">
            {badgeCount ? (
              <div aria-label="Representative shared badges" className="flex items-center gap-2">
                <Badge tone="info" data-testid="info-label">
                  Information
                </Badge>
                <Badge variant="count" data-testid="neutral-count">
                  128
                </Badge>
              </div>
            ) : null}
            <article className="ml-auto max-w-prose rounded-(--ui-radius-control) user-message-bubble bg-(--ui-message-bubble) p-4">
              <p className="text-ui-body">
                Keep Sessions, Explorer and Changes where they are. Make project and tool navigation
                easier to understand.
              </p>
            </article>
            <article className="max-w-prose space-y-3 text-ui-body leading-relaxed">
              <p className="font-medium">A familiar workspace with less repetition.</p>
              <p>
                The three workspace tabs stay together above the session list. Projects and groups
                open from one place, while frequently used actions remain easy to reach.
              </p>
              <ul className="list-disc space-y-2 pl-5">
                <li>Sessions, Explorer and Changes remain in the horizontal row.</li>
                <li>Project navigation opens beside the compact rail.</li>
                <li>Search uses one screen with a clear project scope.</li>
              </ul>
            </article>
          </div>
          <div className="fixture-conversation shrink-0 p-4">
            <TextareaField aria-label="Sample message" placeholder="Write a message…" rows={3} />
          </div>
          <output aria-label="Selected action" className="sr-only">
            {selected}
          </output>
          {chatActions ? <ChatTitleBarActions cwd={cwd} onPick={setSelected} /> : null}
          {statusBand != null ? (
            <WorkspaceFooter
              notificationTriggerTarget={notificationTarget}
              searchViewOpen={false}
              inboxViewOpen={view === "inbox"}
              notesViewOpen={false}
              automationsViewOpen={false}
              settingsOpen={false}
              settingsSection="general"
              openSettings={() => setSelected("Settings")}
              projectCwd={cwd}
              usageProviders={["claude", "codex"]}
              usageSession={undefined}
              onSelectProviderAccount={undefined}
              runningTerminals={[]}
              runningTerminalOpen={false}
              onToggleRunningTerminal={undefined}
              onNewTerminal={() => setSelected("New Terminal")}
              onShowProjectTerminal={() => setSelected("Terminal")}
              remoteTerminalAvailable
              currentProjectDock={undefined}
              dockVisible={false}
              conversationTools={{ cwd, sessionId: history[0].id, title: history[0].title }}
              onOpenFile={async () => {}}
              pendingNotifications={[]}
              hiddenApprovalToasts={[]}
              onOpenApprovalSession={setSelected}
              onApproval={async () => {}}
            />
          ) : null}
        </main>
        {searchOpen && (
          <SearchView
            open
            presentation="dialog"
            cwd={cwd}
            request={request}
            recents={projects.map((path) => ({ path, openedAt: 1 }))}
            history={history}
            sessions={[]}
            onClose={() => setSearchOpen(false)}
            onOpenFile={async () => {}}
            onOpenSession={setSelected}
            onOpenProject={setCwd}
          />
        )}
      </WindowFrame>
    </QueryClientProvider>
  );
}
await languageReady;
createRoot(document.getElementById("root")!).render(
  new URLSearchParams(location.search).has("applicationMenu") ? (
    <ApplicationMenuFixture />
  ) : new URLSearchParams(location.search).has("controlLayout") ? (
    <ControlLayoutFixture />
  ) : (
    <Fixture />
  ),
);
