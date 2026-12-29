import { redactDiagnosticText } from "@bycoda/account-contracts";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { useEffect, useRef, useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FilterTrigger } from "../../../../shared/ui/FilterTrigger";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Popover } from "../../../../shared/ui/Popover";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { FilePlus, ListBullet, Plus, Search, ShieldOff, X, Zap } from "../../../../shared/ui/icons";
import type { AudienceFilter, SocialList, SocialPerson } from "../../model/audience";
import type { SocialPeopleTarget, SocialScreenProps } from "../shell/screens";
import { BulkBar } from "./BulkBar";
import { CollectionHeader } from "./CollectionHeader";
import { BulkDialog, type BulkAction } from "./BulkDialogs";
import { FindPeopleDialog } from "./FindPeopleDialog";
import { ImportDialog } from "./ImportDialog";
import { ListDialog } from "./ListDialog";
import { ListPicker } from "./ListPicker";
import { PeopleTable } from "./PeopleTable";
import { PersonPanel } from "./PersonPanel";
import { SegmentBuilder } from "./SegmentBuilder";
import { SegmentFilterFields } from "./SegmentFilterFields";
import {
  listMemberLimitReason,
  removeFromList,
  suppressPeople,
  type BulkResult,
} from "./audienceBulk";
import { deleteCollection } from "./collectionDelete";
import { activeFilterCount, collectionKind, listDisplayName } from "./audienceModel";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useAudienceData } from "./useAudienceData";
import "./audience.css";

type Dialog =
  | { kind: "find" }
  | { kind: "import" }
  | { kind: "newList" }
  | { kind: "smartList"; initialFilter?: AudienceFilter }
  | { kind: "editList"; list: SocialList }
  | { kind: "editSmartList"; list: SocialList }
  | { kind: "bulk"; action: BulkAction };

