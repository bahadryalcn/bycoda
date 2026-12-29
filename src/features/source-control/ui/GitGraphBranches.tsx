import { presentRemoteError } from "../../connections/public/remoteFailure";
import { ActionHost, InlineMoreAction } from "../../../shared/ui/ActionHost";
import { Button } from "../../../shared/ui/Button";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { Text } from "../../../shared/ui/Text";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { pathKey } from "../../../shared/lib/paths";
import { useState, useMemo, useDeferredValue } from "react";
import { t, useLocale } from "../../../shared/i18n/git";
import {
  ArrowLeftRight,
  Check,
  GitBranch,
  GitMerge,
  Pencil,
  Plus,
  Trash2,
} from "../../../shared/ui/icons";
import {
  gitBranches,
  gitCheckout,
  gitCreateBranchFrom,
  gitDeleteRemoteBranch,
  gitMerge,
  gitRebase,
  gitRenameBranch,
  type GitBranchInfo,
} from "../../../platform/tauri/fs";
import { useCallback } from "react";
import { useGitResource } from "../hooks/useGitResource";
import { deleteLocalBranch } from "../model/deleteBranch";
import { confirmGitAction } from "../model/gitConfirmation";
import { deleteRemoteBranchCopy } from "./gitConfirmCopy";
import { ExplorerMenu, type ExplorerMenuItem } from "../../files/public/ExplorerMenu";

import { RefNameDialog } from "./RefNameDialog";

export type GraphRunOptions = {
  /** Caller owns error display (for example an inline modal error); do not publish global feedback. */
  inlineError?: boolean;
  /** Action is safe to retry from the workspace banner. */
  retryable?: boolean;
  /** Custom retry callback when retry must re-verify repository state before repeating the action. */
  retry?: () => Promise<void>;
  /** Operation can leave working-tree conflicts that require returning to Working tree view. */
  revealConflicts?: boolean;
};

export type GraphRun = (
  label: string,
  action: () => Promise<unknown>,
  options?: GraphRunOptions,
) => Promise<boolean>;
const reference = (branch: GitBranchInfo) =>
  branch.remote ? `${branch.remote}/${branch.name}` : branch.name;

