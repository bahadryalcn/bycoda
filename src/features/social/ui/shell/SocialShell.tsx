import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { t, useLocale } from "../../../../shared/i18n";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Bot, Globe } from "../../../../shared/ui/icons";
import { Activity, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "../../../../shared/ui/Button";
import {
  SessionDiscussionPanel,
  type PanelSessionPortal,
  type PanelSessionScope,
} from "../../../sessions/public/SessionDiscussionPanel";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import { isRemoteProjectPath } from "../../../../shared/lib/paths";
import { startForegroundPolling } from "../../../../shared/lib/foregroundPolling";
import { remotePath, rememberRemoteProject } from "../../../connections/public/remoteProjects";
import { SOCIAL_SCREEN_EVENT, takeSocialScreenRequest } from "../../model/socialNavigation";
import type { InboxUnifiedResult, NeedsHumanItem } from "../../model/socialActions";
import { SocialCommandDialog } from "./SocialCommandDialog";
import { SocialNav, type SocialNavBadges } from "./SocialNav";
import { SocialShellBar } from "./SocialShellBar";
import { HostPanels } from "./HostPanels";
import { SocialModelTargetContext } from "./SocialModelSource";
import { START_PANEL, useSocialShell } from "./useSocialShell";
import { useSocialWorkspace } from "./useSocialWorkspace";
import { SocialFirstRun } from "./SocialFirstRun";
import { SocialChatLiveView } from "./SocialChatLiveView";
import { LiveScreen } from "../live/LiveScreen";
import "./social-shell.css";

/**
 * The app's window chrome for the header row: back and sidebar controls, tool navigation and
 * window controls. The app supplies it, so this feature never imports `app`.
 */
export type SocialHeaderProps = {
  besideRail: boolean;
  compactRail: boolean;
  onClose: () => void;
  onToggleSidebar: () => void;
  children: ReactNode;
};

/** Props of the Social surface. Same shape as the old SocialView, plus the app's header slot. */
export type SocialShellProps = {
  cwd: string;
  onClose: () => void;
  besideRail?: boolean;
  compactRail?: boolean;
  onToggleSidebar?: () => void;
  header: ComponentType<SocialHeaderProps>;
  onOpenSession?: (scope: PanelSessionScope) => Promise<string>;
  onSessionMount?: (portal: PanelSessionPortal | null) => void;
};

type ShellBadgeCounts = {
  unreadInbox: number;
  attentionAccounts: number;
};

const EMPTY_BADGES: ShellBadgeCounts = { unreadInbox: 0, attentionAccounts: 0 };
const BADGE_POLL_MS = 30_000;

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.closest("[data-social-command-dialog]")) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLInputElement &&
      !/^(button|checkbox|radio|submit|reset|range|color|file|image)$/.test(target.type))
  );
}

