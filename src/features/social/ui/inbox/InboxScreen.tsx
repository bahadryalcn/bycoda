import type { InboxItem } from "./inboxTypes";
import {
  dismissReplyDraft,
  pendingReplyDraftsByThread,
  useDismissedReplyDrafts,
} from "../../model/socialAttention";
import { DropdownMenu, type DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { Sash } from "../../../../shared/ui/Sash";
import { useRef, useState, type CSSProperties } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Button } from "../../../../shared/ui/Button";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { RefreshCw, MoreHorizontal, ArrowLeft } from "../../../../shared/ui/icons";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { socialQueryScope } from "../../model/socialQuery";
import type { SocialScreenProps } from "../shell/screens";
import { inboxApi } from "./inboxApi";
import { matchesInboxText } from "./inboxRefresh";
import { InboxFilters } from "./InboxFilters";
import { InboxList } from "./InboxList";
import { UnreadableNotice } from "./InboxNotices";
import { ConversationView } from "./ConversationView";
import { MentionsList } from "./MentionsList";
import type { InboxFilterState, InboxGroupMode, InboxKindTab } from "./inboxTypes";
import {
  useInboxAccounts,
  useInboxInvalidate,
  useInboxList,
  usePendingReplies,
} from "./useInboxData";
import { SnapchatNewChat } from "./SnapchatNewChat";
import "./inbox.css";

const NO_FILTER: InboxFilterState = { status: "all", accountId: "", query: "" };

/** A thread id passed in by navigation (for example from a notification or the shell). */
function targetThreadId(target: unknown): string | undefined {
  if (!target || typeof target !== "object" || !("threadId" in target)) return undefined;
  return typeof target.threadId === "string" ? target.threadId : undefined;
}

function targetFilter(target: unknown): InboxFilterState {
  return target &&
    typeof target === "object" &&
    "accountId" in target &&
    typeof target.accountId === "string"
    ? { ...NO_FILTER, accountId: target.accountId }
    : NO_FILTER;
}

function targetKind(target: unknown): InboxKindTab | undefined {
  if (!target || typeof target !== "object" || !("kind" in target)) return undefined;
  return target.kind === "all" ||
    target.kind === "comment" ||
    target.kind === "message" ||
    target.kind === "mention"
    ? target.kind
    : undefined;
}

/** Unified inbox: filters, one list of comments and messages, the selected conversation and a reply box. */
export function InboxScreen(props: SocialScreenProps) {
  return <HostInboxScreen key={socialQueryScope(props.client).join(":")} {...props} />;
}

