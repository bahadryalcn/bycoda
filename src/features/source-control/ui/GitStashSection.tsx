import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { ActionHost, InlineAction, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { errorText } from "../../../shared/lib/errors";
import { t, useLocale } from "../../../shared/i18n/git";
import { useCallback, useState } from "react";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { Archive, Check, Download, Plus, Trash2 } from "../../../shared/ui/icons";
import {
  gitStash,
  gitStashAction,
  gitStashList,
  notifyGitChanged,
  type GitHistoryCommit,
  type GitStashEntry,
} from "../../../platform/tauri/fs";
import { GIT_ACTIONS, useRemoteSupports } from "../../connections/public/remoteCapabilities";
import { useGitResource } from "../hooks/useGitResource";
import { shortSha } from "../../../shared/lib/shortSha";
import { GitFeedback, GitLoading } from "./GitFeedback";
import {
  gitPanelRuntime,
  useGitPanelState,
  withGitOperation,
  setGitFeedback,
} from "../model/gitPanelState";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";

type Props = {
  cwd: string;
  enabled: boolean;
  hasChanges: boolean;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
  /** True when rendered inside the bottom dock's upward Popover (no outer top border, always open). */
  popover?: boolean;
};

let stashOpen = false;

/** A stash is a commit, so the commit diff view can show what it holds. */
export function stashCommit(entry: GitStashEntry): GitHistoryCommit {
  return {
    sha: entry.sha,
    shortSha: shortSha(entry.sha),
    parents: [],
    author: "",
    timestamp: entry.timestamp,
    subject: entry.message,
    refs: [],
    head: false,
  };
}

/** Lists the repository's stashes. On another machine, needs a host with `git.actions`. */
export function GitStashSection({
  cwd,
  enabled,
  hasChanges,
  onOpenCommit,
  popover = false,
}: Props) {
  useLocale();
  const supported = useRemoteSupports(cwd, GIT_ACTIONS) === true;
  const active = enabled && !!cwd && cwd !== "~" && supported;
  const [open, setOpen] = useState(stashOpen);
  const isOpen = popover || open;
  const { confirm, dialog: confirmElement } = useConfirm();
  const [busy] = useGitPanelState(cwd, "busy");
  const [stashAction, setStashAction] = useGitPanelState(cwd, "stashAction");
  const read = useCallback(() => gitStashList(cwd), [cwd]);
  const { data, loading, error, refresh } = useGitResource(cwd, `stashes:${cwd}`, active, read);
  const entries = data ?? [];
  const [menu, setMenu] = useState<{ entry: GitStashEntry; anchor: HTMLElement } | null>(null);

  if (!active) return null;

  const run = async (target: "create" | `entry:${string}`, work: () => Promise<unknown>) => {
    if (gitPanelRuntime(cwd).state.busy) return;
    setStashAction(target);
    try {
      await withGitOperation(cwd, t("Updating stash…"), work);
    } catch (error) {
      setGitFeedback(cwd, {
        kind: "error",
        get title() {
          return t("Couldn’t update stash");
        },
        detail: errorText(error),
      });
    } finally {
      setStashAction(null);
      notifyGitChanged(cwd, "refs");
    }
  };

  const drop = async (entry: GitStashEntry) => {
    const confirmed = await confirm({
      title: t('Drop "{p0}"?', { p0: entry.message }),
      message: t("The stashed changes are lost."),
      confirmLabel: t("Drop"),
    });
    if (confirmed)
      await run(`entry:${entry.sha}`, () => gitStashAction(cwd, "drop", entry.index, entry.sha));
  };

  return (
    <div
      {...(popover
        ? { className: "flex min-h-0 flex-col" }
        : surfaceAttributes({ frame: "pane", edge: "top" }, "shrink-0"))}
    >
      {confirmElement}
      <SectionLabel
        className="px-1.5"
        collapsible={!popover}
        expanded={isOpen}
        count={entries.length}
        onExpandedChange={
          popover
            ? undefined
            : () => {
                stashOpen = !open;
                setOpen(stashOpen);
              }
        }
        actions={
          <Button
            iconOnly
            size="sm"
            label={t("Stash all changes")}
            tooltip={t("Stash all changes, including untracked files")}
            variant="ghost"
            motion="none"
            type="button"
            disabled={stashAction !== "create" && (!!busy || !hasChanges)}
            disabledReason={
              stashAction === "create"
                ? undefined
                : busy
                  ? t("Wait for the current operation to finish")
                  : hasChanges
                    ? undefined
                    : t("There are no changes to stash.")
            }
            loading={stashAction === "create"}
            loadingLabel={t("Stashing…")}
            onClick={() => void run("create", () => gitStash(cwd))}
          >
            <Plus className="icon-sm" strokeWidth={1.5} />
          </Button>
        }
      >
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <Archive className="icon-sm shrink-0" strokeWidth={1.5} />
          <span>{t("Stashes")}</span>
        </span>
      </SectionLabel>
      {error ? (
        <GitFeedback
          title={t("Couldn’t load stashes")}
          detail={error}
          stale={data !== null}
          onRetry={refresh}
        />
      ) : null}
      {isOpen ? (
        loading && data == null ? (
          <GitLoading text={t("Loading…")} />
        ) : entries.length === 0 && !error ? (
          <EmptyState size="inline" kind="empty" inset="row" description={t("No stashes")} />
        ) : (
          <ul className="max-h-[min(10rem,20vh)] overflow-y-auto pb-1">
            {entries.map((entry) => (
              <li key={entry.sha}>
                <ActionHost controlMinHeight="compact" padding={{ end: "xs" }} className="mx-1">
                  <Button
                    variant="item"
                    size="sm"
                    motion="none"
                    type="button"
                    tooltip={entry.message}
                    tooltipWhen="overflow"
                    onClick={() => onOpenCommit(stashCommit(entry))}
                    className="min-w-0 flex-1 justify-start"
                  >
                    <Text size="inherit" tone="inherit" truncate className="min-w-0">
                      {entry.message}
                    </Text>
                  </Button>
                  <InlineAction
                    label={t("Pop")}
                    reveal="always"
                    disabled={!!busy}
                    onClick={() =>
                      void run(`entry:${entry.sha}`, () =>
                        gitStashAction(cwd, "pop", entry.index, entry.sha),
                      )
                    }
                  >
                    <Download className="icon-sm" />
                  </InlineAction>
                  <InlineAction
                    label={t("Drop")}
                    reveal="always"
                    disabled={!!busy}
                    onClick={() => void drop(entry)}
                  >
                    <Trash2 className="icon-sm" />
                  </InlineAction>
                  <InlineMoreAction
                    label={t("Actions for {p0}", { p0: entry.message })}
                    disabled={!!busy && stashAction !== `entry:${entry.sha}`}
                    loading={stashAction === `entry:${entry.sha}`}
                    loadingLabel={t("Working…")}
                    expanded={menu?.entry.sha === entry.sha}
                    onOpen={(anchor) => setMenu({ entry, anchor })}
                  />
                </ActionHost>
              </li>
            ))}
          </ul>
        )
      ) : null}
      {menu ? (
        <DropdownMenu
          anchor={menu.anchor}
          label={t("Stashes")}
          onClose={() => setMenu(null)}
          items={[
            {
              kind: "item",
              id: "apply",
              label: t("Apply"),
              icon: <Check className="icon-sm" strokeWidth={1.5} />,
              disabled: !!busy,
            },
            {
              kind: "item",
              id: "pop",
              label: t("Pop"),
              icon: <Download className="icon-sm" strokeWidth={1.5} />,
              disabled: !!busy,
            },
            { kind: "sep" },
            {
              kind: "item",
              id: "drop",
              label: t("Drop"),
              icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
              danger: true,
              disabled: !!busy,
            },
          ]}
          onPick={(id) => {
            const entry = menu.entry;
            setMenu(null);
            if (busy) return;
            if (id === "drop") void drop(entry);
            else if (id === "apply" || id === "pop")
              void run(`entry:${entry.sha}`, () => gitStashAction(cwd, id, entry.index, entry.sha));
          }}
        />
      ) : null}
    </div>
  );
}
