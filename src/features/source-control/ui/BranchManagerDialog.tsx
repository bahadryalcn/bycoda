import { presentRemoteError } from "../../connections/public/remoteFailure";
import { Button } from "../../../shared/ui/Button";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { t, useLocale } from "../../../shared/i18n/git";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { useState, type FormEvent } from "react";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import {
  ArrowLeftRight,
  Check,
  GitBranch,
  GitMerge,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "../../../shared/ui/icons";
import { DropdownMenu, type DropdownMenuItem } from "../../../shared/ui/DropdownMenu";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { Modal } from "../../../shared/ui/Modal";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import {
  gitCheckout,
  gitCreateBranch,
  gitDeleteRemoteBranch,
  gitMerge,
  gitRebase,
  gitRenameBranch,
  notifyGitChanged,
  type GitBranchInfo,
} from "../../../platform/tauri/fs";
import { useProjectBranchesState } from "../hooks/useProjectBranches";
import { deleteLocalBranch } from "../model/deleteBranch";
import { useGitPanelState, withGitOperation } from "../model/gitPanelState";

type Props = {
  cwd: string;
  onClose: () => void;
};

/** What git calls the branch:
ame` locally, `remote/name` for a remote one. */
function branchRef(branch: GitBranchInfo): string {
  return branch.remote ? `${branch.remote}/${branch.name}` : branch.name;
}

const ACTION = "shrink-0";

const INPUT = "min-w-0 flex-1";

/** The branch being created, or renamed from `from`. */
type Editing = { kind: "create" } | { kind: "rename"; from: string };

/** Switch to, merge, rebase, create, rename, and delete branches. Needs git.actions on a project on another machine. */
export function BranchManagerDialog({ cwd, onClose }: Props) {
  useLocale();
  const {
    branches,
    settled,
    unreachable,
    error: loadError,
    refreshing,
    refresh,
  } = useProjectBranchesState(cwd, true);
  const [localBusy, setBusy] = useState(false);
  const [checkoutBusy] = useGitPanelState(cwd, "busy");
  const busy = localBusy || !!checkoutBusy;
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<Editing | null>(null);
  const [draft, setDraft] = useState("");
  const [menu, setMenu] = useState<{
    branch: GitBranchInfo;
    anchor: HTMLElement;
  } | null>(null);
  const { confirm, dialog: confirmElement } = useConfirm();
  const current = branches?.detached ? null : (branches?.current ?? null);

  const needle = query.trim().toLowerCase();
  const listed = (branches?.branches ?? []).filter(
    (branch) => !needle || branchRef(branch).toLowerCase().includes(needle),
  );
  const localRows = listed.filter((branch) => !branch.remote);
  const remoteRows = listed.filter((branch) => branch.remote);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await withGitOperation(cwd, t("Updating branches…"), work);
      return true;
    } catch (err) {
      setError(presentRemoteError(err, { explicit: true }));
      return false;
    } finally {
      setBusy(false);
      // Also after a failure: a conflicted merge or rebase changed the tree.
      notifyGitChanged(cwd, "refs");
    }
  };

  const checkout = async (branch: GitBranchInfo) => {
    if (await run(() => gitCheckout(cwd, branch.name, branch.remote))) onClose();
  };

  const removeRemote = async (branch: GitBranchInfo) => {
    const { remote, name } = branch;
    if (!remote) return;
    const confirmed = await confirm({
      title: t("Delete {p0} from {p1}?", { p0: name, p1: remote }),
      confirmLabel: t("Delete"),
    });
    if (!confirmed) return;
    await run(() => gitDeleteRemoteBranch(cwd, remote, name));
  };

  const startEditing = (next: Editing) => {
    setError(null);
    setDraft(next.kind === "rename" ? next.from : "");
    setEditing(next);
  };

  const submitEditing = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = draft.trim();
    if (!editing || !name || busy) return;
    const done = await run(() =>
      editing.kind === "rename"
        ? gitRenameBranch(cwd, editing.from, name)
        : gitCreateBranch(cwd, name),
    );
    if (!done) return;
    setEditing(null);
    // A new branch is checked out, so there is nothing left to manage here.
    if (editing.kind === "create") onClose();
  };

  const renderForm = (label: string, submitLabel: string) => (
    <form
      className="flex min-h-(--ui-control-height) items-center gap-1.5 px-1"
      onSubmit={(event) => void submitEditing(event)}
    >
      <TextField
        hideLabel
        label=""
        type="text"
        value={draft}
        autoFocus
        aria-label={label}
        placeholder={label}
        spellCheck={false}
        autoComplete="off"
        disabled={busy}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || isImeComposition(event.nativeEvent)) return;
          event.stopPropagation();
          setEditing(null);
        }}
        fieldClassName="min-w-0 flex-1"
        className={INPUT}
      />
      <Button
        size="sm"
        variant="primary"
        motion="none"
        type="submit"
        disabled={busy || !draft.trim()}
        className={ACTION}
      >
        {submitLabel}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        motion="none"
        type="button"
        disabled={busy}
        onClick={() => setEditing(null)}
        className={ACTION}
      >
        {t("Cancel")}
      </Button>
    </form>
  );

  const renderRow = (branch: GitBranchInfo) => {
    const reference = branchRef(branch);
    const isCurrent = !branch.remote && branch.name === current;
    if (editing?.kind === "rename" && !branch.remote && editing.from === branch.name) {
      return (
        <li key={reference}>
          {renderForm(t("New name for {p0}", { p0: branch.name }), t("Save"))}
        </li>
      );
    }
    return (
      <li key={reference} className="flex min-h-(--ui-control-height) items-center gap-1 px-1">
        {isCurrent ? (
          <Check className="icon-sm shrink-0" strokeWidth={1.5} />
        ) : (
          <GitBranch className="icon-sm shrink-0" tone="secondary" strokeWidth={1.5} />
        )}
        <OverflowTooltip label={reference}>
          <Text
            size="secondary"
            tone={isCurrent ? "primary" : "secondary"}
            weight={isCurrent ? "medium" : undefined}
            truncate
            className="min-w-0 flex-1"
          >
            {reference}
          </Text>
        </OverflowTooltip>
        {isCurrent ? null : (
          <Button
            size="sm"
            variant="ghost"
            motion="none"
            type="button"
            disabled={busy}
            onClick={() => void checkout(branch)}
            className={ACTION}
          >
            {t("Checkout")}
          </Button>
        )}
        {!current && branch.remote ? (
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            motion="none"
            type="button"
            label={t("Delete {p0} from {p1}", { p0: branch.name, p1: branch.remote })}
            aria-haspopup="dialog"
            disabled={busy}
            onClick={() => void removeRemote(branch)}
          >
            <Trash2 className="icon-sm" strokeWidth={1.5} />
          </Button>
        ) : (
          <Button
            iconOnly
            size="sm"
            variant="ghost"
            motion="none"
            type="button"
            label={t("More actions")}
            aria-haspopup="menu"
            aria-expanded={menu?.branch === branch}
            disabled={busy}
            onClick={(event) =>
              setMenu(menu?.branch === branch ? null : { branch, anchor: event.currentTarget })
            }
          >
            <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
          </Button>
        )}
      </li>
    );
  };

  const menuItems = (branch: GitBranchInfo): DropdownMenuItem[] => {
    const reference = branchRef(branch);
    const isCurrent = !branch.remote && branch.name === current;
    const items: DropdownMenuItem[] = [];
    if (current && !isCurrent) {
      items.push(
        {
          kind: "item",
          id: "merge",
          label: t("Merge"),
          icon: <GitMerge className="icon-sm" strokeWidth={1.5} />,
          title: t("Merge {p0} into {p1}", { p0: reference, p1: current }),
        },
        {
          kind: "item",
          id: "rebase",
          label: t("Rebase"),
          icon: <ArrowLeftRight className="icon-sm" strokeWidth={1.5} />,
          title: t("Rebase {p0} onto {p1}", { p0: current, p1: reference }),
        },
      );
    }
    if (!branch.remote)
      items.push({
        kind: "item",
        id: "rename",
        label: t("Rename"),
        icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
      });
    if (items.length) items.push({ kind: "sep" });
    items.push({
      kind: "item",
      id: "delete",
      label: t("Delete"),
      icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
      danger: true,
      disabled: isCurrent,
      title: branch.remote
        ? t("Delete {p0} from {p1}", { p0: branch.name, p1: branch.remote })
        : isCurrent
          ? t("Cannot delete the current branch")
          : undefined,
    });
    return items;
  };

  const pickMenu = (id: string) => {
    if (!menu) return;
    const { branch } = menu;
    const reference = branchRef(branch);
    if (id === "merge") void run(() => gitMerge(cwd, reference));
    else if (id === "rebase") void run(() => gitRebase(cwd, reference));
    else if (id === "rename") startEditing({ kind: "rename", from: branch.name });
    else if (id === "delete") {
      if (branch.remote) void removeRemote(branch);
      else void run(() => deleteLocalBranch(cwd, branch.name));
    }
  };

  const section = (title: string, rows: GitBranchInfo[]) =>
    rows.length === 0 ? null : (
      <li key={title}>
        <SectionLabel className="px-1 pt-2 pb-1">{title}</SectionLabel>
        <ul>{rows.map(renderRow)}</ul>
      </li>
    );

  return (
    <Modal
      languageDomain="git"
      title={t("Branches")}
      size="md"
      fitViewport
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="flex min-h-0 flex-col gap-2">
        <div className="flex items-center gap-2">
          <SearchInput
            appearance="field"
            standalone
            type="text"
            value={query}
            placeholder={t("Filter branches")}
            aria-label={t("Filter branches")}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            containerClassName="min-w-0 flex-1"
          />
          <Button
            size="sm"
            variant="ghost"
            motion="none"
            type="button"
            disabled={busy}
            startIcon={<Plus className="icon-sm" strokeWidth={1.5} />}
            onClick={() => startEditing({ kind: "create" })}
          >
            {t("New branch")}
          </Button>
        </div>
        {editing?.kind === "create" ? renderForm(t("New branch name"), t("Create")) : null}
        {error ? (
          <InlineError details={error} className="max-h-24 overflow-y-auto whitespace-pre-wrap">
            {t("Couldn’t update branches")}
          </InlineError>
        ) : null}
        {unreachable || loadError ? (
          <InlineError
            details={loadError ?? undefined}
            retry={
              loadError && refresh
                ? {
                    onRetry: () => void refresh(),
                    pending: refreshing,
                    disabled: busy,
                  }
                : undefined
            }
            className="max-h-24 overflow-y-auto whitespace-pre-wrap"
          >
            {loadError
              ? branches?.branches.length
                ? t("Couldn’t refresh {p0}. Showing last loaded data.", { p0: t("Branches") })
                : t("Couldn’t load branches for this project.")
              : t("This machine is unreachable")}
          </InlineError>
        ) : null}
        {!settled && !branches ? (
          <SkeletonList
            rows={5}
            heading
            leading="icon"
            lines={1}
            trailing="text"
            density="compact"
            label={t("Loading branches…")}
            className="px-1 py-2"
          />
        ) : listed.length === 0 ? (
          unreachable || loadError ? null : (
            <EmptyState
              size="inline"
              kind={needle ? "filtered" : "empty"}
              description={needle ? t("No matching branches") : t("No branches")}
            />
          )
        ) : (
          <ul className="min-h-0 overflow-y-auto">
            {section(t("Local"), localRows)}
            {section(t("Remote"), remoteRows)}
          </ul>
        )}
      </div>
      {confirmElement}
      {menu ? (
        <DropdownMenu
          anchor={menu.anchor}
          label={t("Branch actions")}
          items={menuItems(menu.branch)}
          onPick={pickMenu}
          onClose={() => setMenu(null)}
        />
      ) : null}
    </Modal>
  );
}