/** Redesigned Social workspace: one workspace selector, global AI stop, its sections. */
export function SocialShell({
  cwd,
  onClose,
  besideRail = false,
  compactRail = false,
  onToggleSidebar = () => {},
  header: Header,
  onOpenSession,
  onSessionMount,
}: SocialShellProps) {
  useLocale();
  const workspace = useSocialWorkspace(cwd);
  const sections = useSocialShell(workspace.machineId);
  const { machineId, machines, client, shell, loaded, selectHost, selectWorkspace } = workspace;
  const navigate = sections.navigate;
  const [missingNoticeHost, setMissingNoticeHost] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [badgeState, setBadgeState] = useState<{ machineId: string; counts: ShellBadgeCounts }>({
    machineId: "",
    counts: EMPTY_BADGES,
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Open or close the Social quick-jump dialog on Cmd/Ctrl+K when no text field owns the keystroke.
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() !== "k") return;
      if (isEditableTarget(event.target)) return;
      event.preventDefault();
      setSearchOpen((open) => !open);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Fetch and foreground-poll lightweight unread inbox and account-attention badge counts for the navigation strip.
  useEffect(() => {
    if (
      !machineId ||
      !client ||
      !shell.hostOnline ||
      typeof client.sectionSnapshot !== "function" ||
      typeof client.request !== "function"
    ) {
      return;
    }
    let alive = true;
    const loadBadges = async () => {
      const [inboxResult, accountsResult, needsHumanResult] = await Promise.allSettled([
        client.request<InboxUnifiedResult>("inbox.unified", {
          filter: { status: "unread" },
          limit: 100,
        }),
        client.sectionSnapshot({ section: "accounts" }),
        client.request<{ items: NeedsHumanItem[] }>("browser.needsHuman.list"),
      ]);
      if (!alive) return;
      const unreadInbox =
        inboxResult.status === "fulfilled" ? (inboxResult.value?.items?.length ?? 0) : 0;
      const snapshot =
        accountsResult.status === "fulfilled" ? accountsResult.value?.snapshot : undefined;
      const needsHumanIds = new Set(
        needsHumanResult.status === "fulfilled"
          ? (needsHumanResult.value?.items ?? []).map((item) => item.accountId)
          : [],
      );
      const now = Date.now();
      const attentionAccounts = (snapshot?.accounts ?? []).filter((account) => {
        const capabilities = snapshot?.capabilities?.[account.id] ?? [];
        const expired =
          account.connected && account.expiresAt !== undefined && account.expiresAt < now;
        return (
          !account.connected ||
          expired ||
          capabilities.some((row) => row.status === "expired") ||
          needsHumanIds.has(account.id)
        );
      }).length;
      setBadgeState({ machineId, counts: { unreadInbox, attentionAccounts } });
    };
    const poll = startForegroundPolling(loadBadges, BADGE_POLL_MS);
    return () => {
      alive = false;
      poll.stop();
    };
  }, [client, machineId, shell.hostOnline, sections.screen]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Show the screen a notification click asked for, now or once a computer is selected.
  useEffect(() => {
    const show = () => {
      if (!machines.length) return;
      const request = takeSocialScreenRequest();
      if (!request) return;
      setMissingNoticeHost(false);
      if (request.machineId) {
        if (!machines.some((machine) => machine.id === request.machineId)) {
          setMissingNoticeHost(true);
          return;
        }
        // A post may belong to any project, so its list is not narrowed to the selected one.
        if (request.screen === "content") selectWorkspace({ machineId: request.machineId });
        else selectHost(request.machineId);
        navigate(request.screen, request.target, request.machineId);
      } else if (machineId) {
        navigate(request.screen, request.target);
      }
    };
    show();
    window.addEventListener(SOCIAL_SCREEN_EVENT, show);
    return () => window.removeEventListener(SOCIAL_SCREEN_EVENT, show);
  }, [machineId, machines, navigate, selectHost, selectWorkspace]);
  const [chatOpen, setChatOpen] = useState(() => {
    try {
      return localStorage.getItem("bycoda.social.chatOpen") === "1";
    } catch {
      return false;
    }
  });
  const machine = workspace.machines.find((item) => item.id === machineId);
  const project = workspace.projects.find((item) => item.id === workspace.projectId);
  const sessionCwd = !machine
    ? ""
    : project
      ? !isLocalSyncMachine(machine)
        ? remotePath(machine.environmentId, project.cwd)
        : isRemoteProjectPath(project.cwd)
          ? ""
          : project.cwd
      : isLocalSyncMachine(machine) && !isRemoteProjectPath(cwd)
        ? cwd
        : "";
  const scope: PanelSessionScope = {
    key: JSON.stringify(["social", machineId, workspace.projectId ?? null, sessionCwd]),
    cwd: sessionCwd,
    title: t("Social Media"),
  };
  const setChat = (open: boolean) => {
    setChatOpen(open);
    try {
      localStorage.setItem("bycoda.social.chatOpen", open ? "1" : "0");
    } catch {
      /* The panel remains usable without preference storage. */
    }
  };
  // Hosts with retained sections stay mounted; the current Host is always included.
  const hostIds = [...new Set([machineId, ...Object.keys(sections.panels)])].filter(Boolean);
  const live = sections.screen === "live";
  const visitedLive = Object.values(sections.panels).some((panel) =>
    panel.visited.includes("live"),
  );
  const chatNeedsProject = !!machine && !isLocalSyncMachine(machine) && !sessionCwd;
  const showChat = chatOpen && !!machine && !chatNeedsProject;
  const offline = loaded && !shell.hostOnline;
  const activeCounts =
    client && shell.hostOnline && badgeState.machineId === machineId
      ? badgeState.counts
      : EMPTY_BADGES;
  const navBadges: SocialNavBadges = {
    ...(activeCounts.unreadInbox > 0
      ? {
          inbox: {
            count: activeCounts.unreadInbox,
            countLabel: t("{p0} unread", { p0: activeCounts.unreadInbox }),
          },
        }
      : {}),
    ...(activeCounts.attentionAccounts > 0
      ? {
          accounts: {
            count: activeCounts.attentionAccounts,
            countLabel: t("{p0} needing attention", { p0: activeCounts.attentionAccounts }),
          },
        }
      : {}),
  };
  return (
    <section className="social-shell" aria-label={t("Social Media")} data-app-social>
      <Header
        besideRail={besideRail}
        compactRail={compactRail}
        onClose={onClose}
        onToggleSidebar={onToggleSidebar}
      >
        <Text
          as="div"
          size="secondary"
          tone="inherit"
          className="flex shrink-0 items-center gap-2 px-3"
        >
          <Globe className="icon-sm" tone="secondary" aria-hidden />
          <span>{t("Social Media")}</span>
        </Text>
        <SocialShellBar
          client={client}
          machines={workspace.machines}
          machineId={machineId}
          projects={workspace.projects}
          projectId={workspace.projectId}
          aiStopped={shell.aiStopped}
          hostOnline={shell.hostOnline}
          loading={!loaded}
          onWorkspaceChange={(choice) => {
            setMissingNoticeHost(false);
            selectWorkspace(choice);
          }}
          onAiStateChange={workspace.setAiStopped}
          onOpenSearch={() => setSearchOpen(true)}
        />
      </Header>
      {missingNoticeHost ? (
        <InlineError>
          {t("This computer is no longer available in Settings → Devices & sharing.")}
        </InlineError>
      ) : null}
      {!live && workspace.problem ? (
        <InlineError retry={{ onRetry: workspace.retry, label: t("Try again") }}>
          {workspace.problem}
        </InlineError>
      ) : null}
      {!live && !workspace.problem && offline ? (
        <InlineMessage tone="warning" retry={{ onRetry: workspace.retry, label: t("Try again") }}>
          {shell.unreachable
            ? t("Could not reach this computer.")
            : t("Scheduling is offline. Scheduled posts and replies wait until the Host is back.")}
        </InlineMessage>
      ) : null}
      <SocialFirstRun machineId={machineId} />
      <div {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "social-shell-navigation")}>
        <SocialNav active={sections.screen} onSelect={sections.navigate} badges={navBadges} />
        {onOpenSession && onSessionMount ? (
          <div className="social-shell-nav-actions">
            <Button
              variant="secondary"
              size="sm"
              startIcon={<Bot className="icon-sm" aria-hidden />}
              aria-expanded={showChat}
              disabled={!machine || chatNeedsProject}
              disabledReason={
                chatNeedsProject ? t("Choose a project on the selected machine.") : undefined
              }
              onClick={() => setChat(!chatOpen)}
            >
              {t("AI chat")}
            </Button>
          </div>
        ) : null}
      </div>
      <div className="flex min-h-0 min-w-0 flex-auto">
        <div className="flex min-h-0 min-w-0 flex-auto flex-col overflow-auto">
          {visitedLive ? (
            <Activity mode={live ? "visible" : "hidden"}>
              <LiveScreen />
            </Activity>
          ) : null}
          {hostIds.map((host) => {
            const panel = sections.panels[host] ?? START_PANEL;
            return (
              <SocialModelTargetContext.Provider
                key={host}
                value={{
                  machine: workspace.machines.find((item) => item.id === host),
                  cwd: host === machineId && project ? sessionCwd : "",
                }}
              >
                <HostPanels
                  machineId={host}
                  active={!live && host === machineId}
                  screen={panel.screen}
                  target={panel.target}
                  visited={panel.visited}
                  projectId={workspace.projectFor(host)}
                  projects={workspace.projectsFor(host)}
                  shellState={workspace.shellFor(host)}
                  onNavigate={sections.navigate}
                />
              </SocialModelTargetContext.Provider>
            );
          })}
        </div>
        {showChat && onOpenSession && onSessionMount ? (
          <SessionDiscussionPanel
            key={scope.key}
            scopeKey={scope.key}
            title={t("Social Media")}
            label={t("AI chat")}
            actions={
              client ? (
                <SocialChatLiveView
                  client={client}
                  machineId={machineId}
                  projectId={workspace.projectId}
                />
              ) : undefined
            }
            onOpen={() => {
              if (machine && project && !isLocalSyncMachine(machine))
                rememberRemoteProject(machine.environmentId, project);
              return onOpenSession(scope);
            }}
            onMount={onSessionMount}
            onClose={() => setChat(false)}
          />
        ) : null}
      </div>
      {searchOpen ? (
        <SocialCommandDialog
          key={`${machineId}:${workspace.projectId ?? ""}`}
          client={client}
          projectId={workspace.projectId}
          onNavigate={sections.navigate}
          onClose={() => setSearchOpen(false)}
        />
      ) : null}
    </section>
  );
}
