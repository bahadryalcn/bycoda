import { surfaceAttributes } from "../../../../shared/ui/Surface";
import { Text } from "../../../../shared/ui/Text";
import { t, useLocale } from "../../../../shared/i18n";
import { DropdownMenu } from "../../../../shared/ui/DropdownMenu";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Bot, Folder, Globe, Search } from "../../../../shared/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Button } from "../../../../shared/ui/Button";
import {
  SessionDiscussionPanel,
  type PanelSessionPortal,
  type PanelSessionScope,
} from "../../../sessions/public/SessionDiscussionPanel";
import { isLocalSyncMachine } from "../../../connections/public/localSync";
import { startForegroundPolling } from "../../../../shared/lib/foregroundPolling";
import { observeResize } from "../../../../shared/lib/observeResize";
import { SOCIAL_SCREEN_EVENT, takeSocialScreenRequest } from "../../model/socialNavigation";
import type { InboxUnifiedResult, NeedsHumanItem } from "../../model/socialActions";
import { accountNeedsYou } from "../accounts/accountsModel";
import { SocialCommandDialog } from "./SocialCommandDialog";
import { SocialNav, type SocialNavBadges } from "./SocialNav";
import { HostPanels } from "./HostPanels";
import { SocialModelTargetContext } from "./SocialModelSource";
import type {
  SocialOverviewTarget,
  SocialPostsTarget,
  SocialRulesTarget,
  SocialScreenProps,
} from "./screens";
import { SocialStatus } from "./SocialStatus";
import { SocialWorkspacePicker } from "./SocialWorkspacePicker";
import { START_PANEL, useSocialShell } from "./useSocialShell";
import { useSocialChat } from "./useSocialChat";
import { useSocialWorkspace } from "./useSocialWorkspace";
import { SocialChatLiveView } from "./SocialChatLiveView";
import { SocialChatNotice } from "./SocialChatNotice";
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

/** The last counts a Host gave. A failed read leaves its part as it was. */
type ShellBadgeCounts = {
  unreadInbox?: number;
  /** The Host has more unread conversations than it counted. */
  unreadPartial?: boolean;
  attentionAccounts?: number;
  /** Accounts whose page waits for the owner. */
  needsHumanIds?: string[];
};
const BADGE_POLL_MS = 30_000;
/** Below this width the section icons go, so sections and controls still fit one row. */
const COMPACT_ROW_WIDTH = 896;

/** The projects of the item a target names, when the target says so. */
function targetProjects(target: unknown): string[] | undefined {
  const { projectId, draft } = (target ?? {}) as SocialOverviewTarget & SocialPostsTarget;
  return projectId ? [projectId] : draft?.projectIds;
}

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