export function GitGraphBranches({
  cwd,
  disabled,
  run,
}: {
  cwd: string;
  disabled: boolean;
  run: GraphRun;
}) {
  useLocale();
  const read = useCallback(() => gitBranches(cwd), [cwd]);
  const { data, error, loading, refresh } = useGitResource(
    cwd,
    `graph-branches:${cwd}`,
    true,
    read,
  );
  const [query, setQuery] = useRetainedState(`git-branches:${pathKey(cwd)}:query`, "");
  const [menu, setMenu] = useState<{
    branch: GitBranchInfo;
    anchor: HTMLElement;
  } | null>(null);
  const [naming, setNaming] = useState<{
    reference: string;
    rename?: boolean;
  } | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const deferredQuery = useDeferredValue(query).trim().toLowerCase();
  const [collapsed, setCollapsed] = useRetainedState(`git-branches:${pathKey(cwd)}:collapsed`, {
    local: false,
    remote: false,
  });
  const branches = useMemo(
    () =>
      (data?.branches ?? [])
        .filter((branch) => reference(branch).toLowerCase().includes(deferredQuery))
        .sort((a, b) => Number(b.current && !b.remote) - Number(a.current && !a.remote)),
    [data?.branches, deferredQuery],
  );
  const create = (ref: string) => {
    setNameError(null);
    setNaming({ reference: ref });
  };
  const pick = async (id: string, branch: GitBranchInfo) => {
    const ref = reference(branch);
    if (id === "create") return create(ref);
    if (id === "rename") {
      setNameError(null);
      setNaming({ reference: branch.name, rename: true });
      return;
    }
    if (id === "delete") {
      await run(t("Deleting branch…"), () => deleteLocalBranch(cwd, branch.name));
      return;
    }
    if (id === "delete-remote" && branch.remote) {
      if (await confirmGitAction(deleteRemoteBranchCopy(ref)))
        await run(t("Deleting remote branch…"), () =>
          gitDeleteRemoteBranch(cwd, branch.remote!, branch.name),
        );
      return;
    }
    await run(
      t("Updating branches…"),
      () =>
        id === "merge"
          ? gitMerge(cwd, ref)
          : id === "rebase"
            ? gitRebase(cwd, ref)
            : gitCheckout(cwd, branch.name, branch.remote),
      { revealConflicts: id === "merge" || id === "rebase" },
    );
  };
  const items = (branch: GitBranchInfo): ExplorerMenuItem[] => [
    {
      kind: "item",
      id: "checkout",
      label: t("Checkout"),
      disabled: branch.current && !branch.remote,
      icon: <GitBranch className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "create",
      label: t("Create branch from here…"),
      icon: <Plus className="icon-sm" strokeWidth={1.5} />,
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "merge",
      label: t("Merge into current branch"),
      disabled: branch.current || !!data?.detached,
      icon: <GitMerge className="icon-sm" strokeWidth={1.5} />,
    },
    {
      kind: "item",
      id: "rebase",
      label: t("Rebase current branch onto here"),
      disabled: branch.current || !!data?.detached,
      icon: <ArrowLeftRight className="icon-sm" strokeWidth={1.5} />,
    },
    ...(!branch.remote
      ? [
          {
            kind: "item" as const,
            id: "rename",
            label: t("Rename branch…"),
            icon: <Pencil className="icon-sm" strokeWidth={1.5} />,
          },
        ]
      : []),
    { kind: "sep" },
    {
      kind: "item",
      id: branch.remote ? "delete-remote" : "delete",
      label: branch.remote ? t("Delete from remote…") : t("Delete Branch…"),
      danger: true,
      disabled: branch.current && !branch.remote,
      icon: <Trash2 className="icon-sm" strokeWidth={1.5} />,
    },
  ];
  return (
    <section aria-label={t("Branches")} className="flex min-h-0 flex-1 flex-col">
      <PaneHeader
        titleAs="h3"
        title={t("Branches")}
        bordered={false}
        actions={
          <Button
            iconOnly
            size="sm"
            label={t("New branch")}
            variant="ghost"
            motion="none"
            type="button"
            disabled={disabled}
            disabledReason={disabled ? t("Wait for the current operation to finish") : undefined}
            onClick={() => create("HEAD")}
          >
            <Plus className="icon-sm" strokeWidth={1.5} />
          </Button>
        }
      />
      <div className="mx-2 mb-2">
        <SearchInput
          appearance="field"
          standalone
          aria-label={t("Filter branches")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Filter branches")}
          containerClassName="w-full"
        />
      </div>
      <div className="min-h-0 overflow-y-auto pb-3">
        {error ? <InlineError inset="row" details={error} retry={{ onRetry: refresh }} /> : null}
        {data?.detached ? (
          <InlineMessage tone="warning" live="off" inset="row">
            {t("Detached HEAD")}
          </InlineMessage>
        ) : null}
        {[false, true].map((remote) => {
          const group = remote ? "remote" : "local";
          const open = !!deferredQuery || !collapsed[group];
          return (
            <div key={String(remote)}>
              <SectionLabel
                className="px-1"
                collapsible
                expanded={open}
                count={data ? branches.filter((b) => !!b.remote === remote).length : undefined}
                onExpandedChange={() => setCollapsed({ ...collapsed, [group]: !collapsed[group] })}
              >
                {remote ? t("Remotes") : t("Local")}
              </SectionLabel>
              {open && loading && !data && !remote ? (
                <SkeletonList
                  rows={4}
                  leading="icon"
                  lines={1}
                  density="compact"
                  label={t("Loading branches…")}
                  className="mx-1"
                />
              ) : open ? (
                branches
                  .filter((b) => !!b.remote === remote)
                  .map((branch) => {
                    const current = branch.current && !remote;
                    return (
                      <ActionHost
                        key={reference(branch)}
                        selected={current}
                        controlMinHeight="compact"
                        padding={{ end: "xs" }}
                        className="mx-1"
                      >
                        <Button
                          variant="item"
                          size="sm"
                          motion="none"
                          type="button"
                          disabled={disabled || current}
                          disabledReason={
                            disabled
                              ? t("Wait for the current operation to finish")
                              : current
                                ? t("This is the current branch.")
                                : undefined
                          }
                          label={t("Switch to {p0}", { p0: reference(branch) })}
                          align="start"
                          onClick={() => void pick("checkout", branch)}
                          className="min-w-0 flex-1"
                        >
                          {current ? (
                            <Check className="icon-sm shrink-0" tone="accent" strokeWidth={1.5} />
                          ) : (
                            <GitBranch className="icon-sm shrink-0" strokeWidth={1.5} />
                          )}
                          <Text
                            as="span"
                            size="inherit"
                            tone={current ? "primary" : "inherit"}
                            truncate
                          >
                            {reference(branch)}
                          </Text>
                        </Button>
                        <InlineMoreAction
                          label={t("Actions for {p0}", { p0: reference(branch) })}
                          disabled={disabled}
                          expanded={menu?.branch === branch}
                          onOpen={(anchor) => setMenu({ branch, anchor })}
                        />
                      </ActionHost>
                    );
                  })
              ) : null}
            </div>
          );
        })}
        {!loading && !error && branches.length === 0 ? (
          <EmptyState
            size="inline"
            kind={deferredQuery ? "filtered" : "empty"}
            inset="row"
            description={t("No matching branches")}
          />
        ) : null}
      </div>
      {menu ? (
        <ExplorerMenu
          anchor={menu.anchor}
          ariaLabel={t("Branch actions")}
          items={items(menu.branch)}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            const branch = menu.branch;
            setMenu(null);
            void pick(id, branch);
          }}
        />
      ) : null}
      {naming ? (
        <RefNameDialog
          title={naming.rename ? t("Rename branch") : t("New branch")}
          label={t("Branch name")}
          placeholder={t("feature/my-branch")}
          initialValue={naming.rename ? naming.reference : ""}
          submitLabel={naming.rename ? t("Save") : t("Create")}
          busy={disabled}
          error={nameError}
          onCancel={() => setNaming(null)}
          onSubmit={(name) =>
            void run(
              t("Updating branches…"),
              async () => {
                try {
                  if (naming.rename) await gitRenameBranch(cwd, naming.reference, name);
                  else await gitCreateBranchFrom(cwd, name, naming.reference);
                  setNaming(null);
                } catch (error) {
                  setNameError(presentRemoteError(error, { explicit: true }));
                  throw error;
                }
              },
              { inlineError: true },
            )
          }
        />
      ) : null}
    </section>
  );
}
