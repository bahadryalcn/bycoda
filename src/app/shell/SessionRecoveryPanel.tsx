import { errorText } from "../../shared/lib/errors";
import { Text } from "../../shared/ui/Text";
import { modelDisplayName, modelSearchText } from "../../features/sessions/public/modelDisplayName";
import { Alert } from "../../shared/ui/Alert";
import { Badge } from "../../shared/ui/Badge";
import { RecoveryStatusBadge } from "../../features/workspace/ui/RecoveryStatusBadge";
import { SegmentedControl } from "../../shared/ui/SegmentedControl";
import { Checkbox } from "../../shared/ui/Checkbox";
import { Button } from "../../shared/ui/Button";
import { SplitButton } from "../../shared/ui/SplitButton";
import { ActionHost, InlineAction } from "../../shared/ui/ActionHost";
import { SearchInput, SearchInputGroup } from "../../shared/ui/SearchInput";
import {
  projectDisplayNameFrom,
  useProjectLabels,
} from "../../features/projects/model/projectNames";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLocale, useT } from "../../shared/i18n";
import { Modal } from "../../shared/ui/Modal";
import { DropdownMenu, type DropdownMenuItem } from "../../shared/ui/DropdownMenu";
import { EmptyState } from "../../shared/ui/EmptyState";
import { InlineError } from "../../shared/ui/InlineError";
import { Skeleton } from "../../shared/ui/Skeleton";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import {
  sessionDisplayTitle,
  HARNESS_TITLE,
  type Session,
} from "../../features/sessions/model/session";
import { parseRemotePath } from "../../features/connections/model/remoteProjects";
import { knownRemoteMachine, remoteSessionFor } from "../../features/connections/model/connections";
import type { RemoteRailSession } from "../../features/connections/model/remoteRailSessions";
import {
  recoveryEntryStatus,
  recoveryNeedsAttention,
  recoveryStatusOrder,
  eligibleRecoverySessions,
  RecoveryOpenError,
  type RecoveryStatus,
  type SessionRecovery,
} from "../../features/workspace/model/sessionRecovery";
import { formatRelative } from "../../features/sessions/model/recentSessions";

import { useVisibleProjects } from "../../features/group-lock/hooks/useGroupLock";
import type { WorkspaceSessionStub } from "../../features/workspace/model/workspaceSnapshot";
import { getSession } from "../../features/sessions/data/sessionStore";
import { MoreHorizontal, Search, X } from "../../shared/ui/icons";
import { RecoveryVerification } from "./RecoveryVerification";
import { LiveText } from "../../shared/ui/LiveText";
import { surfaceAttributes } from "../../shared/ui/Surface";
import "./session-recovery.css";

const stubPath = (stub: WorkspaceSessionStub) => stub.cwd;
/** A short list is scanned by eye; search appears only when it stops fitting. */
const SEARCH_MIN_ROWS = 8;

type Props = {
  recovery: SessionRecovery;
  sessions: Session[];
  remoteSessions: readonly RemoteRailSession[];
  onClose: () => void;
  onOpen: (ids: string[], restoreLayout: boolean) => Promise<void>;
  onRemove: (ids: string[]) => Promise<void>;
  /** Keeps the existing conversation workflow inside the shared recovery shell. */
  renderContainer?: (content: ReactNode, pending: boolean) => ReactNode;
};

