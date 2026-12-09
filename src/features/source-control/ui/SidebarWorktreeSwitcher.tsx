import { presentRemoteError } from "../../connections/public/remoteFailure";
import { isListedWorktree, worktreeRows, type WorktreeRow } from "../model/worktreeRows";
import { ALL_WORKTREES_ACTIVE, WorktreeList, useWorktreeList } from "./WorktreeList";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { Spinner } from "../../../shared/ui/Spinner";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { t, useLocale } from "../../../shared/i18n/git";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useProjectWorktrees } from "../hooks/useProjectWorktrees";
import { useChangeTotals } from "../hooks/useChangeTotals";
import { changeSectionRoots } from "../model/worktreeScope";
import { useWorktreeFocus, type WorktreeFocus } from "../model/worktreeFocus";
import { createProjectWorktree } from "../model/remoteWorktrees";
import { pathKey, prettyCwd, projectName } from "../../../shared/lib/paths";
import { Popover } from "../../../shared/ui/Popover";
import { shortSha } from "../../../shared/lib/shortSha";
import { graphemeLength } from "../../../shared/lib/text/truncate";
import { MiddleTruncate } from "../../../shared/ui/MiddleTruncate";
import { AppWindow, ChevronDown, ChevronRight, GitBranch, Plus } from "../../../shared/ui/icons";

/** The sidebar title. Picking a worktree narrows the Changes panel, and the
 * sessions opened from it, to that working copy and names it here. */