/**
 * The Social workspace: its sections and, in the same row, the project filter, the status control,
 * search and Ask AI. They cannot live in the app header, which shows the app's own tool tabs there.
 */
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
  const sections = useSocialShell(workspace.machineId, workspace.projectId);
  const { machineId, machines, client, shell, loaded, selectHost, selectWorkspace } = workspace;
  const navigate = sections.navigate;
  const [missingNoticeHost, setMissingNoticeHost] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const [compactRow, setCompactRow] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Follows the width of the section row while Social is mounted.
  useEffect(() => {
    if (!row.current) return;
    return observeResize(row.current, ({ contentRect: { width } }) => {
      if (width) setCompactRow(width < COMPACT_ROW_WIDTH);
    });
  }, []);
  const [badgeCounts, setBadgeCounts] = useState<Record<string, ShellBadgeCounts>>({});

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
      const inbox = inboxResult.status === "fulfilled" ? inboxResult.value : undefined;
      const snapshot =
        accountsResult.status === "fulfilled" ? accountsResult.value?.snapshot : undefined;
      const waiting = needsHumanResult.status === "fulfilled" ? needsHumanResult.value : undefined;
      const now = Date.now();
      setBadgeCounts((all) => {
        const counts = { ...all[machineId] };
        if (inbox?.items) {
          counts.unreadInbox = inbox.items.length;
          counts.unreadPartial = inbox.next !== undefined;
        }
        if (waiting?.items) counts.needsHumanIds = waiting.items.map((item) => item.accountId);
        if (snapshot?.accounts)
          counts.attentionAccounts = snapshot.accounts.filter((account) =>
            accountNeedsYou({
              account,
              capabilities: snapshot.capabilities?.[account.id] ?? [],
              needsHuman: counts.needsHumanIds?.includes(account.id),
              now,
            }),
          ).length;
        return { ...all, [machineId]: counts };
      });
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
        if (request.screen === "posts") selectWorkspace({ machineId: request.machineId });
        else selectHost(request.machineId);
        navigate(request.screen, request.target, request.machineId);
      } else if (machineId) {
        if (request.screen === "posts") selectWorkspace({ machineId });
        navigate(request.screen, request.target);
      }
    };
    show();
    window.addEventListener(SOCIAL_SCREEN_EVENT, show);
    return () => window.removeEventListener(SOCIAL_SCREEN_EVENT, show);
  }, [machineId, machines, navigate, selectHost, selectWorkspace]);
  const queryClient = useQueryClient();
  const chatTrigger = useRef<HTMLButtonElement>(null);
  const chat = useSocialChat({
    machine: machines.find((item) => item.id === machineId),
    projects: workspace.projects,
    projectId: workspace.projectId,
    cwd,
    onOpenSession,
    onSessionMount,
  });
  const chatAvailable = !!onOpenSession && !!onSessionMount;
  const turnOnSending =
    client && shell.hostOnline
      ? async () => {
          await workspace.setSending(true);
          await queryClient.invalidateQueries({ queryKey: ["social"] }).catch(() => undefined);
        }
      : undefined;
  /** A link to an item the selected project would hide shows the item's project first. */
  const openSection: SocialScreenProps["onNavigate"] = (screen, target) => {
    const projectIds = targetProjects(target);
    if (workspace.projectId && projectIds && !projectIds.includes(workspace.projectId))
      selectWorkspace({ machineId, projectId: projectIds[0] });
    navigate(screen, target);
  };
  const here = machines.find(isLocalSyncMachine);
  const thisComputer: SocialScreenProps["thisComputer"] = {
    retry: workspace.retry,
    ...(here
      ? {
          open: (screen, target) => {
            selectHost(here.id);
            navigate(screen, target, here.id);
          },
        }
      : {}),
  };
  // Hosts with retained sections stay mounted; the current Host is always included.
  const hostIds = [...new Set([machineId, ...Object.keys(sections.panels)])].filter(Boolean);

  const offline = loaded && !shell.hostOnline;
  // The status control says when the computer is offline; the last known counts stay useful then.
  const { unreadInbox, unreadPartial, attentionAccounts } = badgeCounts[machineId] ?? {};
  const navBadges: SocialNavBadges = {
    ...(unreadInbox
      ? {
          inbox: {
            count: unreadInbox,
            countLabel: unreadPartial
              ? t("{p0}+ unread", { p0: unreadInbox })
              : t("{p0} unread", { p0: unreadInbox }),
          },
        }
      : {}),
    ...(attentionAccounts
      ? {
          accounts: {
            count: attentionAccounts,
            countLabel: t("{p0} needing attention", { p0: attentionAccounts }),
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
      </Header>
      <div
        ref={row}
        {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "social-shell-navigation")}
      >
        <SocialNav
          active={sections.screen}
          onSelect={sections.navigate}
          badges={navBadges}
          compact={compactRow}
        />
        <div className="social-shell-nav-actions">
          <SocialWorkspacePicker
            machines={machines}
            machineId={machineId}
            projects={workspace.projects}
            projectId={workspace.projectId}
            onChange={(choice) => {
              setMissingNoticeHost(false);
              selectWorkspace(choice);
            }}
          />
          {machineId ? (
            <SocialStatus
              key={machineId}
              client={client}
              shell={shell}
              loading={workspace.checking}
              setSending={workspace.setSending}
              onAiStateChange={workspace.setAiStopped}
              onOpenAiRules={() => navigate("rules", { view: "ai" } satisfies SocialRulesTarget)}
            />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            label={t("Search")}
            shortcut="Mod+K"
            data-social-search-trigger=""
            onClick={() => setSearchOpen(true)}
          >
            <Search className="icon-sm" aria-hidden />
          </Button>
          {chatAvailable ? (
            <Button
              ref={chatTrigger}
              variant="secondary"
              size="sm"
              startIcon={<Bot className="icon-sm" aria-hidden />}
              aria-expanded={chat.open}
              disabled={!chat.available}
              disabledReason={
                chat.available ? undefined : t("Add a project to this computer first.")
              }
              onClick={() => (chat.open ? chat.close() : chat.openChat())}
            >
              {t("Ask AI")}
            </Button>
          ) : null}
          {chat.picking ? (
            <DropdownMenu
              anchor={chatTrigger}
              label={t("Which project is this chat for?")}
              items={workspace.projects.map((item) => ({
                kind: "item" as const,
                id: item.id,
                label: item.name,
                icon: <Folder className="icon-sm" aria-hidden />,
              }))}
              onPick={chat.pickProject}
              onClose={chat.cancelPicking}
            />
          ) : null}
        </div>
      </div>
      {missingNoticeHost ? (
        <InlineError>
          {t("This computer is no longer available in Settings → Devices & sharing.")}
        </InlineError>
      ) : null}
      {workspace.problem ? (
        <InlineError retry={{ onRetry: workspace.retry, label: t("Try again") }}>
          {workspace.problem}
        </InlineError>
      ) : null}
      {!workspace.problem && offline ? (
        <InlineMessage tone="warning" retry={{ onRetry: workspace.retry, label: t("Try again") }}>
          {shell.unreachable
            ? t("Could not reach this computer.")
            : t("Scheduling is offline. Scheduled posts and replies wait until the Host is back.")}
        </InlineMessage>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-auto">
        <div className="flex min-h-0 min-w-0 flex-auto flex-col overflow-auto">
          {/* Live streaming uses this computer alone, so it works before any Host is found. */}
          {!machineId && sections.screen === "posts" ? <LiveScreen /> : null}

          {hostIds.map((host) => {
            const panel = sections.panels[host] ?? START_PANEL;
            return (
              <SocialModelTargetContext.Provider
                key={host}
                value={{
                  machine: workspace.machines.find((item) => item.id === host),
                  cwd: host === machineId && chat.projectId ? chat.scope.cwd : "",
                }}
              >
                <HostPanels
                  machineId={host}
                  active={host === machineId}
                  screen={panel.screen}
                  target={panel.target}
                  visited={panel.visited}
                  projectId={workspace.projectFor(host)}
                  projects={workspace.projectsFor(host)}
                  shellState={workspace.shellFor(host)}
                  setup={host === machineId ? workspace.setup : undefined}
                  onNavigate={openSection}
                  thisComputer={thisComputer}
                  openChat={host === machineId && chat.available ? chat.openChat : undefined}
                  turnOnSending={host === machineId ? turnOnSending : undefined}
                />
              </SocialModelTargetContext.Provider>
            );
          })}
        </div>
        {chat.open ? (
          <SessionDiscussionPanel
            key={chat.scope.key}
            scopeKey={chat.scope.key}
            title={t("Ask AI")}
            label={t("Ask AI")}
            actions={
              client ? (
                <SocialChatLiveView
                  client={client}
                  machineId={machineId}
                  projectId={workspace.projectId}
                />
              ) : undefined
            }
            notice={
              chat.refused ? (
                <SocialChatNotice prompt={chat.refused} onDismiss={chat.dismissRefused} />
              ) : undefined
            }
            onOpen={chat.onOpen}
            onMount={chat.onMount}
            onClose={chat.close}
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