/** People: who you reach, the lists and smart lists they belong to, and each person's details. */
export function AudienceScreen({
  client,
  onNavigate,
  projectId,
  projects,
  active,
  target,
  openChat,
}: SocialScreenProps) {
  const [listId, setListId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [quickFilter, setQuickFilter] = useState<AudienceFilter>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const [activePersonId, setActivePersonId] = useState<string>();
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState<string>();
  const [noticeTone, setNoticeTone] = useState<"success" | "warning" | "info">("success");
  const [bulkBusy, setBulkBusy] = useState(false);
  const [optOutFailures, setOptOutFailures] = useState<
    (BulkResult["failed"][number] & { name: string })[]
  >([]);
  const [error, setError] = useState<string>();
  const filterButton = useRef<HTMLButtonElement>(null);
  const consumedTarget = useRef<unknown>(undefined);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const data = useAudienceData(client, { listId, query, filter: quickFilter });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Consume each deep-link navigation target once so switching back never re-opens an old person or list.
  useEffect(() => {
    if (!target || target === consumedTarget.current) return;
    consumedTarget.current = target;
    const peopleTarget = target as SocialPeopleTarget;
    if (typeof peopleTarget.listId === "string") setListId(peopleTarget.listId);
    if (typeof peopleTarget.personId === "string") setActivePersonId(peopleTarget.personId);
  }, [target]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clear transient notices when leaving the screen so stale banners never greet the person on return.
  useEffect(() => {
    if (!active) setNotice(undefined);
  }, [active]);

  const activeList = data.lists.find((list) => list.id === listId);
  const isSmartList = activeList ? collectionKind(activeList) === "segment" : false;
  const selectedIds = [...selected];
  const memberLimitReason = listMemberLimitReason(selected.size);
  const people: SocialPerson[] = data.people;
  const quickFilterCount = isSmartList ? 0 : activeFilterCount(quickFilter);
  const connectedPlatforms = [...new Set(data.accounts.map((account) => account.platform))];

  /** Empties the selection and says so, so people never lose a selection without being told why. */
  function dropSelection(reason: string) {
    if (!selected.size) return;
    setSelected(new Set());
    setNoticeTone("info");
    setNotice(reason);
  }

  function selectList(next: string | null) {
    if (next !== listId) {
      dropSelection(t("Selection cleared because you opened another list."));
      setFilterOpen(false);
    }
    setListId(next);
    setActivePersonId(undefined);
  }

  function changeQuery(next: string) {
    if (next.trim() !== query.trim())
      dropSelection(t("Selection cleared because the search changed."));
    setQuery(next);
  }

  function changeQuickFilter(next: AudienceFilter) {
    dropSelection(t("Selection cleared because the filters changed."));
    setQuickFilter(next);
  }

  function clearQuickFilter() {
    if (!quickFilterCount) return;
    dropSelection(t("Selection cleared because the filters changed."));
    setQuickFilter({});
    setFilterOpen(false);
  }

  function editCollection(list: SocialList) {
    if (list.system) return;
    setDialog(
      collectionKind(list) === "segment"
        ? { kind: "editSmartList", list }
        : { kind: "editList", list },
    );
  }

  async function removeCollection(list: SocialList) {
    setError(undefined);
    try {
      const outcome = await deleteCollection(client, confirm, list);
      if (outcome !== "deleted") return;
      if (list.id === listId) {
        setListId(null);
        setSelected(new Set());
        setActivePersonId(undefined);
      }
      setNoticeTone("success");
      setNotice(t("Deleted {p0}.", { p0: listDisplayName(list) }));
      data.reload();
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    }
  }

  function toggle(personId: string) {
    setNotice(undefined);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(personId)) next.delete(personId);
      else next.add(personId);
      return next;
    });
  }

  function toggleAll(personIds: readonly string[], checked: boolean) {
    setNotice(undefined);
    setSelected((current) => {
      const next = new Set(current);
      for (const id of personIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  }

  function removePeopleFromView(personIds: readonly string[]) {
    data.removePeople(personIds);
    setSelected((current) => new Set([...current].filter((id) => !personIds.includes(id))));
  }

  async function removeSelectedFromList() {
    if (!activeList || activeList.kind !== "static" || bulkBusy || memberLimitReason) return;
    const ok = await confirm({
      title: t("Remove from this list?"),
      message: t("The selected people stay in People and in any other list."),
      confirmLabel: t("Remove"),
      danger: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    setError(undefined);
    try {
      const changed = await removeFromList(client, activeList.id, selectedIds);
      setNoticeTone("success");
      setNotice(
        t("{p0} removed from {p1}", {
          p0: formatNumber(changed),
          p1: activeList.name,
        }),
      );
      setSelected(new Set());
      data.reload();
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      setBulkBusy(false);
    }
  }

  async function optOutSelected(ids = selectedIds) {
    if (bulkBusy || !ids.length) return;
    const ok = await confirm({
      title: t("Stop contacting these people?"),
      message: t("They will not be sent any message on any channel. Nothing is deleted."),
      confirmLabel: t("Opt out"),
      danger: true,
    });
    if (!ok) return;
    setBulkBusy(true);
    setError(undefined);
    try {
      const result = await suppressPeople(client, ids);
      setNoticeTone(result.failed.length ? "warning" : "success");
      setNotice(
        result.failed.length
          ? t("{p0} people opted out, {p1} could not be updated", {
              p0: formatNumber(result.done),
              p1: formatNumber(result.failed.length),
            })
          : t("{p0} people opted out", { p0: formatNumber(result.done) }),
      );
      const failed = new Set(result.failed.map((item) => item.personId));
      setOptOutFailures(
        result.failed.map((item) => ({
          ...item,
          name:
            people.find((person) => person.id === item.personId)?.name ??
            optOutFailures.find((previous) => previous.personId === item.personId)?.name ??
            item.personId,
        })),
      );
      setSelected(
        (current) => new Set([...current].filter((id) => !ids.includes(id) || failed.has(id))),
      );
      data.reload();
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      setBulkBusy(false);
    }
  }

  const openAccounts = () => onNavigate("accounts", { connect: true });
  const openCollectRules = () => onNavigate("rules", { kind: "collect" });
  const openSeriesRules = () => onNavigate("rules", { kind: "series", openNew: true });

  const noAccounts = data.accounts.length === 0;
  const noneConnected =
    !noAccounts && data.accounts.every((account) => account.connected === false);
  const searching = query.trim() !== "";
  const filtered = searching || quickFilterCount > 0;
  const hasAnyLists = data.lists.length > 0;
  const completelyEmpty =
    !data.loading && !data.error && !people.length && !filtered && !listId && !hasAnyLists;
  const emptyWithLists =
    !data.loading && !data.error && !people.length && !filtered && !listId && hasAnyLists;
  const showToolbar = !completelyEmpty;
  const showSearchAndFilter = people.length > 0 || filtered || Boolean(listId);

  const bulkItems = [
    {
      kind: "item" as const,
      id: "list",
      label: t("Add to list…"),
      icon: <ListBullet className="icon-sm" aria-hidden="true" />,
    },
    {
      kind: "item" as const,
      id: "tag",
      label: t("Add a tag…"),
      icon: <Plus className="icon-sm" aria-hidden="true" />,
    },
    {
      kind: "item" as const,
      id: "sequence",
      label: t("Add to series…"),
      icon: <Zap className="icon-sm" aria-hidden="true" />,
    },
    ...(activeList?.kind === "static"
      ? [
          {
            kind: "item" as const,
            id: "remove",
            label: t("Remove from this list"),
            icon: <X className="icon-sm" aria-hidden="true" />,
            disabled: Boolean(memberLimitReason),
            description: memberLimitReason,
          },
        ]
      : []),
    {
      kind: "item" as const,
      id: "optout",
      label: t("Stop contacting…"),
      icon: <ShieldOff className="icon-sm" aria-hidden="true" />,
      danger: true,
    },
  ];

  function pickBulk(id: string) {
    if (id === "list" || id === "tag" || id === "sequence") setDialog({ kind: "bulk", action: id });
    else if (id === "remove") void removeSelectedFromList().catch(() => undefined);
    else if (id === "optout")
      void optOutSelected().catch((err: unknown) =>
        setError(presentRemoteError(err, { explicit: true })),
      );
  }

  function saveFilterAsSmartList() {
    setFilterOpen(false);
    setDialog({
      kind: "smartList",
      initialFilter: {
        ...quickFilter,
        ...(searching ? { query: query.trim() } : {}),
      },
    });
  }

  const aiPrompt = t("Find people who commented on my recent posts and add them to Commenters");

  function renderEmptyListState() {
    if (searching && quickFilterCount > 0) {
      return (
        <EmptyState
          kind="filtered"
          context="panel"
          title={t("No one matches")}
          description={t("Try clearing your search or filters.")}
          onReset={() => {
            changeQuery("");
            clearQuickFilter();
          }}
          resetLabel={t("Clear search and filters")}
        />
      );
    }
    if (searching) {
      return (
        <EmptyState
          kind="filtered"
          context="panel"
          title={t("No one matches this search.")}
          onReset={() => changeQuery("")}
          resetLabel={t("Clear search")}
        />
      );
    }
    if (quickFilterCount > 0) {
      return (
        <EmptyState
          kind="filtered"
          context="panel"
          title={t("No one matches these filters.")}
          onReset={clearQuickFilter}
          resetLabel={t("Clear filters")}
        />
      );
    }
    if (activeList && collectionKind(activeList) === "segment") {
      return (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("No one matches this smart list yet.")}
          description={t("It fills itself as people match its conditions.")}
          action={{
            label: t("Edit smart list"),
            onClick: () => editCollection(activeList),
          }}
        />
      );
    }
    if (activeList && collectionKind(activeList) === "commenters") {
      return (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("No commenters yet.")}
          description={t("People who comment on your posts appear here once the rule is on.")}
          action={{
            label: t("Open rules"),
            onClick: openCollectRules,
          }}
          secondaryAction={{
            label: t("Show all people"),
            onClick: () => selectList(null),
          }}
        />
      );
    }
    if (activeList) {
      return (
        <EmptyState
          kind="empty"
          context="panel"
          illustration={false}
          title={t("This list is empty.")}
          description={t("Add people from All people, or fill it with a rule.")}
          action={{
            label: t("Show all people"),
            onClick: () => selectList(null),
          }}
        />
      );
    }
    return (
      <EmptyState
        kind="empty"
        context="panel"
        illustration={false}
        title={t("No people yet")}
        description={t("Find people who engage with your posts, or import a file.")}
        action={
          noAccounts || noneConnected
            ? { label: t("Connect account"), onClick: openAccounts }
            : { label: t("Import people"), onClick: () => setDialog({ kind: "import" }) }
        }
        secondaryAction={
          !noAccounts && !noneConnected && openChat
            ? { label: t("Ask AI"), onClick: () => openChat(aiPrompt) }
            : undefined
        }
      />
    );
  }

  return (
    <section className="audience-screen" aria-label={t("People")}>
      {showToolbar ? (
        <div className="audience-toolbar">
          <div className="audience-toolbar-filters">
            <ListPicker
              lists={data.lists}
              selectedId={listId}
              onSelect={selectList}
              onNewList={() => setDialog({ kind: "newList" })}
              onNewSmartList={() => setDialog({ kind: "smartList" })}
            />
            {showSearchAndFilter ? (
              <>
                <div className="audience-search">
                  <SearchInput
                    appearance="field"
                    aria-label={t("Search people")}
                    placeholder={t("Search by name")}
                    value={query}
                    onChange={(event) => changeQuery(event.target.value)}
                    clearable
                  />
                </div>
                {!isSmartList ? (
                  <>
                    <FilterTrigger
                      ref={filterButton}
                      label={t("Filter people")}
                      tooltip={
                        quickFilterCount > 0
                          ? t("Filter people ({p0} active)", {
                              p0: formatNumber(quickFilterCount),
                            })
                          : t("Filter people")
                      }
                      activeCount={quickFilterCount}
                      aria-haspopup="dialog"
                      aria-expanded={filterOpen}
                      onReset={clearQuickFilter}
                      resetLabel={t("Clear filters")}
                      onClick={() => setFilterOpen((open) => !open)}
                    />
                    {filterOpen ? (
                      <Popover
                        anchor={filterButton}
                        kind="dialog"
                        variant="panel"
                        flow="scroll"
                        align="start"
                        width={360}
                        aria-label={t("Filter people")}
                        onDismiss={() => setFilterOpen(false)}
                      >
                        <div className="audience-stack">
                          <SegmentFilterFields
                            value={quickFilter}
                            onChange={changeQuickFilter}
                            connectedPlatforms={connectedPlatforms}
                            showQuery={false}
                          />
                          {quickFilterCount > 0 ? (
                            <div className="audience-row audience-between">
                              <Button variant="ghost" size="sm" onClick={clearQuickFilter}>
                                {t("Clear filters")}
                              </Button>
                              <Button variant="secondary" size="sm" onClick={saveFilterAsSmartList}>
                                {t("Save as smart list…")}
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      </Popover>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : null}
          </div>
          <div className="audience-toolbar-actions">
            {!noAccounts ? (
              <Button
                variant="ghost"
                size="sm"
                startIcon={<FilePlus className="icon-sm" aria-hidden="true" />}
                onClick={() => setDialog({ kind: "import" })}
              >
                {t("Import")}
              </Button>
            ) : null}
            {noAccounts ? (
              <Button variant="primary" size="sm" onClick={openAccounts}>
                {t("Connect account")}
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                startIcon={<Search className="icon-sm" aria-hidden="true" />}
                onClick={() => setDialog({ kind: "find" })}
              >
                {t("Find people")}
              </Button>
            )}
          </div>
        </div>
      ) : null}

      {notice ? <InlineMessage tone={noticeTone}>{notice}</InlineMessage> : null}
      {optOutFailures.length ? (
        <section aria-label={t("Result")}>
          <ul className="audience-list">
            {optOutFailures.map(({ personId, name, reason }) => (
              <li key={personId}>
                <InlineError details={redactDiagnosticText(reason)}>
                  {t("{p0}: {p1}", { p0: name, p1: t("Failed") })}
                </InlineError>
              </li>
            ))}
          </ul>
          <Button
            variant="link"
            size="sm"
            loading={bulkBusy}
            onClick={() => {
              void optOutSelected(optOutFailures.map(({ personId }) => personId)).catch(
                () => undefined,
              );
            }}
          >
            {t("Retry")}
          </Button>
        </section>
      ) : null}
      {error ? (
        <InlineError details={error}>{t("Could not complete this action.")}</InlineError>
      ) : null}

      <div className="audience-main">
        <CollectionHeader
          list={activeList}
          onEdit={editCollection}
          onDelete={(list) => void removeCollection(list)}
        />
        {selected.size ? (
          <BulkBar
            count={selected.size}
            items={bulkItems}
            onClear={() => setSelected(new Set())}
            onPick={pickBulk}
            disabled={bulkBusy}
          />
        ) : null}

        {data.loading && !people.length ? (
          <Skeleton
            delay={false}
            label={t("Loading people…")}
            placeholder={
              <SkeletonList leading="avatar" lines={2} rows={5} trailing="text" framed seed={5} />
            }
          />
        ) : null}
        {data.error?.searchUnsupported ? (
          <InlineError action={{ label: t("Clear search"), onClick: () => changeQuery("") }}>
            {t("Update the Host to search within this smart list.")}
          </InlineError>
        ) : data.error ? (
          <InlineError
            details={data.error.details}
            retry={{ onRetry: data.reload, label: t("Try again") }}
          >
            {t("Could not load people.")}
          </InlineError>
        ) : null}

        {completelyEmpty ? (
          noAccounts ? (
            <EmptyState
              kind="empty"
              context="page"
              className="min-h-0 flex-1"
              title={t("No accounts yet")}
              description={t("Connect an account to collect and organize people from your posts.")}
              action={{ label: t("Connect account"), onClick: openAccounts }}
            />
          ) : noneConnected ? (
            <EmptyState
              kind="empty"
              context="page"
              className="min-h-0 flex-1"
              title={t("No connected accounts")}
              description={t(
                "Connect an account to collect people from your posts, or import a file.",
              )}
              action={{ label: t("Connect account"), onClick: openAccounts }}
              secondaryAction={{
                label: t("Import people"),
                onClick: () => setDialog({ kind: "import" }),
              }}
            />
          ) : (
            <EmptyState
              kind="empty"
              context="page"
              className="min-h-0 flex-1"
              title={t("No people yet")}
              description={t("Find people who engage with your posts, or import a file.")}
              action={{ label: t("Find people"), onClick: () => setDialog({ kind: "find" }) }}
              secondaryAction={{
                label: t("Import people"),
                onClick: () => setDialog({ kind: "import" }),
              }}
              extra={
                openChat ? (
                  <Button variant="ghost" size="sm" onClick={() => openChat(aiPrompt)}>
                    {t("Ask AI")}
                  </Button>
                ) : undefined
              }
            />
          )
        ) : null}

        {emptyWithLists ? renderEmptyListState() : null}

        {!completelyEmpty && !emptyWithLists && !data.error && !(data.loading && !people.length) ? (
          people.length ? (
            <PeopleTable
              people={people}
              selected={selected}
              activePersonId={activePersonId}
              hasMore={data.hasMore}
              loadingMore={data.loadingMore || data.loading}
              moreError={data.moreError}
              onToggle={toggle}
              onToggleAll={toggleAll}
              onOpen={setActivePersonId}
              onLoadMore={data.loadMore}
            />
          ) : (
            renderEmptyListState()
          )
        ) : null}
      </div>

      {activePersonId ? (
        <PersonPanel
          key={activePersonId}
          client={client}
          personId={activePersonId}
          onClose={() => setActivePersonId(undefined)}
          onChanged={data.patchPerson}
          onDeleted={(personId) => {
            removePeopleFromView([personId]);
            setActivePersonId(undefined);
          }}
          onMerged={(person, mergedIds) => {
            removePeopleFromView(mergedIds);
            data.patchPerson(person);
            data.reload();
          }}
        />
      ) : null}

      {dialog?.kind === "find" ? (
        <FindPeopleDialog
          client={client}
          accounts={data.accounts}
          capabilities={data.capabilities}
          lists={data.lists}
          onOpenAccounts={openAccounts}
          onClose={() => setDialog(undefined)}
          onCollected={(result) => {
            setNoticeTone("success");
            setNotice(
              result.unsupported
                ? undefined
                : t("{p0} added, {p1} skipped", {
                    p0: formatNumber(result.collected),
                    p1: formatNumber(result.skipped),
                  }),
            );
            data.reload();
          }}
        />
      ) : null}
      {dialog?.kind === "import" ? (
        <ImportDialog
          client={client}
          accounts={data.accounts}
          lists={data.lists}
          projectId={projectId}
          projects={projects}
          onOpenAccounts={openAccounts}
          onClose={() => setDialog(undefined)}
          onImported={() => data.reload()}
        />
      ) : null}
      {dialog?.kind === "newList" || dialog?.kind === "editList" ? (
        <ListDialog
          client={client}
          list={dialog.kind === "editList" ? dialog.list : undefined}
          projectId={projectId}
          projects={projects}
          onClose={() => setDialog(undefined)}
          onSaved={(list) => {
            if (dialog.kind === "newList") selectList(list.id);
            data.reload();
          }}
        />
      ) : null}
      {dialog?.kind === "smartList" || dialog?.kind === "editSmartList" ? (
        <SegmentBuilder
          client={client}
          list={dialog.kind === "editSmartList" ? dialog.list : undefined}
          initialFilter={dialog.kind === "smartList" ? dialog.initialFilter : undefined}
          accounts={data.accounts}
          projectId={projectId}
          projects={projects}
          onClose={() => setDialog(undefined)}
          onSaved={(list) => {
            if (dialog.kind === "smartList") {
              setQuickFilter({});
              selectList(list.id);
            }
            data.reload();
          }}
        />
      ) : null}
      {dialog?.kind === "bulk" ? (
        <BulkDialog
          client={client}
          action={dialog.action}
          people={people.filter((person) => selected.has(person.id))}
          lists={data.lists}
          onCreateList={() => setDialog({ kind: "newList" })}
          onOpenRules={openSeriesRules}
          onClose={() => setDialog(undefined)}
          onDone={() => data.reload()}
        />
      ) : null}
      {confirmDialog}
    </section>
  );
}