export function SidebarWorktreeSwitcher({
  cwd,
  projectLabel,
  projectIcon,
  showProjectIdentity = true,
  tabStats,
  onSelect,
  pending = false,
  switchError,
}: {
  cwd: string;
  /** The project's saved display name; defaults to its folder name. */
  projectLabel?: string;
  /** The project's saved identity (logo or mascot), shown before its name. */
  projectIcon?: ReactNode;
  /** The project picker already supplies the icon and name in a shared header. */
  showProjectIdentity?: boolean;
  onSelect?: (focus?: WorktreeFocus) => void;
  pending?: boolean;
  switchError?: string;
  /** Open tabs per worktree path key; hidden worktrees can still hold some. */
  tabStats?: ReadonlyMap<string, { tabs: number; busy: boolean }>;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activePath, setActivePath] = useState<string | null>(null);
  const [reportedSwitchError, setReportedSwitchError] = useState<string | undefined>(undefined);
  const [agentsExpanded, setAgentsExpanded] = useState(false);
  const [creating, setCreating] = useState(false);
  const [creationError, setCreationError] = useState<string>();
  const creatingRef = useRef(false);
  const currentCwd = useRef(cwd);
  currentCwd.current = cwd;
  const mounted = useRef(true);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Tracks mount lifetime so a pending worktree request cannot navigate after unmount.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const anchor = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const focus = useWorktreeFocus(cwd);
  const { data, error, loading, refresh } = useProjectWorktrees(cwd);
  // No focus means "All repositories"; the project folder is a worktree like the
  // others. The shared row builder hides worktrees that cannot be opened.
  const main = data?.worktrees.find((tree) => tree.isMain);
  const createName = query.trim();
  const rows = worktreeRows(data?.worktrees, cwd, query);
  // One worktree has nothing to be "all" of; the row appears from two on.
  const hasAll = worktreeRows(data?.worktrees, cwd).length > 1;
  const showAll = hasAll && !query.trim();
  const allSelected = hasAll && !focus;

  // Counts of the worktrees that have uncommitted changes: the same sections the Changes panel
  // and its tab badge add up, so the chips and "All repositories" agree with them.
  const totals = useChangeTotals(changeSectionRoots(data?.worktrees, cwd), open);
  const canCreate = !!data && !error && !!createName && rows.length === 0;

  const closePicker = () => {
    setOpen(false);
    setAgentsExpanded(false);
    setQuery("");
    setActivePath(null);
    setCreationError(undefined);
  };

  const openPicker = () => {
    setOpen(true);
    setQuery("");
    setActivePath(null);
    setCreationError(undefined);
    void refresh();
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Focuses the mounted search field when the picker opens or creation finishes.
  useEffect(() => {
    if (!open || creating) return;
    search.current?.focus();
    const frame = requestAnimationFrame(() => search.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open, creating]);

  const pick = (row: WorktreeRow) => {
    if (creating) return;
    onSelect?.({ path: row.path, branch: row.tree.branch });
    closePicker();
  };

  const create = async () => {
    if (!canCreate || creatingRef.current) return;
    creatingRef.current = true;
    setCreating(true);
    setCreationError(undefined);
    try {
      const tree = await createProjectWorktree(focus?.path ?? cwd, createName, "HEAD", false);
      await refresh();
      // Finishing a creation for a previous project must not navigate this one.
      if (!mounted.current || currentCwd.current !== cwd) return;
      onSelect?.({ path: tree.path, branch: tree.branch });
      closePicker();
    } catch (err) {
      if (mounted.current && currentCwd.current === cwd)
        setCreationError(presentRemoteError(err, { explicit: true }));
    } finally {
      creatingRef.current = false;
      if (mounted.current) setCreating(false);
    }
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the external selection of a deleted worktree so new sessions cannot start there.
  useEffect(() => {
    if (
      focus &&
      !pending &&
      !switchError &&
      data &&
      !data.worktrees.some(
        (tree) => isListedWorktree(tree) && pathKey(tree.path) === pathKey(focus.path),
      )
    )
      onSelect?.(undefined);
  }, [cwd, data, focus, onSelect, pending, switchError]);

  // A newly reported switch error opens the picker so it is seen; closing it
  // afterwards stays possible while the same error is still shown.
  if (reportedSwitchError !== switchError) {
    setReportedSwitchError(switchError);
    if (switchError) setOpen(true);
  }

  const list = useWorktreeList({
    rows,
    value: focus?.path ?? main?.path ?? cwd,
    activePath:
      activePath ?? (showAll && allSelected ? ALL_WORKTREES_ACTIVE : null) ?? rows[0]?.path ?? null,
    counts: totals.byRoot,
    agentsExpanded: agentsExpanded || !!query.trim(),
    onExpandAgents: () => setAgentsExpanded(true),
    all: showAll
      ? {
          selected: allSelected,
          changes: totals.ready ? totals.total : undefined,
          onPick: () => {
            if (creating) return;
            onSelect?.(undefined);
            closePicker();
          },
        }
      : undefined,
    onActivePathChange: (path) => setActivePath(path ?? null),
    inputRef: search,
    disabled: creating,
    trailing: (row) => <OpenTabs stats={tabStats?.get(pathKey(row.path))} />,
    onPick: pick,
  });
  const focused =
    focus && data?.worktrees.find((tree) => pathKey(tree.path) === pathKey(focus.path));
  // Shown after the project name: the focused worktree's branch, "All repositories"
  // when several exist, or the lone project folder's branch.
  const copyName = focus
    ? (focused?.branch ?? focus.branch ?? detachedLabel(focused?.head))
    : hasAll
      ? t("All repositories")
      : (main?.branch ?? undefined);
  const project = projectLabel ?? projectName(cwd);
  const fullTitle = copyName ? `${project} · ${copyName}` : project;
  const shortProject = graphemeLength(project) <= 6;
  const shortCopyName = copyName !== undefined && graphemeLength(copyName) <= 6;
  // Grow from the branch floor so it uses spare width after the project is laid out.
  const copyNameWidth = !showProjectIdentity
    ? "min-w-0"
    : shortCopyName
      ? "shrink-0"
      : "min-w-[6ch] grow basis-[6ch]";
  return (
    <>
      <Button
        variant="item"
        motion="none"
        padding={{ inline: "xs" }}
        ref={anchor}
        type="button"
        data-tauri-drag-region="false"
        aria-label={t("Switch worktree")}
        aria-haspopup="dialog"
        expanded={open}
        aria-busy={pending || creating}
        disabled={creating}
        disabledReason={creating ? t("Creating worktree") : undefined}
        endIcon={
          pending || (creating && !open) ? (
            <Spinner
              label={creating ? t("Creating worktree") : t("Switching worktree")}
              className="shrink-0"
              tone="muted"
            />
          ) : (
            // The wrapper keeps the glyph at its own xs size inside the Button's sm icon slot.
            <span className="inline-flex shrink-0">
              <ChevronDown aria-hidden className="icon-xs" tone="secondary" />
            </span>
          )
        }
        // The trigger shows project and branch; the hint adds the folder, or the clipped text.
        tooltip={focus ? prettyCwd(focus.path) : fullTitle}
        tooltipWhen={focus ? "always" : "overflow"}
        onClick={() => {
          if (open) closePicker();
          else openPicker();
        }}
        onKeyDown={(event) => {
          if (open || event.key !== "ArrowDown") return;
          event.preventDefault();
          openPicker();
        }}
        className="flex w-fit min-w-0 max-w-full items-center gap-0.5"
      >
        {showProjectIdentity && projectIcon ? (
          <span className="grid size-4 shrink-0 place-items-center">{projectIcon}</span>
        ) : null}
        {showProjectIdentity ? (
          <MiddleTruncate
            mode="text"
            tail={shortProject ? 0 : 3}
            className={
              shortProject ? "shrink-0 @max-[280px]/workspace-pane:shrink" : "min-w-[6ch] shrink"
            }
          >
            {project}
          </MiddleTruncate>
        ) : null}
        {copyName ? (
          <>
            {focus || !hasAll ? (
              <GitBranch
                aria-hidden
                data-workspace-copy-decoration
                className="icon-xs shrink-0"
                tone="secondary"
              />
            ) : showProjectIdentity ? (
              <ChevronRight
                aria-hidden
                data-workspace-copy-decoration
                className="icon-xs shrink-0"
                tone="secondary"
              />
            ) : null}
            <MiddleTruncate
              mode="text"
              tail={shortCopyName || allSelected ? 0 : 3}
              tone="muted"
              className={copyNameWidth}
              data-workspace-copy-name
            >
              {copyName}
            </MiddleTruncate>
          </>
        ) : null}
      </Button>
      {open ? (
        <Popover
          anchor={anchor}
          side="bottom"
          align="start"
          minWidth={280}
          maxHeight={360}
          onDismiss={() => {
            if (!creating) closePicker();
          }}
          kind="dialog"
          aria-label={t("Worktrees")}
          className="flex flex-col overflow-hidden"
        >
          <PopoverSearchHeader
            {...list.searchProps}
            size="md"
            label={t("Search worktrees")}
            placeholder={t("Search or create a worktree…")}
            value={query}
            disabled={creating}
            onValueChange={(value) => {
              setQuery(value);
              setActivePath(null);
              setCreationError(undefined);
            }}
            onSubmit={() => {
              if (list.activeIndex >= 0) list.commit();
              else if (canCreate) void create();
            }}
          />
          <WorktreeList controller={list} loading={!data && !error} />
          {creationError || switchError || error ? (
            <InlineError
              inset="row"
              className="shrink-0"
              details={creationError || switchError || error}
              retry={
                error
                  ? {
                      onRetry: () => void refresh(),
                      pending: loading,
                      disabled: creating || pending,
                    }
                  : undefined
              }
            >
              {creationError
                ? t("Couldn’t create worktree")
                : switchError
                  ? t("Couldn’t switch worktree")
                  : t("Couldn’t load worktrees")}
            </InlineError>
          ) : null}
          {canCreate ? (
            <div className="shrink-0">
              <Button
                variant="item"
                motion="none"
                type="button"
                fullWidth
                align="start"
                loading={creating}
                startIcon={<Plus className="icon-md" strokeWidth={1.75} />}
                onClick={() => void create()}
                tooltip={t("Create worktree {p0}", { p0: createName })}
                tooltipWhen="overflow"
              >
                <Text size="inherit" tone="inherit" truncate className="min-w-0">
                  {t("Create worktree {p0}", { p0: createName })}
                </Text>
              </Button>
            </div>
          ) : null}
        </Popover>
      ) : null}
    </>
  );
}

/** Detached HEAD wording shared by picker rows and the sidebar title. */
function detachedLabel(head?: string) {
  return head ? t("Detached {p0}", { p0: shortSha(head) }) : t("Detached HEAD");
}

/** Tabs a worktree keeps open while another one is shown. */
function OpenTabs({ stats }: { stats?: { tabs: number; busy: boolean } }) {
  useLocale();
  if (!stats?.tabs) return null;
  const label = stats.busy
    ? stats.tabs === 1
      ? t("{p0} open tab, working", { p0: stats.tabs })
      : t("{p0} open tabs, working", { p0: stats.tabs })
    : stats.tabs === 1
      ? t("{p0} open tab", { p0: stats.tabs })
      : t("{p0} open tabs", { p0: stats.tabs });
  return (
    <Tooltip label={label}>
      <Text
        size="caption"
        tone="secondary"
        className="flex shrink-0 items-center gap-1 tabular-nums"
      >
        <span className="sr-only">{label}</span>
        {stats.busy ? (
          <Spinner size="xs" />
        ) : (
          <AppWindow aria-hidden className="icon-xs shrink-0" tone="secondary" />
        )}
        <span aria-hidden>{stats.tabs}</span>
      </Text>
    </Tooltip>
  );
}