export function SessionRecoveryPanel({
  recovery,
  sessions,
  remoteSessions,
  onClose,
  onOpen,
  onRemove,
  renderContainer,
}: Props) {
  const t = useT();
  const locale = useLocale();
  const projectLabels = useProjectLabels();
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [pending, setPending] = useState(false);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const pendingRef = useRef(false);
  const [outcomeText, setOutcomeText] = useState("");
  const [errorArea, setErrorArea] = useState<"open" | "list">("open");
  const [menuOpen, setMenuOpen] = useState(false);
  const menuAnchor = useRef<HTMLButtonElement>(null);
  const [filterChoice, setFilterChoice] = useState<"attention" | "all">("attention");
  const [stored, setStored] = useState<Map<string, Session | null | "error">>(() => new Map());
  const [readErrors, setReadErrors] = useState<Map<string, string>>(() => new Map());
  const [readAttempt, setReadAttempt] = useState(0);
  const [openOutcome, setOpenOutcome] = useState<RecoveryOpenError | null>(null);
  const lockVisible = useVisibleProjects(recovery.workspace.sessions, stubPath);
  // A remote chat whose host session is already open in a tab is not unopened work.
  const visible = useMemo(
    () =>
      eligibleRecoverySessions(
        { ...recovery, workspace: { ...recovery.workspace, sessions: lockVisible } },
        sessions,
        () => false,
        remoteSessionFor,
      ),
    [recovery, lockVisible, sessions],
  );
  const missingLocalIds = visible
    .filter(
      (stub) => !parseRemotePath(stub.cwd) && !sessions.some((session) => session.id === stub.id),
    )
    .map((stub) => stub.id);
  const missingLocalKey = JSON.stringify(missingLocalIds);
  useEffect(() => {
    let cancelled = false;
    const ids = (JSON.parse(missingLocalKey) as string[]).filter((id) => !stored.has(id));
    let cursor = 0;
    const results = new Map<string, Session | null | "error">();
    const worker = async () => {
      while (cursor < ids.length && !cancelled) {
        const id = ids[cursor++];
        try {
          results.set(id, await getSession(id));
        } catch (cause) {
          results.set(id, "error");
          if (!cancelled) setReadErrors((previous) => new Map(previous).set(id, errorText(cause)));
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(4, ids.length) }, worker)).then(() => {
      if (!cancelled) setStored((previous) => new Map([...previous, ...results]));
    });
    return () => {
      cancelled = true;
    };
  }, [missingLocalKey, readAttempt]);
  const retryRead = (id: string) => {
    setStored((previous) => {
      const next = new Map(previous);
      next.delete(id);
      return next;
    });
    setReadAttempt((attempt) => attempt + 1);
  };
  const rows = useMemo(
    () =>
      visible.map((stub) => {
        const saved = stored.get(stub.id);
        const local =
          sessions.find((session) => session.id === stub.id) ??
          (saved && saved !== "error" ? saved : undefined);
        const remote = !!parseRemotePath(stub.cwd);
        const host = remoteSessions.find(
          (entry) => entry.project === stub.cwd && entry.session.id === stub.remoteSessionId,
        );
        const status: RecoveryStatus = recoveryEntryStatus({
          remote,
          host,
          local,
          storedMissing: saved === null,
        });
        const environmentId = parseRemotePath(stub.cwd)?.environmentId;
        const machine = environmentId
          ? (knownRemoteMachine(environmentId)?.name ?? environmentId)
          : t("This computer");
        const lastTurn = local?.blocks
          .slice()
          .reverse()
          .find((block) => block.role === "user" && block.startedAt !== undefined);
        const activityAt =
          host?.session.updatedAt ??
          (lastTurn?.startedAt !== undefined
            ? lastTurn.startedAt + (lastTurn.durationMs ?? 0)
            : undefined);
        const verifying = !remote && !local && saved === undefined;
        return {
          stub,
          title: sessionDisplayTitle(local?.title || stub.title, stub.harness),
          status,
          machine,
          activityAt,
          verifying,
          verification: remote
            ? host?.fresh
              ? ""
              : t("Remote status is not verified.")
            : local
              ? ""
              : saved === "error"
                ? t("Could not verify this session.")
                : saved === null
                  ? t("Session unavailable")
                  : "",
          readError:
            saved === "error"
              ? readErrors.get(stub.id) || t("Could not verify this session.")
              : undefined,
        };
      }),
    [recovery, visible, sessions, remoteSessions, stored, readErrors, locale],
  );
  const attentionCount = rows.filter((row) => recoveryNeedsAttention(row.status)).length;
  // The filter only exists while it separates something: with nothing (or everything)
  // needing attention both views are the same list.
  const canFilter = attentionCount > 0 && attentionCount < rows.length;
  const filter = canFilter ? filterChoice : "all";
  const showSearch = rows.length > SEARCH_MIN_ROWS || query !== "";
  const shown = rows
    .filter(
      (row) =>
        (filter === "all" || recoveryNeedsAttention(row.status)) &&
        `${row.title} ${projectDisplayNameFrom(row.stub.cwd, projectLabels)} ${row.stub.cwd} ${row.machine} ${modelSearchText(row.stub.model, row.stub.harness)}`
          .toLocaleLowerCase()
          .includes(query.toLocaleLowerCase()),
    )
    .sort(
      (a, b) =>
        recoveryStatusOrder(a.status) - recoveryStatusOrder(b.status) ||
        (b.activityAt ?? 0) - (a.activityAt ?? 0),
    );
  const open = async (ids: string[], layout = false, action = "open-selected") => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(action);
    setPending(true);
    setOutcomeText("");
    setOpenOutcome(null);
    setErrorArea("open");
    try {
      await onOpen(ids, layout);
      onClose();
    } catch (cause) {
      if (cause instanceof RecoveryOpenError) {
        setOpenOutcome(cause);
        setOutcomeText(
          cause.acknowledgmentFailed
            ? t("Session tabs are open, but the recovery update could not be saved.")
            : t("Some recovery entries could not be opened."),
        );
      } else setOutcomeText(t("Recovery could not finish. Check the open tabs before retrying."));
    } finally {
      pendingRef.current = false;
      setPendingAction(null);
      setPending(false);
    }
  };
  const toggle = (id: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const selectedIds = shown.filter((row) => selected.has(row.stub.id)).map((row) => row.stub.id);
  const hiddenSelectedCount = rows.filter(
    (row) => selected.has(row.stub.id) && !selectedIds.includes(row.stub.id),
  ).length;
  const completedIds = rows
    .filter((row) => row.status === "done" || row.status === "idle")
    .map((row) => row.stub.id);
  const remove = async (ids: string[], action: string) => {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingAction(action);
    setPending(true);
    setOutcomeText("");
    setErrorArea("list");
    try {
      await onRemove(ids);
      setSelected((previous) => new Set([...previous].filter((id) => !ids.includes(id))));
    } catch {
      setOutcomeText(t("Could not update the recovery list. Try again."));
    } finally {
      pendingRef.current = false;
      setPendingAction(null);
      setPending(false);
    }
  };
  const listMaintenancePending =
    pendingAction === "remove-selected" ||
    pendingAction === "clear-completed" ||
    pendingAction === "clear-all";
  // Only offer what applies now; the per-row remove button covers a short list.
  const menuItems: DropdownMenuItem[] = [
    ...(selectedIds.length > 0
      ? ([
          {
            kind: "item",
            id: "remove-selected",
            label: t("Remove {p0} selected from list", { p0: selectedIds.length }),
            description:
              hiddenSelectedCount > 0
                ? t("Session history is kept. {p0} selected outside this view stay listed.", {
                    p0: hiddenSelectedCount,
                  })
                : t("Session history is kept."),
          },
        ] satisfies DropdownMenuItem[])
      : []),
    ...(completedIds.length > 0
      ? ([
          {
            kind: "item",
            id: "clear-completed",
            label: t("Remove {p0} completed from list", { p0: completedIds.length }),
            description: t("Done and idle sessions only. Session history is kept."),
          },
        ] satisfies DropdownMenuItem[])
      : []),
    ...(selectedIds.length > 0 || completedIds.length > 0 ? [{ kind: "sep" } as const] : []),
    {
      kind: "item",
      id: "clear-all",
      label: t("Clear recovery list ({p0})", { p0: rows.length }),
      description: t("Removes every entry, including those not shown. Session history is kept."),
      danger: true,
      disabled: rows.length === 0,
    },
  ];
  const pickMaintenance = (id: string) => {
    if (id === "remove-selected") void remove(selectedIds, "remove-selected");
    else if (id === "clear-completed") void remove(completedIds, "clear-completed");
    else if (id === "clear-all")
      void remove(
        rows.map((row) => row.stub.id),
        "clear-all",
      );
  };
  // One entry is cleared by its own remove button; list-wide maintenance needs a list.
  const showMaintenance = rows.length > 1 || listMaintenancePending;
  // The menu sits with the filter and search; a short list has neither, so it joins the
  // footer actions instead of costing a toolbar row of its own.
  const showToolbar = canFilter || showSearch;
  const maintenanceControl = showMaintenance ? (
    <>
      <Button
        ref={menuAnchor}
        variant="ghost"
        size={showToolbar ? undefined : "sm"}
        iconOnly
        label={t("Recovery list maintenance")}
        title=""
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        className={showToolbar ? "ms-auto" : undefined}
        disabled={pending && !listMaintenancePending}
        disabledReason={t("A recovery operation is in progress")}
        loading={listMaintenancePending}
        onClick={() => setMenuOpen((value) => !value)}
      >
        <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
      </Button>
      {menuOpen ? (
        <DropdownMenu
          anchor={menuAnchor}
          label={t("Recovery list maintenance")}
          returnFocusRef={menuAnchor}
          size="md"
          items={menuItems}
          onPick={pickMaintenance}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </>
  ) : null;
  const primaryOpensSelected = selectedIds.length > 0;
  // The primary action opens exactly what the owner sees: the selection, else the filtered list.
  const primaryIds = primaryOpensSelected ? selectedIds : shown.map((row) => row.stub.id);
  const primaryAction = primaryOpensSelected ? "open-selected" : "open-shown";
  const listNotice = outcomeText && errorArea === "list" ? outcomeText : "";
  const openNotice = outcomeText && errorArea === "open" ? outcomeText : "";
  const content = (
    <div className="session-recovery recovery-pane" aria-busy={pending}>
      {showToolbar ? (
        <div className="recovery-toolbar">
          {canFilter ? (
            <SegmentedControl
              label={t("Session filters")}
              value={filter}
              onValueChange={(value) => setFilterChoice(value as "attention" | "all")}
              options={[
                {
                  value: "attention",
                  label: t("Needs attention"),
                  accessory: (
                    <Badge variant="count" size="xs">
                      {attentionCount}
                    </Badge>
                  ),
                },
                {
                  value: "all",
                  label: t("All sessions"),
                  accessory: (
                    <Badge variant="count" size="xs">
                      {rows.length}
                    </Badge>
                  ),
                },
              ]}
            />
          ) : null}
          {showSearch ? (
            <SearchInputGroup appearance="field" className="recovery-toolbar-search">
              <Search className="icon-sm shrink-0" aria-hidden="true" />
              <SearchInput
                focusOwner="group"
                aria-label={t("Search recovered sessions")}
                placeholder={t("Search recovered sessions")}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </SearchInputGroup>
          ) : null}
          {maintenanceControl}
        </div>
      ) : null}
      {selected.size > 0 ? (
        <Text as="div" size="caption" tone="secondary" className="recovery-status">
          <LiveText text={t("{p0} selected in this view", { p0: selectedIds.length })} />
          {hiddenSelectedCount > 0 ? (
            <LiveText text={t("{p0} selected outside this view", { p0: hiddenSelectedCount })} />
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            disabledReason={t("A recovery operation is in progress")}
            onClick={() => setSelected(new Set())}
          >
            {t("Clear selection")}
          </Button>
        </Text>
      ) : null}
      {listNotice ? <Alert tone="danger">{listNotice}</Alert> : null}
      <div className="recovery-body">
        {shown.length ? (
          <ul
            {...surfaceAttributes({ dividers: "pane" }, "recovery-list")}
            aria-label={t("Recovered sessions")}
          >
            {shown.map(
              ({
                stub,
                title,
                status,
                machine,
                activityAt,
                verifying,
                verification,
                readError,
              }) => (
                <li key={stub.id}>
                  <ActionHost
                    selected={selected.has(stub.id)}
                    padding={{ block: "md" }}
                    className="recovery-row flex flex-wrap items-start gap-2"
                  >
                    <Checkbox
                      checked={selected.has(stub.id)}
                      disabled={pending}
                      aria-label={
                        pending
                          ? t("Select {p0}. A recovery operation is in progress", { p0: title })
                          : t("Select {p0}", { p0: title })
                      }
                      onChange={() => toggle(stub.id)}
                    />
                    <HarnessIcon harness={stub.harness} />
                    <div className="min-w-0 basis-48 flex-1">
                      <Text
                        as="div"
                        size="secondary"
                        tone="primary"
                        weight="medium"
                        className="break-words"
                      >
                        {title}
                      </Text>
                      <Text as="div" size="caption" tone="muted" className="break-words">
                        <p>{`${projectDisplayNameFrom(stub.cwd, projectLabels)} · ${machine}`}</p>
                        <p>
                          <span className="sr-only">{HARNESS_TITLE[stub.harness]} · </span>
                          {modelDisplayName(stub.model, stub.harness)}
                        </p>
                      </Text>
                      <Text
                        as="div"
                        size="caption"
                        tone="secondary"
                        className="flex flex-wrap items-center gap-x-1"
                      >
                        <RecoveryStatusBadge key={status} status={status} />
                        <Text as="span" size="caption" tone="muted">
                          <span aria-hidden="true">· </span>
                          {activityAt
                            ? t("Last activity: {p0}", {
                                p0: formatRelative(activityAt, Date.now()),
                              })
                            : t("Recovered {p0}", {
                                p0: formatRelative(recovery.capturedAt, Date.now()),
                              })}
                        </Text>
                      </Text>
                      {verifying ? (
                        <Skeleton inline width="9rem" label={t("Checking saved session…")} />
                      ) : verification ? (
                        <RecoveryVerification
                          verification={verification}
                          readError={readError}
                          pending={pending}
                          onRetry={() => retryRead(stub.id)}
                        />
                      ) : null}
                      {openOutcome?.failed.includes(stub.id) ? (
                        <InlineError>{t("Could not open this session.")}</InlineError>
                      ) : null}
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      motion="none"
                      disabled={pending}
                      disabledReason={t("A recovery operation is in progress")}
                      loading={pendingAction === `open:${stub.id}`}
                      onClick={() => void open([stub.id], false, `open:${stub.id}`)}
                    >
                      {t("Open")}
                    </Button>
                    <InlineAction
                      reveal="always"
                      label={
                        pending
                          ? t(
                              "Remove {p0} from recovery list. A recovery operation is in progress",
                              {
                                p0: title,
                              },
                            )
                          : t("Remove {p0} from recovery list", { p0: title })
                      }
                      motion="none"
                      className="recovery-remove"
                      disabled={pending}
                      loading={pendingAction === `remove:${stub.id}`}
                      aria-label={
                        pending
                          ? t(
                              "Remove {p0} from recovery list. A recovery operation is in progress",
                              {
                                p0: title,
                              },
                            )
                          : t("Remove {p0} from recovery list", { p0: title })
                      }
                      title=""
                      onClick={() => void remove([stub.id], `remove:${stub.id}`)}
                    >
                      <X className="icon-md" aria-hidden="true" />
                    </InlineAction>
                  </ActionHost>
                </li>
              ),
            )}
          </ul>
        ) : rows.length === 0 ? (
          <EmptyState
            context="panel"
            kind="empty"
            illustration="success"
            title={t("No recovered sessions")}
            description={t("Nothing is waiting to be reopened.")}
          />
        ) : query ? (
          <EmptyState
            context="panel"
            kind="filtered"
            title={t("No matching sessions")}
            description={t("No recovered session matches “{p0}”.", { p0: query.trim() })}
            action={{ label: t("Clear search"), onClick: () => setQuery("") }}
            secondaryAction={
              filter === "attention" && attentionCount < rows.length
                ? { label: t("Search all sessions"), onClick: () => setFilterChoice("all") }
                : undefined
            }
          />
        ) : (
          <EmptyState
            context="panel"
            kind="empty"
            illustration="success"
            title={t("No recovered sessions")}
            description={t("Nothing is waiting to be reopened.")}
          />
        )}
      </div>
      <div {...surfaceAttributes({ frame: "pane", edge: "top" }, "recovery-footer")}>
        {openNotice ? (
          <Alert tone="danger">
            {openNotice}
            {openOutcome ? (
              <Text
                as="div"
                size="caption"
                tone="inherit"
                className="mt-1 flex flex-wrap items-center gap-2"
              >
                <span>
                  {t("{p0} opened · {p1} already open · {p2} remaining", {
                    p0: openOutcome.opened.length,
                    p1: openOutcome.alreadyOpen.length,
                    p2: openOutcome.failed.length,
                  })}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={pending}
                  disabledReason={t("A recovery operation is in progress")}
                  loading={pendingAction === "retry-open"}
                  onClick={() =>
                    void open(
                      openOutcome.acknowledgmentFailed
                        ? [...openOutcome.opened, ...openOutcome.alreadyOpen, ...openOutcome.failed]
                        : openOutcome.failed,
                      false,
                      "retry-open",
                    )
                  }
                >
                  {t("Retry")}
                </Button>
              </Text>
            ) : null}
          </Alert>
        ) : null}
        <div className="recovery-actions">
          {showToolbar ? null : maintenanceControl}
          <span className="recovery-actions-end flex flex-wrap items-center gap-2">
            <SplitButton
              variant="primary"
              size="sm"
              motion="none"
              label={t("Open sessions")}
              trailing={
                <Badge
                  size="xs"
                  variant="count"
                  style={{ "--ui-quiet-chrome-ink": "currentColor" } as CSSProperties}
                >
                  {primaryIds.length}
                </Badge>
              }
              menuLabel={t("More ways to open")}
              disabled={pending || !primaryIds.length}
              loading={
                pendingAction === primaryAction ||
                pendingAction === "open-all" ||
                pendingAction === "restore"
              }
              onClick={() => void open(primaryIds, false, primaryAction)}
              actions={[
                ...(primaryIds.length !== rows.length
                  ? [
                      {
                        id: "open-all",
                        label: `${t("Open all")} (${rows.length})`,
                        onSelect: () =>
                          void open(
                            rows.map((row) => row.stub.id),
                            false,
                            "open-all",
                          ),
                      },
                    ]
                  : []),
                {
                  id: "restore",
                  label: t("Restore chat layout"),
                  description: t("Opens all {p0} and brings back your earlier chat splits.", {
                    p0: rows.length,
                  }),
                  onSelect: () =>
                    void open(
                      rows.map((row) => row.stub.id),
                      true,
                      "restore",
                    ),
                },
              ]}
            />
          </span>
        </div>
      </div>
    </div>
  );
  return renderContainer ? (
    <>{renderContainer(content, pending)}</>
  ) : (
    <Modal
      padding="none"
      title={t("Recovered sessions")}
      closeDisabled={pending}
      onClose={pending ? () => {} : onClose}
      size="md"
      scroll="none"
      hideCloseTooltip
      fitViewport
    >
      {content}
    </Modal>
  );
}
