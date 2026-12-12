import { FailureState } from "../../../shared/ui/FailureState";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useDeferredValue, useMemo, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { useDragResize } from "../../../shared/hooks/useDragResize";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { FilterTrigger } from "../../../shared/ui/FilterTrigger";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Sash } from "../../../shared/ui/Sash";
import { SearchInput, SearchInputGroup } from "../../../shared/ui/SearchInput";
import { Select } from "../../../shared/ui/Select";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { ChevronLeft, RefreshCw, Search, Settings } from "../../../shared/ui/icons";
import { useMessageThreads } from "../hooks/useMessageThreads";
import { useWindowActive } from "../hooks/useWindowActive";
import {
  DEFAULT_MESSAGE_FILTERS,
  filterThreads,
  markThreadSeen,
  messageFilterCount,
  messagingSourceLabel,
  pruneMessageFilters,
  threadKey,
  type MessageFilters,
} from "../model/messageThreads";
import { openMessagingSettings } from "../model/messagingSettings";
import type {
  MessageThread,
  MessagingAccount,
  MessagingProvider,
  ThreadMessage,
} from "../model/messagingTypes";
import { MessageThreadList } from "./MessageThreadList";
import { MessageThreadView } from "./MessageThreadView";
import { MessagesFilterMenu } from "./MessagesFilterMenu";
import { MailComposeAction } from "./MailComposeAction";

const MIN_WIDTH = 240;
const MAX_WIDTH = 420;
const DEFAULT_WIDTH = 320;
let rememberedWidth = DEFAULT_WIDTH;

/**
 * One messaging source of the Inbox (Mail, Slack): the conversations of that service's
 * accounts with a reading pane. Search, filter and selection are kept per mailbox scope. Reuses the
 * Inbox list/detail layout classes, so a narrow Inbox shows the list or the conversation with
 * a Back button. Switching services keeps this panel mounted, so the source tabs keep focus.
 */
