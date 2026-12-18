import { redactDiagnosticText } from "@bycoda/account-contracts";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { useRef, useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { DropdownMenu } from "../../../../shared/ui/DropdownMenu";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SubTabs } from "../../../../shared/ui/SubTabs";
import { TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import {
  FilePlus,
  ListBullet,
  ListFilter,
  MoreHorizontal,
  Plus,
  Search,
  ShieldOff,
  X,
  Zap,
} from "../../../../shared/ui/icons";
import type { SocialList, SocialPerson } from "../../model/audience";
import type { SocialScreenProps } from "../shell/screens";
import { DisabledReason, type ActionGate } from "../common/DisabledReason";
import { EmptyHint } from "../common/EmptyHint";
import { BulkBar } from "./BulkBar";
import { CollectionHeader } from "./CollectionHeader";
import { CaptureRules } from "./CaptureRules";
import { BulkDialog, type BulkAction } from "./BulkDialogs";
import { FindPeopleDialog } from "./FindPeopleDialog";
import { ImportDialog } from "./ImportDialog";
import { ListDialog } from "./ListDialog";
import { ListsSidebar } from "./ListsSidebar";
import { OutreachBoard } from "./OutreachBoard";
import { PeopleTable } from "./PeopleTable";
import { PersonPanel } from "./PersonPanel";
import { SegmentBuilder } from "./SegmentBuilder";
import {
  listMemberLimitReason,
  removeFromList,
  suppressPeople,
  type BulkResult,
} from "./audienceBulk";
import { deleteCollection } from "./collectionDelete";
import { collectionKind, listDisplayName } from "./audienceModel";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { useAudienceData } from "./useAudienceData";
import "./audience.css";

type AudienceSection = "people" | "rules" | "outreach";
type Dialog =
  | { kind: "find" }
  | { kind: "import" }
  | { kind: "newList" }
  | { kind: "segment" }
  | { kind: "editList"; list: SocialList }
  | { kind: "editSegment"; list: SocialList }
  | { kind: "bulk"; action: BulkAction };

/** Audience: who you reach, the lists they belong to, the rules that collect them and the outreach sequences. */
export function AudienceScreen({ client, onNavigate, projectId, projects }: SocialScreenProps) {
  const [section, setSection] = useState<AudienceSection>("people");
  const [listId, setListId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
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
  const [aiBusy, setAiBusy] = useState(false);
  const [aiSteps, setAiSteps] = useState<number>();
  const moreButton = useRef<HTMLButtonElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const data = useAudienceData(client, { listId, query });

  const activeList = data.lists.find((list) => list.id === listId);
  const selectedIds = [...selected];
  const memberLimitReason = listMemberLimitReason(selected.size);
  const people: SocialPerson[] = data.people;

  /** Empties the selection and says so, so people never lose a selection without being told why. */
  function dropSelection(reason: string) {
    if (!selected.size) return;
    setSelected(new Set());
    setNoticeTone("info");
    setNotice(reason);
  }

  function selectList(next: string | null) {
    if (next !== listId) dropSelection(t("Selection cleared because you opened another list."));
    setListId(next);
    setActivePersonId(undefined);
  }

  function changeQuery(next: string) {
    if (next.trim() !== query.trim())
      dropSelection(t("Selection cleared because the search changed."));
    setQuery(next);
  }

  function editCollection(list: SocialList) {
    if (list.system) return;
    setDialog(
      collectionKind(list) === "segment"
        ? { kind: "editSegment", list }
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

  async function fillWithAi() {
    setAiBusy(true);
    setError(undefined);
    try {
      const plan = await client.ai.command({
        text: t("Find people who commented on my recent posts and add them to Commenters"),
        projectId,
      });
      setAiSteps(plan.steps.length);
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
    } finally {
      setAiBusy(false);
    }
  }

  async function removeSelectedFromList() {
    if (!activeList || activeList.kind !== "static" || bulkBusy || memberLimitReason) return;
    const ok = await confirm({
      title: t("Remove from this list?"),
      message: t("The selected people stay in your audience and in any other list."),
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

  const noAccounts = data.accounts.length === 0;
  const findReason = noAccounts ? t("Connect an account in Accounts & Settings first.") : undefined;
  const findState = findReason
    ? { disabled: true as const, reason: findReason }
    : { disabled: false as const };
  const fillGate: ActionGate = noAccounts
    ? {
        disabled: true,
        disabledReason: t("Connect an account in Accounts & Settings first."),
      }
    : aiBusy
      ? {
          disabled: true,
          disabledReason: t("Wait for the current operation to finish"),
        }
      : { disabled: false };
  const menuItems = [
    {
      kind: "item" as const,
      id: "import",
      label: t("Import people…"),
      icon: <FilePlus className="icon-sm" aria-hidden="true" />,
    },
    {
      kind: "item" as const,
      id: "newList",
      label: t("New list…"),
      icon: <Plus className="icon-sm" aria-hidden="true" />,
    },
    {
      kind: "item" as const,
      id: "segment",
      label: t("New segment…"),
      icon: <ListFilter className="icon-sm" aria-hidden="true" />,
    },
  ];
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
      label: t("Add to sequence…"),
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

  function pickMore(id: string) {
    setMoreOpen(false);
    if (id === "import") setDialog({ kind: "import" });
    else if (id === "newList") setDialog({ kind: "newList" });
    else if (id === "segment") setDialog({ kind: "segment" });
  }

  const searching = query.trim() !== "";
  const emptyPeople = !data.loading && !data.error && !people.length && !searching && !listId;
  const emptyOpenList = activeList && !searching ? activeList : undefined;
  const noMatchHint = searching
    ? {
        message: t("No one matches this search."),
        action: { label: t("Clear search"), onClick: () => changeQuery("") },
      }
    : emptyOpenList && collectionKind(emptyOpenList) === "segment"
      ? {
          message: t("No one matches this segment yet. It fills itself as people match."),
          action: {
            label: t("Edit segment"),
            onClick: () => editCollection(emptyOpenList),
          },
        }
      : emptyOpenList && collectionKind(emptyOpenList) === "commenters"
        ? {
            message: t("No commenters yet. The Commenters rule adds them once it is on."),
            action: {
              label: t("Open capture rules"),
              onClick: () => setSection("rules"),
            },
          }
        : emptyOpenList
          ? {
              message: t("This list is empty. Add people from All people, or fill it with a rule."),
              action: {
                label: t("Show all people"),
                onClick: () => selectList(null),
              },
            }
          : { message: t("No people to show.") };

  return (
    <section className="audience-screen" aria-label={t("Audience")}>
      <Tabs value={section} onValueChange={setSection} id="audience">
        <div className="audience-toolbar">
          <SubTabs
            id="audience"
            label={t("Audience sections")}
            value={section}
            onValueChange={setSection}
            items={[
              { value: "people", label: t("People") },
              { value: "rules", label: t("Capture rules") },
              { value: "outreach", label: t("Outreach") },
            ]}
          />
          {section === "people" ? (
            <div className="audience-row">
              <DisabledReason
                variant="primary"
                size="sm"
                startIcon={<Search className="icon-sm" aria-hidden="true" />}
                {...findState}
                onClick={() => setDialog({ kind: "find" })}
              >
                {t("Find people")}
              </DisabledReason>
              <Button
                ref={moreButton}
                variant="ghost"
                size="sm"
                iconOnly
                label={t("More actions")}
                aria-haspopup="menu"
                aria-expanded={moreOpen}
                onClick={() => setMoreOpen((open) => !open)}
              >
                <MoreHorizontal className="icon-sm" aria-hidden="true" />
              </Button>
              {moreOpen ? (
                <DropdownMenu
                  anchor={moreButton}
                  label={t("More actions")}
                  returnFocusRef={moreButton}
                  onClose={() => setMoreOpen(false)}
                  items={menuItems}
                  onPick={pickMore}
                />
              ) : null}
            </div>
          ) : null}
        </div>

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

        <TabPanel value="people">
          <div className="audience-layout">
            <ListsSidebar
              lists={data.lists}
              selectedId={listId}
              onSelect={selectList}
              onNewList={() => setDialog({ kind: "newList" })}
              onNewSegment={() => setDialog({ kind: "segment" })}
              onEdit={editCollection}
              onDelete={(list) => void removeCollection(list)}
            />
            <div className="audience-main">
              <CollectionHeader
                list={activeList}
                onEdit={editCollection}
                onDelete={(list) => void removeCollection(list)}
              />
              <SearchInput
                appearance="field"
                aria-label={t("Search people")}
                placeholder={t("Search by name")}
                value={query}
                onChange={(event) => changeQuery(event.target.value)}
                clearable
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
                    <SkeletonList
                      leading="avatar"
                      lines={2}
                      rows={5}
                      trailing="text"
                      framed
                      seed={5}
                    />
                  }
                />
              ) : null}
              {data.error?.searchUnsupported ? (
                <InlineError action={{ label: t("Clear search"), onClick: () => changeQuery("") }}>
                  {t("Update the Host to search within this segment.")}
                </InlineError>
              ) : data.error ? (
                <InlineError
                  details={data.error.details}
                  retry={{ onRetry: data.reload, label: t("Try again") }}
                >
                  {t("Could not load people.")}
                </InlineError>
              ) : null}
              {emptyPeople ? (
                <EmptyHint
                  message={t(
                    "No people yet. Find people who engage with your posts, or import a list.",
                  )}
                  fillWithAi={{
                    onClick: () => void fillWithAi().catch(() => undefined),
                    ...fillGate,
                  }}
                />
              ) : null}
              {aiSteps !== undefined ? (
                <InlineMessage tone="info">
                  {t("AI prepared {p0} steps. Review them in Command before anything runs.", {
                    p0: aiSteps,
                  })}{" "}
                  <Button variant="link" size="sm" onClick={() => onNavigate("command")}>
                    {t("Open Command")}
                  </Button>
                </InlineMessage>
              ) : null}
              {!emptyPeople && !data.error && !(data.loading && !people.length) ? (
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
                  <EmptyHint {...noMatchHint} />
                )
              ) : null}
            </div>
          </div>
        </TabPanel>

        <TabPanel value="rules">
          <div className="audience-stack">
            <div className="audience-row">
              <Button
                variant="link"
                size="sm"
                onClick={() => onNavigate("inbox", { view: "automations" })}
              >
                {t("View all automations in Inbox")}
              </Button>
            </div>
            <CaptureRules
              client={client}
              accounts={data.accounts}
              lists={data.lists}
              onChanged={data.reload}
            />
          </div>
        </TabPanel>

        <TabPanel value="outreach">
          <OutreachBoard client={client} lists={data.lists} onChanged={data.reload} />
        </TabPanel>
      </Tabs>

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
          lists={data.lists}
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
          onClose={() => setDialog(undefined)}
          onImported={() => data.reload()}
        />
      ) : null}
      {dialog?.kind === "newList" || dialog?.kind === "editList" ? (
        <ListDialog
          client={client}
          list={dialog.kind === "editList" ? dialog.list : undefined}
          onClose={() => setDialog(undefined)}
          onSaved={(list) => {
            if (dialog.kind === "newList") selectList(list.id);
            data.reload();
          }}
        />
      ) : null}
      {dialog?.kind === "segment" || dialog?.kind === "editSegment" ? (
        <SegmentBuilder
          client={client}
          list={dialog.kind === "editSegment" ? dialog.list : undefined}
          onClose={() => setDialog(undefined)}
          onSaved={(list) => {
            if (dialog.kind === "segment") selectList(list.id);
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
          onClose={() => setDialog(undefined)}
          onDone={() => data.reload()}
        />
      ) : null}
      {confirmDialog}
    </section>
  );
}