function HostInboxScreen({ client, projectId, active, target, onNavigate }: SocialScreenProps) {
  useLocale();
  const api = inboxApi(client);
  const invalidate = useInboxInvalidate(client);
  const snapshot = useInboxAccounts(client, active);
  const [filter, setFilter] = useState(() => targetFilter(target));
  const [menuOpen, setMenuOpen] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [mentionRefresh, setMentionRefresh] = useState(0);
  const [detail, setDetail] = useState(!!targetThreadId(target));
  const [direct, setDirect] = useState(targetThreadId(target));
  const [width, setWidth] = useState(320);
  const start = useRef(320);
  const menu = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // Dismiss is shared across Inbox and Overview per retained Host. The API has no draft deletion verb.
  const dismissed = useDismissedReplyDrafts(client);
  const [kindTab, setKindTab] = useState<InboxKindTab>(() => targetKind(target) ?? "all");
  const [groupMode, setGroupMode] = useState<InboxGroupMode>("all");
  const [chosen, setChosen] = useState<string | undefined>(() => targetThreadId(target));
  const [pinnedItem, setPinnedItem] = useState<InboxItem>();
  const [lastTarget, setLastTarget] = useState(target);
  // Retained screens receive navigation occurrences without remounting reply drafts.
  if (target !== lastTarget) {
    setLastTarget(target);
    if (target) {
      const id = targetThreadId(target);
      setDirect(id);
      setDetail(!!id);
      setFilter(targetFilter(target));
      setKindTab(targetKind(target) ?? "all");
      setChosen(id);
    }
  }
  /** A translated sentence about the last failed settings or check action; empty when none failed. */
  const [failedChecks, setFailedChecks] = useState<string[]>([]);
  const [settingsProblem, setSettingsProblem] = useState("");
  const [checking, setChecking] = useState(false);
  const [savingRefresh, setSavingRefresh] = useState(false);

  const autoRefresh = snapshot.data?.pollingEnabled;
  const mentions = kindTab === "mention";
  const pending = usePendingReplies(client, projectId, active && !mentions, autoRefresh === true);
  const drafts = pendingReplyDraftsByThread(
    (pending.data?.pages ?? []).flatMap((page) => page.drafts),
    { projectId, dismissed },
  );
  const list = useInboxList(client, filter, {
    enabled: active && !mentions,
    refresh: active && !mentions && autoRefresh === true,
  });
  const loadedItems = list.data?.pages.flatMap((page) => page.items) ?? [];
  const needle = filter.query.trim().toLocaleLowerCase();
  // Preview the Host's unified text match over already loaded rows until its full search returns.
  const items =
    list.isPlaceholderData && needle
      ? loadedItems.filter((item) => matchesInboxText(item, needle))
      : loadedItems;
  const visibleItems =
    kindTab === "all" || kindTab === "mention"
      ? items
      : items.filter((item) => item.kind === kindTab);
  const unreadable = list.data?.pages[0]?.unreadable ?? [];
  const accounts = snapshot.data?.accounts ?? [];
  const snapchatMembers = projectId
    ? accounts.filter(
        (account) =>
          account.platform === "snapchat" &&
          account.accountType === "member" &&
          account.connection === "browser" &&
          !account.paused &&
          account.grants[projectId]?.includes("draft") &&
          account.grants[projectId]?.includes("message") &&
          snapshot.data?.capabilities[account.id]?.some(
            (row) => row.operation === "message.start" && row.status === "available",
          ),
      )
    : [];
  const names = Object.fromEntries(accounts.map((account) => [account.id, account.name]));
  const accountOptions = accounts.map((account) => ({ value: account.id, label: account.name }));
  const filtered =
    filter.status !== "all" ||
    filter.accountId !== "" ||
    filter.query.trim() !== "" ||
    kindTab !== "all";
  const selectedId =
    direct !== chosen && filtered && !visibleItems.some((row) => row.threadId === chosen)
      ? undefined
      : chosen;
  const listedItem = visibleItems.find((item) => item.threadId === selectedId);
  const selectedItem = listedItem ?? (pinnedItem?.threadId === selectedId ? pinnedItem : undefined);
  // The list is only trusted to say a conversation is gone once every page is loaded and no
  // refresh is in flight; a not-yet-listed navigation target is kept until it has been seen.
  const listSettled =
    list.isSuccess && !list.isPlaceholderData && !list.isFetching && !list.hasNextPage;
  // Selection is pinned in state, so a refresh that reorders rows never swaps the open
  // conversation. It only moves when nothing is open yet or the open one left the list.
  if (selectedId === undefined) {
    if (!chosen && visibleItems[0]) setChosen(visibleItems[0].threadId);
  } else if (listedItem) {
    if (pinnedItem !== listedItem) setPinnedItem(listedItem);
  } else if (!filtered && listSettled && pinnedItem?.threadId === selectedId) {
    setPinnedItem(undefined);
    setChosen(visibleItems[0]?.threadId);
  }

  const changeScope = () => {
    setDirect(undefined);
    setDetail(false);
  };
  const reset = () => {
    changeScope();
    setFilter(NO_FILTER);
    setKindTab("all");
    setGroupMode("all");
  };
  const toggleAutoRefresh = async (next: boolean) => {
    setSavingRefresh(true);
    setSettingsProblem("");
    try {
      await api.setAutoRefresh(next);
      await invalidate({ reference: true });
    } catch {
      setSettingsProblem(t("Could not change auto-refresh. Try again."));
    } finally {
      setSavingRefresh(false);
    }
  };

  // Asks each connected account for new activity, then reloads the list. Failures are counted, not hidden.
  const checkNow = async () => {
    setChecking(true);
    setSettingsProblem("");
    try {
      const results = await Promise.allSettled(
        accounts
          .filter((account) => account.connected)
          .map((account) => client.request("inbox.sync", { accountId: account.id })),
      );
      const failed = accounts
        .filter((a) => a.connected)
        .filter((_, index) => results[index].status === "rejected");
      setFailedChecks(failed.map((account) => account.id));
      await invalidate({ reference: true });
    } finally {
      setChecking(false);
    }
  };

  const connected = accounts.some((account) => account.connected);
  const noAccounts = !!snapshot.data && !accounts.length;
  const empty =
    !mentions &&
    !visibleItems.length &&
    !selectedId &&
    !list.hasNextPage &&
    !list.isPending &&
    !list.isPlaceholderData;
  const initialFailure =
    (snapshot.isError && !snapshot.data) || (!mentions && list.isError && !list.data);
  const check = () =>
    void checkNow().catch(() => setSettingsProblem(t("Could not load the inbox. Try again.")));
  const overflow: DropdownMenuItem[] = [
    {
      kind: "item",
      id: "auto",
      label: t("Auto-refresh"),
      checked: autoRefresh === true,
      selectionRole: "checkbox",
      disabled: savingRefresh || autoRefresh === undefined,
    },
  ];
  if (snapchatMembers.length)
    overflow.push({ kind: "item", id: "chat", label: t("New Snapchat chat") });
  if (pending.hasNextPage && !mentions)
    overflow.push({
      kind: "item",
      id: "drafts",
      label: t("Load older drafts"),
      disabled: pending.isFetchingNextPage,
    });
  if (empty && !filtered && connected)
    overflow.push({ kind: "item", id: "mentions", label: t("Mentions") });
  const choose = (id: string) => {
    setMenuOpen(false);
    if (id === "auto") void toggleAutoRefresh(!autoRefresh).catch(() => undefined);
    if (id === "chat") setChatOpen(true);
    if (id === "drafts") void pending.fetchNextPage().catch(() => undefined);
    if (id === "mentions") {
      changeScope();
      setKindTab("mention");
    }
  };
  const resize = (delta: number) => {
    const sign = body.current && getComputedStyle(body.current).direction === "rtl" ? -1 : 1;
    setWidth(Math.max(230, Math.min(450, start.current + sign * delta)));
  };
  const showFilters = !initialFailure && !empty && !!snapshot.data;
  const failedNames = failedChecks.filter(
    (id) => names[id] && !unreadable.some((a) => a.accountId === id),
  );
  const draftIds = new Set(
    items
      .filter((item) => {
        const draft = drafts.get(item.threadId);
        return draft && !draft.reviewReason && draft.accountId === item.accountId;
      })
      .map((item) => item.threadId),
  );
  return (
    <section className="inbox-screen" aria-label={t("Inbox")}>
      {!noAccounts && snapshot.data && (
        <div className="inbox-toolbar">
          {showFilters && (
            <InboxFilters
              value={filter}
              accounts={accountOptions}
              kind={kindTab}
              setKind={(kind) => {
                changeScope();
                setKindTab(kind);
              }}
              grouped={groupMode === "by_post"}
              setGrouped={(value) => setGroupMode(value ? "by_post" : "all")}
              onChange={(next) => {
                changeScope();
                setFilter(next);
              }}
            />
          )}
          <div className="inbox-toolbar-end">
            {mentions ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setMentionRefresh((n) => n + 1)}
                collapseLabel="container"
                startIcon={<RefreshCw className="icon-sm" aria-hidden />}
              >
                {t("Refresh")}
              </Button>
            ) : connected && showFilters ? (
              <Button
                variant="ghost"
                size="sm"
                startIcon={<RefreshCw className="icon-sm" aria-hidden />}
                loading={checking}
                collapseLabel="container"
                loadingLabel={t("Checking…")}
                onClick={check}
              >
                {t("Check now")}
              </Button>
            ) : null}
            <Button
              ref={menu}
              variant="ghost"
              size="sm"
              iconOnly
              label={t("Inbox options")}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen(!menuOpen)}
            >
              <MoreHorizontal className="icon-sm" aria-hidden />
            </Button>
            {menuOpen && (
              <DropdownMenu
                anchor={menu}
                returnFocusRef={menu}
                label={t("Inbox options")}
                items={overflow}
                onPick={choose}
                onClose={() => setMenuOpen(false)}
              />
            )}
          </div>
        </div>
      )}
      {projectId && (
        <SnapchatNewChat
          key={projectId}
          open={chatOpen && active}
          onClose={() => setChatOpen(false)}
          client={client}
          accounts={snapchatMembers}
          projectId={projectId}
          enabled={snapshot.data?.sendingEnabled === true}
        />
      )}
      {settingsProblem && <InlineError>{settingsProblem}</InlineError>}
      {!mentions && failedNames.length > 0 && (
        <InlineError
          action={
            unreadable.length
              ? undefined
              : {
                  label: t("Manage accounts"),
                  onClick: () =>
                    onNavigate(
                      "accounts",
                      failedNames.length === 1
                        ? { accountId: failedNames[0], accountSection: "connection" }
                        : undefined,
                    ),
                }
          }
        >
          {t("Could not check {p0}.", { p0: failedNames.map((id) => names[id]).join(", ") })}
        </InlineError>
      )}
      {!mentions && (
        <UnreadableNotice
          accounts={unreadable}
          names={names}
          action={{
            label: t("Manage accounts"),
            onClick: () =>
              onNavigate(
                "accounts",
                unreadable.length === 1
                  ? { accountId: unreadable[0].accountId, accountSection: "connection" }
                  : undefined,
              ),
          }}
        />
      )}
      {snapshot.isError && (
        <InlineError
          retry={{
            pending: snapshot.isFetching,
            onRetry: () => void snapshot.refetch().catch(() => undefined),
          }}
        >
          {t("Could not load accounts. Try again.")}
        </InlineError>
      )}
      {!mentions && list.isError && (
        <InlineError
          retry={{
            label: t("Try again"),
            pending: list.isFetching,
            onRetry: () => void list.refetch().catch(() => undefined),
          }}
        >
          {t("Could not load the inbox. Try again.")}
        </InlineError>
      )}
      {!mentions && pending.isError && (
        <InlineError
          retry={{
            pending: pending.isFetching,
            onRetry: () => void pending.refetch().catch(() => undefined),
          }}
        >
          {t("Could not load reply drafts.")}
        </InlineError>
      )}
      {initialFailure ? null : snapshot.isPending ? (
        <Skeleton
          label={t("Loading accounts…")}
          placeholder={<SkeletonList rows={4} leading="avatar" />}
        />
      ) : noAccounts ? (
        <EmptyState
          context="page"
          illustration="connect-computer"
          title={t("No accounts yet")}
          description={t("Add an account to read messages and comments.")}
          action={{
            label: t("Connect account"),
            onClick: () => onNavigate("accounts", { connect: true }),
          }}
        />
      ) : mentions ? (
        <MentionsList
          key={filter.accountId}
          client={client}
          accounts={accounts}
          capabilities={snapshot.data?.capabilities}
          accountId={filter.accountId}
          query={filter.query}
          refresh={mentionRefresh}
          onReset={() => setFilter(NO_FILTER)}
          onNavigate={onNavigate}
        />
      ) : empty ? (
        list.isError || snapshot.isError || (unreadable.length && !filtered) ? null : !connected ? (
          <EmptyState
            context="page"
            illustration="connect-computer"
            title={t("No account connected")}
            description={t("Connect an account to check for new conversations.")}
            action={{ label: t("Manage accounts"), onClick: () => onNavigate("accounts") }}
          />
        ) : filtered ? (
          <EmptyState
            kind="filtered"
            context="page"
            description={t("No conversations match these filters.")}
            onReset={reset}
            resetLabel={t("Clear filters")}
          />
        ) : (
          <EmptyState
            context="page"
            illustration="chat-empty"
            title={t("No conversations yet")}
            description={t("New messages and comments appear here.")}
            onRetry={check}
            retryLabel={t("Check now")}
            retrying={checking}
          />
        )
      ) : !visibleItems.length && list.hasNextPage && !selectedId ? (
        <Button
          variant="secondary"
          loading={list.isFetchingNextPage}
          onClick={() => void list.fetchNextPage().catch(() => undefined)}
        >
          {t("Load more")}
        </Button>
      ) : (
        <div
          ref={body}
          className="inbox-body"
          data-detail={(detail && !!selectedId) || undefined}
          data-single={!selectedId || undefined}
          style={{ "--inbox-list-width": width + "px" } as CSSProperties}
        >
          <div className="inbox-column">
            <InboxList
              items={visibleItems}
              selectedId={selectedId}
              draftIds={draftIds}
              stateKey={[
                ...socialQueryScope(client),
                filter.accountId,
                filter.status,
                kindTab,
                groupMode,
              ].join(":")}
              groupMode={kindTab === "message" ? "all" : groupMode}
              loading={list.isPending || (list.isPlaceholderData && !visibleItems.length)}
              hasMore={!list.isPlaceholderData && list.hasNextPage}
              loadingMore={list.isFetchingNextPage}
              onSelect={(id) => {
                setDirect(undefined);
                setChosen(id);
                setDetail(true);
                requestAnimationFrame(() =>
                  body.current?.querySelector<HTMLButtonElement>(".inbox-back button")?.focus(),
                );
              }}
              onMore={() => void list.fetchNextPage().catch(() => undefined)}
            />
          </div>
          <Sash
            orientation="vertical"
            label={t("Resize conversations")}
            min={230}
            max={450}
            value={width}
            onResizeStart={() => {
              start.current = width;
            }}
            onResize={resize}
            onResizeEnd={(delta, info) =>
              info.cancelled ? setWidth(start.current) : resize(delta)
            }
            onReset={() => setWidth(320)}
          />
          <div className="inbox-detail">
            <div className="inbox-back">
              <Button
                variant="ghost"
                size="sm"
                startIcon={<ArrowLeft className="icon-sm rtl:-scale-x-100" aria-hidden />}
                onClick={() => {
                  setDetail(false);
                  requestAnimationFrame(() =>
                    body.current
                      ?.querySelector<HTMLButtonElement>('.inbox-row[aria-current="true"]')
                      ?.focus(),
                  );
                }}
              >
                {t("Back")}
              </Button>
            </div>
            {selectedId && (
              <ConversationView
                key={selectedId}
                client={client}
                threadId={selectedId}
                item={selectedItem}
                accountName={selectedItem ? names[selectedItem.accountId] : undefined}
                pendingDraft={drafts.get(selectedId)}
                onDismiss={(id) => dismissReplyDraft(client, id)}
                onNavigate={onNavigate}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