export function MessagesPanel({
  accounts: allAccounts,
  provider,
  sourceRow,
}: {
  /** Every messaging account, also those of other services. */
  accounts: MessagingAccount[];
  provider: MessagingProvider;
  /** The Inbox source tabs, shown at the top of the list column like other sources. */
  sourceRow: ReactNode;
}) {
  useLocale();
  const active = useWindowActive();
  const accounts = useMemo(
    () => allAccounts.filter((account) => account.provider === provider),
    [allAccounts, provider],
  );
  const serviceKey = `inbox:messages:${provider}`;
  const [mailboxId, setMailboxId] = useRetainedState<string | null>(
    "inbox:messages:email:mailbox",
    null,
    "view",
  );
  const mailbox =
    provider === "email" ? accounts.find((account) => account.id === mailboxId) : undefined;
  const selectedMailboxId = mailbox?.id ?? null;
  const shownAccounts = mailbox ? [mailbox] : accounts;
  const stateKey = mailbox ? `${serviceKey}:mailbox:${mailbox.id}` : serviceKey;
  const openSettings = () => openMessagingSettings(provider);
  const { threads, failures, loading, loaded, refresh, refreshAccounts, patchThread } =
    useMessageThreads(allAccounts, provider, active, selectedMailboxId);
  const [search, setSearch] = useRetainedState(`${stateKey}:search`, "");
  // Deferred with its scope so a switch never applies another mailbox's search.
  const query = useMemo(() => ({ stateKey, search }), [stateKey, search]);
  const deferredQuery = useDeferredValue(query);
  const listSearch = deferredQuery.stateKey === stateKey ? deferredQuery.search : search;
  const [savedFilters, setFilters] = useRetainedState<MessageFilters>(
    `${stateKey}:filters`,
    DEFAULT_MESSAGE_FILTERS,
  );
  const filters = useMemo(
    () => pruneMessageFilters(savedFilters, accounts),
    [savedFilters, accounts],
  );
  const [selectedKey, setSelectedKey] = useRetainedState<string | null>(
    `${stateKey}:selected`,
    null,
  );
  // The scope whose conversation fills a narrow Inbox; another scope starts at its list.
  const [detailScope, setDetailScope] = useState<string | null>(null);
  const detailOpen = detailScope === stateKey;
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLButtonElement>(null);
  const { setPaneRef, sashProps } = useDragResize({
    min: MIN_WIDTH,
    max: () => Math.min(MAX_WIDTH, Math.round(window.innerWidth * 0.5)),
    defaultWidth: DEFAULT_WIDTH,
    initial: rememberedWidth,
    onCommit: (width) => {
      rememberedWidth = width;
    },
  });

  const visible = useMemo(
    () => filterThreads(threads, filters, listSearch),
    [threads, filters, listSearch],
  );
  const filterCount = messageFilterCount(filters);
  const narrowed = filterCount > 0 || search.trim().length > 0;
  const selected =
    threads.find((thread) => threadKey(thread) === selectedKey) ??
    (selectedKey && !loaded ? null : (visible[0] ?? null));
  const selectedAccount = selected
    ? accounts.find((account) => account.id === selected.accountId)
    : undefined;
  const accountLabels =
    !selectedMailboxId && (provider === "email" || accounts.length > 1)
      ? new Map(accounts.map((account) => [account.id, account.label || account.identity]))
      : null;
  const disconnected = shownAccounts.filter((account) => !account.connected);
  const connectedCount = shownAccounts.length - disconnected.length;
  const allFailed = connectedCount > 0 && failures.length === connectedCount;
  // One Retry reloads only the failed accounts; healthy accounts keep their threads.
  const retryFailed = () => refreshAccounts(failures.map(({ account }) => account.id));
  const failureHeadline =
    failures.length === 1
      ? t("Could not refresh {p0}.", {
          p0: failures[0].account.label || failures[0].account.identity,
        })
      : t("Could not refresh {p0} accounts.", { p0: String(failures.length) });
  const showFilter = provider !== "email" || (!selectedMailboxId && accounts.length > 1);

  const selectThread = useStableCallback((thread: MessageThread) => {
    markThreadSeen(thread);
    setSelectedKey(threadKey(thread));
    setDetailScope(stateKey);
  });
  const onSent = (thread: MessageThread, message: ThreadMessage) => {
    const patch = { preview: message.body, updatedAt: message.at || Date.now(), unread: false };
    patchThread(thread, patch);
    markThreadSeen({ ...thread, ...patch });
  };
  const resetNarrowing = () => {
    setFilters(DEFAULT_MESSAGE_FILTERS);
    setSearch("");
  };

  const listBody =
    connectedCount === 0 ? (
      <FailureState
        context="panel"
        illustration="connect-computer"
        title={
          mailbox
            ? t("{p0} is not connected.", { p0: mailbox.label || mailbox.identity })
            : provider === "email"
              ? t("No mail account connected")
              : t("No {p0} account connected", { p0: messagingSourceLabel(provider) })
        }
        description={t("Reconnect a messaging account to read its conversations.")}
        action={{ label: t("Open settings"), onClick: openSettings }}
      />
    ) : threads.length === 0 && allFailed ? (
      <FailureState
        context="panel"
        illustration="unreachable"
        description={t("Could not load messages.")}
        onRetry={retryFailed}
        retrying={loading}
      />
    ) : threads.length === 0 && !loaded ? (
      <SkeletonList
        rows={8}
        leading="icon"
        lines={2}
        trailing="text"
        density="comfortable"
        seed={5}
        className="p-1.5"
        label={t("Loading conversations…")}
      />
    ) : visible.length === 0 ? (
      narrowed ? (
        <EmptyState
          kind="filtered"
          context="panel"
          illustration="search-empty"
          description={t("No conversations match these filters.")}
          onReset={resetNarrowing}
          resetLabel={t("Clear filters")}
        />
      ) : (
        <EmptyState
          kind="empty"
          context="panel"
          illustration="chat-empty"
          description={t("No conversations yet. New messages from connected accounts appear here.")}
        />
      )
    ) : (
      <MessageThreadList
        threads={visible}
        selectedKey={selected ? threadKey(selected) : null}
        stateKey={`${stateKey}:${JSON.stringify(filters)}`}
        accountLabels={accountLabels}
        onSelect={selectThread}
      />
    );

  return (
    <div className="inbox-list-detail flex min-h-0 min-w-0 flex-1" data-detail-open={detailOpen}>
      <div
        ref={setPaneRef}
        {...surfaceAttributes(
          { variant: "page", frame: "pane", edge: "right" },
          "inbox-list-panel relative flex h-full min-h-0 shrink-0 flex-col",
        )}
      >
        {sourceRow}
        {provider === "email" && accounts.length > 0 ? (
          <div className="flex shrink-0 items-center gap-1 px-2 py-1">
            <div className="min-w-0 flex-1">
              <Select
                label={t("Account")}
                hideLabel
                fieldSize="sm"
                controlWidth="fill"
                value={selectedMailboxId ?? ""}
                options={[
                  { value: "", label: t("All mail accounts") },
                  ...accounts.map((account) => ({
                    value: account.id,
                    label:
                      account.label && account.identity && account.label !== account.identity
                        ? t("{p0} · {p1}", { p0: account.label, p1: account.identity })
                        : account.label || account.identity,
                  })),
                ]}
                onValueChange={(id) => setMailboxId(id || null)}
              />
            </div>
            <Button
              iconOnly
              variant="ghost"
              size="sm"
              label={t("Manage messaging accounts")}
              onClick={openSettings}
              className="shrink-0"
            >
              <Settings className="icon-sm" strokeWidth={1.5} />
            </Button>
            <MailComposeAction accounts={accounts} preferredAccountId={selectedMailboxId} />
          </div>
        ) : null}
        <div className="flex h-9 shrink-0 items-center gap-1 px-2">
          <SearchInputGroup appearance="field" className="min-w-0 flex-1">
            <Search
              className="pointer-events-none icon-sm shrink-0"
              strokeWidth={1.5}
              tone="secondary"
            />
            <SearchInput
              focusOwner="group"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t("Filter conversations")}
              aria-label={t("Filter conversations")}
              spellCheck={false}
              autoComplete="off"
            />
          </SearchInputGroup>
          {showFilter ? (
            <FilterTrigger
              ref={filterRef}
              label={filterCount > 0 ? t("Filter messages (filters active)") : t("Filter messages")}
              activeCount={filterCount}
              onReset={() => setFilters(DEFAULT_MESSAGE_FILTERS)}
              resetLabel={t("Clear filters")}
              aria-haspopup="menu"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen((open) => !open)}
            />
          ) : null}
          <Button
            iconOnly
            label={t("Refresh messages")}
            variant="ghost"
            size="sm"
            type="button"
            disabled={loading}
            loading={
              loading && !(threads.length === 0 && (allFailed || !loaded)) && failures.length === 0
            }
            onClick={refresh}
            className="shrink-0"
          >
            <RefreshCw className="icon-sm" strokeWidth={1.5} />
          </Button>
        </div>
        {failures.length > 0 && !(threads.length === 0 && allFailed) ? (
          <div className="flex shrink-0 flex-col gap-1 px-3 py-1">
            <InlineMessage
              tone="warning"
              retry={{ onRetry: retryFailed, pending: loading }}
              extra={
                <ErrorDetails
                  title={failureHeadline}
                  detail={failures
                    .map(({ account, error }) => `${account.label || account.identity}: ${error}`)
                    .join("\n")}
                />
              }
            >
              {failureHeadline}
            </InlineMessage>
          </div>
        ) : null}
        {connectedCount > 0 && disconnected.length > 0 ? (
          <div className="flex shrink-0 flex-col gap-1 px-3 py-1">
            <InlineMessage
              tone="neutral"
              live="off"
              action={{ label: t("Open settings"), onClick: openSettings }}
            >
              {disconnected.length === 1
                ? t("{p0} is not connected.", {
                    p0: disconnected[0].label || disconnected[0].identity,
                  })
                : t("{p0} accounts are not connected.", { p0: String(disconnected.length) })}
            </InlineMessage>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{listBody}</div>
        <Sash
          {...sashProps}
          appearance="hidden"
          label={t("Resize conversation list")}
          className="absolute inset-y-0 end-0"
        />
      </div>
      <div className="inbox-detail-pane flex min-h-0 min-w-0 flex-1 flex-col">
        <div
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "inbox-detail-back shrink-0 px-2 py-1",
          )}
        >
          <Button
            variant="ghost"
            size="sm"
            startIcon={<ChevronLeft className="icon-sm" strokeWidth={1.5} />}
            onClick={() => setDetailScope(null)}
          >
            {t("Back")}
          </Button>
        </div>
        <div className="min-h-0 min-w-0 flex-1">
          {selected ? (
            <MessageThreadView
              key={threadKey(selected)}
              thread={selected}
              account={selectedAccount}
              onSent={onSent}
            />
          ) : (
            <div className="flex h-full min-h-0 flex-col">
              <EmptyState
                context="page"
                illustration="chat-empty"
                title={t("Select a conversation")}
                description={t("Pick a conversation from the list to read and reply.")}
              />
            </div>
          )}
        </div>
      </div>
      {showFilter && filterOpen ? (
        <MessagesFilterMenu
          anchor={filterRef}
          accounts={shownAccounts}
          filters={filters}
          onChange={setFilters}
          onManageAccounts={openSettings}
          onClose={() => setFilterOpen(false)}
        />
      ) : null}
    </div>
  );
}
