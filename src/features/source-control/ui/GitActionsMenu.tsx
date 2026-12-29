import { errorText } from "../../../shared/lib/errors";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useT } from "../../../shared/i18n/git";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useStableCallback } from "../../../shared/hooks/useStableCallback";
import {
  MoreHorizontal,
  ArrowDownCircle,
  CloudUpload,
  RefreshCw,
  Plus,
  Check,
} from "../../../shared/ui/icons";
import { ExplorerMenu } from "../../files/public/ExplorerMenu";
import { Button } from "../../../shared/ui/Button";
import { Spinner } from "../../../shared/ui/Spinner";
import {
  gitBranches,
  gitCreateBranch,
  gitCreateBranchFrom,
  gitCreateTag,
  gitDeleteTag,
  gitFetch,
  gitOperationAbort,
  gitOperationState,
  gitPull,
  gitPush,
  gitRemoteAdd,
  gitRemoteRemove,
  gitRemotes,
  gitRenameBranch,
  gitMerge,
  gitRebase,
  gitStash,
  gitStashAction,
  gitStashClear,
  gitStashList,
  gitSync,
  gitTags,
  gitUndoLastCommit,
  type GitDiffIndex,
  type GitHistoryCommit,
  type GitOperation,
  type GitStashEntry,
  type GitStashMode,
} from "../../../platform/tauri/fs";
import {
  GIT_ACTIONS,
  GIT_STASH_CLEAR_SNAPSHOT,
  HOST_UPDATE_NOTICE,
  useRemoteSupports,
} from "../../connections/public/remoteCapabilities";
import { useProjectBranchesState } from "../hooks/useProjectBranches";
import { deleteLocalBranch } from "../model/deleteBranch";
import { isDivergedPull, operationLabel, operationSentence } from "../model/commitActions";
import type { GitOperationFeedback } from "../model/gitPanelState";
import {
  commitMenuOptions,
  gitActionsMenuItems,
  type CommitMenuOptions,
} from "../model/gitActionsMenu";
import { BranchManagerDialog } from "./BranchManagerDialog";
import { GitPickDialog, type PickItem } from "./GitPickDialog";
import { stashCommit } from "./GitStashSection";
import { RefNameDialog } from "./RefNameDialog";
import {
  gitPanelRuntime,
  setGitFeedback,
  withGitOperation,
  useGitPanelState,
} from "../model/gitPanelState";
import { confirmGitAction } from "../model/gitConfirmation";

/** The `busy` key the menu's own actions hold while they run. */
export const GIT_MENU_BUSY = "git-menu";

/** Tracks feedback notices published by menu lookups so a clean reload clears only its own notice. */
const lookupFeedbackNotices = new WeakSet<GitOperationFeedback>();

/** What the changed-files list exposes so the menu can drive its commit box. */
export type ChangesActions = {
  refreshPr?: () => void;
  commit: (options: CommitMenuOptions) => Promise<void>;
  runAll: (action: "stage" | "unstage" | "discard") => Promise<void>;
};

type Props = {
  onRefresh?: () => void;
  onManageWorktrees?: () => void;
  headerDisabled?: boolean;
  toolbar?: boolean;
  onRevealChanges?: () => void;
  /** Set on a repository section of several: adds the single-repository toggle to the menu. */
  repositoryScope?: { only: boolean; onToggle: () => void };
  cwd: string;
  index: GitDiffIndex | null;
  busy: string | null;
  setBusy: (value: string | null) => void;
  autoFetch: boolean;
  onToggleAutoFetch: () => void;
  changes: RefObject<ChangesActions | null>;
  onStatus: (text: string) => void;
  /** Names the running action ("Pulling…") beside the header spinner. */
  onPending?: (text: string | null) => void;
  /** Reload everything after git ran, whether or not it succeeded. */
  onMutated: () => void;
  onOpenCommit: (commit: GitHistoryCommit, pin?: boolean) => void;
};

type Lookup<T> =
  | { status: "pending" }
  | { status: "loaded"; value: T }
  | { status: "failed"; error: string };

/** What the open menu needs beyond the diff index. */
type MenuData = {
  operation: Lookup<GitOperation | null>;
  stashes: Lookup<number>;
  tags: Lookup<number>;
  remotes: Lookup<number>;
};

const PENDING_DATA: MenuData = {
  operation: { status: "pending" },
  stashes: { status: "pending" },
  tags: { status: "pending" },
  remotes: { status: "pending" },
};

function lookupErrors(data: MenuData): string[] {
  const errors: string[] = [];
  for (const entry of [data.operation, data.stashes, data.tags, data.remotes]) {
    if (entry.status === "failed" && entry.error && !errors.includes(entry.error)) {
      errors.push(entry.error);
    }
  }
  return errors;
}

type Dialog =
  | { kind: "branches" }
  | {
      kind: "pick";
      title: string;
      description?: string;
      placeholder: string;
      emptyText: string;
      items: PickItem[];
      onPick: (id: string) => void;
    }
  | {
      kind: "name";
      title: string;
      description?: string;
      label: string;
      placeholder: string;
      submitLabel: string;
      initialValue?: string;
      extra?: { label: string; placeholder: string };
      onSubmit: (name: string, extra: string) => void;
    };

/** The header "…" button and the source-control menu it opens. */
export function GitActionsMenu({
  onRefresh,
  onManageWorktrees,
  headerDisabled,
  toolbar = false,
  onRevealChanges,
  repositoryScope,
  cwd,
  index,
  busy,
  setBusy,
  autoFetch,
  onToggleAutoFetch,
  changes,
  onStatus,
  onPending,
  onMutated,
  onOpenCommit,
}: Props) {
  const t = useT();
  // Everything beyond Pull needs this computer or a host with `git.actions`.
  const [generating] = useGitPanelState(cwd, "generating");
  const supported = useRemoteSupports(cwd, GIT_ACTIONS);
  const clearSnapshotSupported = useRemoteSupports(cwd, GIT_STASH_CLEAR_SNAPSHOT);
  const actions = supported === true;
  const { branches } = useProjectBranchesState(cwd, actions);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [data, setDataState] = useState<MenuData>(PENDING_DATA);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const dataRef = useRef<MenuData>(PENDING_DATA);
  const loadGen = useRef(0);
  const activeCwdRef = useRef(cwd);
  const open = anchor !== null;

  const applyData = (next: MenuData) => {
    dataRef.current = next;
    setDataState(next);
  };

  const runLookups = async (targetCwd: string, mode: "all" | "failed") => {
    const gen = ++loadGen.current;
    const base = mode === "all" ? PENDING_DATA : dataRef.current;
    const needOperation = mode === "all" || base.operation.status !== "loaded";
    const needStashes = mode === "all" || base.stashes.status !== "loaded";
    const needTags = mode === "all" || base.tags.status !== "loaded";
    const needRemotes = mode === "all" || base.remotes.status !== "loaded";
    applyData({
      operation: needOperation ? { status: "pending" } : base.operation,
      stashes: needStashes ? { status: "pending" } : base.stashes,
      tags: needTags ? { status: "pending" } : base.tags,
      remotes: needRemotes ? { status: "pending" } : base.remotes,
    });
    const settled = await Promise.allSettled([
      needOperation
        ? gitOperationState(targetCwd)
        : Promise.resolve(base.operation.status === "loaded" ? base.operation.value : null),
      needStashes
        ? gitStashList(targetCwd).then((entries) => entries.length)
        : Promise.resolve(base.stashes.status === "loaded" ? base.stashes.value : 0),
      needTags
        ? gitTags(targetCwd).then((entries) => entries.length)
        : Promise.resolve(base.tags.status === "loaded" ? base.tags.value : 0),
      needRemotes
        ? gitRemotes(targetCwd).then((entries) => entries.length)
        : Promise.resolve(base.remotes.status === "loaded" ? base.remotes.value : 0),
    ]);
    if (loadGen.current !== gen) return;
    const toLookup = <T,>(
      result: PromiseSettledResult<T>,
      previous: Lookup<T>,
      ran: boolean,
    ): Lookup<T> => {
      if (!ran) return previous;
      return result.status === "fulfilled"
        ? { status: "loaded", value: result.value }
        : { status: "failed", error: presentRemoteError(result.reason, { explicit: true }) };
    };
    const next: MenuData = {
      operation: toLookup(settled[0], base.operation, needOperation),
      stashes: toLookup(settled[1], base.stashes, needStashes),
      tags: toLookup(settled[2], base.tags, needTags),
      remotes: toLookup(settled[3], base.remotes, needRemotes),
    };
    applyData(next);
    const errors = lookupErrors(next);
    if (errors.length > 0) {
      const feedback: GitOperationFeedback = {
        kind: "error",
        title: t("Couldn’t load Git options"),
        detail: errors.join("\n"),
        retry: async () => {
          if (activeCwdRef.current !== targetCwd) return;
          await runLookups(targetCwd, "failed");
        },
      };
      lookupFeedbackNotices.add(feedback);
      setGitFeedback(targetCwd, feedback);
    } else {
      const currentFeedback = gitPanelRuntime(targetCwd).state.feedback;
      if (currentFeedback && lookupFeedbackNotices.has(currentFeedback)) {
        setGitFeedback(targetCwd, null);
      }
    }
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resets menu lookup cache and cancels pending retries when checkout changes.
  useEffect(() => {
    activeCwdRef.current = cwd;
    loadGen.current += 1;
    applyData(PENDING_DATA);
    return () => {
      activeCwdRef.current = "";
      loadGen.current += 1;
    };
  }, [cwd]);

  const loadOptions = useStableCallback(runLookups);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- syncs open menu availability with Git operation and ref state for the current checkout.
  useEffect(() => {
    if (!open || !actions) return;
    void loadOptions(cwd, "all");
    return () => {
      loadGen.current += 1;
    };
  }, [open, actions, cwd, loadOptions]);

  const branch = index?.branch ?? null;
  const onlyRepository = repositoryScope?.only;
  const operation = data.operation.status === "loaded" ? data.operation.value : null;
  const stashCount = data.stashes.status === "loaded" ? data.stashes.value : 0;
  const tagCount = data.tags.status === "loaded" ? data.tags.value : 0;
  const remoteCount = data.remotes.status === "loaded" ? data.remotes.value : 0;
  const lookupFailed = lookupErrors(data).length > 0;
  const items = useMemo(() => {
    const files = index?.files ?? [];
    const others = (branches?.branches ?? []).filter((item) => !item.current);
    return gitActionsMenuItems(
      {
        actions,
        updateNotice: supported === false ? HOST_UPDATE_NOTICE : null,
        busy: busy !== null,
        generating: !!generating,
        branch,
        hasCommits: Boolean(index?.head),
        hasRemote: Boolean(index?.remote),
        hasUpstream: Boolean(index?.upstream),
        ahead: index?.ahead ?? 0,
        stagedCount: files.filter((file) => file.staged).length,
        unstagedCount: files.filter((file) => file.unstaged).length,
        changedCount: files.length,
        otherBranchCount: others.length,
        otherLocalBranchCount: others.filter((item) => !item.remote).length,
        autoFetch,
        repositoryScope: onlyRepository === undefined ? undefined : { only: onlyRepository },
        operation,
        stashCount,
        canClearStashes: clearSnapshotSupported === true,
        clearStashesUnsupported: clearSnapshotSupported === false,
        tagCount,
        remoteCount,
        lookupFailed,
      },
      t,
    );
  }, [
    actions,
    autoFetch,
    branch,
    branches,
    busy,
    clearSnapshotSupported,
    generating,
    index,
    lookupFailed,
    onlyRepository,
    operation,
    remoteCount,
    stashCount,
    supported,
    t,
    tagCount,
  ]);

  const run = async (
    work: () => Promise<unknown>,
    status?: string,
    pending?: string,
    alternateFor?: (detail: string) => GitOperationFeedback["alternate"],
  ) => {
    if (gitPanelRuntime(cwd).state.busy) return;
    setGitFeedback(cwd, null);
    setBusy(GIT_MENU_BUSY);
    onPending?.(pending ?? null);
    try {
      await work();
      // One channel for the outcome: the header status, not a second success row.
      if (status) onStatus(status);
    } catch (error) {
      const detail = errorText(error);
      setGitFeedback(cwd, {
        kind: "error",
        alternate: alternateFor?.(detail),
        get title() {
          // The progress label names the action ("Pulling…" -> "Pulling failed").
          return pending
            ? t("{p0} failed", { p0: pending.replace(/…$/, "") })
            : t("Git operation failed");
        },
        detail,
        // Only the repeatable network actions (pull, push, fetch, sync) offer Try again.
        retry: pending
          ? async () => {
              await run(work, status, pending, alternateFor);
            }
          : undefined,
      });
    } finally {
      onPending?.(null);
      setBusy(null);
      onMutated();
    }
  };

  /** Load a list for a pick dialog, then show it. */
  const choose = async (
    load: () => Promise<PickItem[]>,
    dialog: Omit<Extract<Dialog, { kind: "pick" }>, "kind" | "items">,
  ) => {
    try {
      const items = await withGitOperation(cwd, t("Loading Git options…"), load);
      setDialog({ kind: "pick", items, ...dialog });
    } catch (error) {
      setGitFeedback(cwd, {
        kind: "error",
        get title() {
          return t("Couldn’t load Git options");
        },
        detail: errorText(error),
        retry: async () => choose(load, dialog),
      });
    }
  };

  const askName = (
    spec: Omit<Extract<Dialog, { kind: "name" }>, "kind" | "onSubmit">,
    submit: (name: string, extra: string) => Promise<unknown>,
    status?: string,
  ) =>
    setDialog({
      kind: "name",
      ...spec,
      onSubmit: (name, extra) => {
        setDialog(null);
        void run(() => submit(name, extra), status);
      },
    });

  /** Branches to pick from; `localOnly` and `skipCurrent` narrow the list. */
  const branchItems = async (localOnly: boolean, skipCurrent: boolean) => {
    const listed = await gitBranches(cwd);
    return listed.branches
      .filter((item) => !(localOnly && item.remote) && !(skipCurrent && item.current))
      .map((item): PickItem => {
        const ref = item.remote ? `${item.remote}/${item.name}` : item.name;
        return {
          id: ref,
          label: ref,
          detail: item.remote ? t("remote") : undefined,
        };
      });
  };

  const stashItems = async () => {
    const entries = await gitStashList(cwd);
    return {
      entries,
      items: entries.map((entry): PickItem => ({
        id: String(entry.index),
        label: entry.message,
        detail: `stash@{${entry.index}}`,
      })),
    };
  };

  const pickStash = async (
    title: string,
    onEntry: (entry: GitStashEntry, count: number) => void,
  ) => {
    let entries: GitStashEntry[] = [];
    await choose(
      async () => {
        const listed = await stashItems();
        entries = listed.entries;
        return listed.items;
      },
      {
        title,
        get placeholder() {
          return t("Filter stashes");
        },
        get emptyText() {
          return t("No stashes");
        },
        onPick: (id) => {
          setDialog(null);
          const entry = entries.find((candidate) => String(candidate.index) === id);
          if (entry) onEntry(entry, entries.length);
        },
      },
    );
  };

  const stashWith = (mode: GitStashMode) =>
    run(() => gitStash(cwd, undefined, mode), t("Changes stashed"));

  const undoLastCommit = async () => {
    if (
      index?.headPushed &&
      !(await confirmGitAction({
        title: t("Undo pushed commit?"),
        message: t(
          "The last commit is already pushed. Pushing the result later needs a force push from the terminal.",
        ),
        confirmLabel: t("Undo commit"),
      }))
    ) {
      return;
    }
    await run(() => gitUndoLastCommit(cwd), t("Last commit undone"));
  };

  const abortOperation = async () => {
    if (!operation) return;
    if (
      !(await confirmGitAction({
        title: operationSentence(operation, "abort-question"),
        message: t("Changes made while resolving it are discarded."),
        // The same label as the menu item: the translated name is never lower-cased.
        confirmLabel: t("Abort {p0}", { p0: operationLabel(operation) }),
      }))
    ) {
      return;
    }
    await run(() => gitOperationAbort(cwd));
  };

  const handle = async (id: string) => {
    if (commitMenuOptions(id) || id === "stage-all" || id === "unstage-all" || id === "discard-all")
      onRevealChanges?.();
    const commit = commitMenuOptions(id);
    if (commit) return void changes.current?.commit(commit);
    switch (id) {
      case "repository-scope":
        return repositoryScope?.onToggle();
      case "pull":
        return run(
          () => gitPull(cwd),
          undefined,
          t("Pulling…"),
          (detail) =>
            isDivergedPull(detail)
              ? {
                  label: t("Pull (Rebase)"),
                  run: () => run(() => gitPull(cwd, true), undefined, t("Pulling…")),
                }
              : undefined,
        );
      case "pull-rebase":
        return run(() => gitPull(cwd, true), undefined, t("Pulling…"));
      case "push":
      case "branch-publish":
        return run(() => gitPush(cwd), undefined, t("Pushing…"));
      case "sync":
        return run(() => gitSync(cwd), undefined, t("Syncing…"));
      case "fetch":
        return run(() => gitFetch(cwd), undefined, t("Fetching…"));
      case "fetch-prune":
        return run(() => gitFetch(cwd, true), undefined, t("Fetching…"));
      case "auto-fetch":
        return onToggleAutoFetch();
      case "checkout":
        return setDialog({ kind: "branches" });
      case "undo-commit":
        return undoLastCommit();
      case "abort-operation":
        return abortOperation();
      case "stage-all":
        return void changes.current?.runAll("stage");
      case "unstage-all":
        return void changes.current?.runAll("unstage");
      case "discard-all":
        return void changes.current?.runAll("discard");
      case "branch-merge":
        return choose(() => branchItems(false, true), {
          get title() {
            return t("Merge Branch");
          },
          description: branch ? t("Merge into {p0}", { p0: branch }) : undefined,
          get placeholder() {
            return t("Filter branches");
          },
          get emptyText() {
            return t("No other branches");
          },
          onPick: (ref) => {
            setDialog(null);
            void run(() => gitMerge(cwd, ref));
          },
        });
      case "branch-rebase":
        return choose(() => branchItems(false, true), {
          get title() {
            return t("Rebase Branch");
          },
          description: branch ? t("Rebase {p0} onto", { p0: branch }) : undefined,
          get placeholder() {
            return t("Filter branches");
          },
          get emptyText() {
            return t("No other branches");
          },
          onPick: (ref) => {
            setDialog(null);
            void run(() => gitRebase(cwd, ref));
          },
        });
      case "branch-create":
        return askName(
          {
            get title() {
              return t("New branch");
            },
            get label() {
              return t("Branch name");
            },
            get placeholder() {
              return t("feature/my-branch");
            },
            submitLabel: t("Create"),
          },
          (name) => gitCreateBranch(cwd, name),
        );
      case "branch-create-from":
        return choose(() => branchItems(false, false), {
          get title() {
            return t("Create branch from");
          },
          get placeholder() {
            return t("Filter branches");
          },
          get emptyText() {
            return t("No branches");
          },
          onPick: (ref) =>
            askName(
              {
                get title() {
                  return t("New branch");
                },
                // The base ref is the one fact the title and field do not state.
                get description() {
                  return t("From {p0}", { p0: ref });
                },
                get label() {
                  return t("Branch name");
                },
                get placeholder() {
                  return t("feature/my-branch");
                },
                submitLabel: t("Create"),
              },
              (name) => gitCreateBranchFrom(cwd, name, ref),
            ),
        });
      case "branch-rename":
        if (!branch) return;
        return askName(
          {
            get title() {
              return t("Rename branch");
            },
            get label() {
              return t("New name");
            },
            get placeholder() {
              return t("feature/my-branch");
            },
            submitLabel: t("Rename"),
            initialValue: branch,
          },
          (name) => gitRenameBranch(cwd, branch, name),
        );
      case "branch-delete":
        return choose(() => branchItems(true, true), {
          get title() {
            return t("Delete Branch");
          },
          get placeholder() {
            return t("Filter branches");
          },
          get emptyText() {
            return t("No other local branches");
          },
          onPick: (name) => {
            setDialog(null);
            void run(() => deleteLocalBranch(cwd, name));
          },
        });
      case "remote-add":
        return askName(
          {
            get title() {
              return t("Add Remote");
            },
            get label() {
              return t("Remote name");
            },
            get placeholder() {
              return t("origin");
            },
            submitLabel: t("Add Remote"),
            extra: {
              get label() {
                return t("Remote URL");
              },
              placeholder: t("https://github.com/owner/repo.git"),
            },
          },
          (name, url) => gitRemoteAdd(cwd, name, url),
        );
      case "remote-remove":
        return choose(
          async () =>
            (await gitRemotes(cwd)).map((remote): PickItem => ({
              id: remote.name,
              label: remote.name,
              detail: remote.url,
            })),
          {
            get title() {
              return t("Remove Remote");
            },
            get placeholder() {
              return t("Filter remotes");
            },
            get emptyText() {
              return t("No remotes");
            },
            onPick: (name) => {
              setDialog(null);
              void (async () => {
                const confirmed = await confirmGitAction({
                  title: t("Remove remote?"),
                  message: t(
                    "The remote “{p0}” and its remote-tracking branches are removed from this repository. Nothing changes on the server.",
                    { p0: name },
                  ),
                  confirmLabel: t("Remove remote"),
                });
                if (confirmed) await run(() => gitRemoteRemove(cwd, name));
              })();
            },
          },
        );
      case "stash":
        return stashWith("tracked");
      case "stash-untracked":
        return stashWith("untracked");
      case "stash-staged":
        return stashWith("staged");
      case "stash-apply-latest":
        return run(async () => {
          const entry = (await gitStashList(cwd))[0];
          if (!entry) throw new Error(t("No stashes"));
          await gitStashAction(cwd, "apply", entry.index, entry.sha);
        });
      case "stash-pop-latest":
        return run(async () => {
          const entry = (await gitStashList(cwd))[0];
          if (!entry) throw new Error(t("No stashes"));
          await gitStashAction(cwd, "pop", entry.index, entry.sha);
        });
      case "stash-apply":
        return pickStash(
          t("Apply Stash"),
          (entry) => void run(() => gitStashAction(cwd, "apply", entry.index, entry.sha)),
        );
      case "stash-pop":
        return pickStash(
          t("Pop Stash"),
          (entry) => void run(() => gitStashAction(cwd, "pop", entry.index, entry.sha)),
        );
      case "stash-drop":
        return pickStash(
          t("Drop Stash"),
          (entry) =>
            void (async () => {
              const confirmed = await confirmGitAction({
                title: t("Drop stash?"),
                message: t("“{p0}” and the changes stashed in it are lost.", {
                  p0: entry.message,
                }),
                confirmLabel: t("Drop stash"),
              });
              if (confirmed) await run(() => gitStashAction(cwd, "drop", entry.index, entry.sha));
            })(),
        );
      case "stash-drop-all": {
        if (clearSnapshotSupported !== true) return;
        let entries: GitStashEntry[];
        try {
          entries = await withGitOperation(cwd, t("Loading Git options…"), () => gitStashList(cwd));
        } catch (error) {
          setGitFeedback(cwd, {
            kind: "error",
            get title() {
              return t("Couldn’t load Git options");
            },
            detail: errorText(error),
            retry: async () => {
              await handle("stash-drop-all");
            },
          });
          return;
        }
        applyData({ ...dataRef.current, stashes: { status: "loaded", value: entries.length } });
        if (entries.length === 0) {
          onStatus(t("No stashes"));
          onMutated();
          return;
        }
        const count = entries.length;
        const expectedShas = entries.map((entry) => entry.sha);
        const confirmed = await confirmGitAction({
          title: count === 1 ? t("Drop stash?") : t("Drop all {p0} stashes?", { p0: count }),
          message: t("The stashed changes are lost."),
          confirmLabel: count === 1 ? t("Drop stash") : t("Drop all stashes"),
        });
        if (confirmed) await run(() => gitStashClear(cwd, expectedShas));
        return;
      }
      case "stash-view":
        return pickStash(t("View Stash"), (entry) => onOpenCommit(stashCommit(entry)));
      case "tag-create": {
        const head = index?.head;
        if (!head) return;
        return askName(
          {
            get title() {
              return t("Create Tag");
            },
            get label() {
              return t("Tag name");
            },
            placeholder: t("v1.0.0"),
            submitLabel: t("Create Tag"),
          },
          (name) => gitCreateTag(cwd, name, head),
        );
      }
      case "tag-delete":
        return choose(
          async () =>
            (await gitTags(cwd)).map((name): PickItem => ({
              id: name,
              label: name,
            })),
          {
            get title() {
              return t("Delete Tag");
            },
            get placeholder() {
              return t("Filter tags");
            },
            get emptyText() {
              return t("No tags");
            },
            onPick: (name) => {
              setDialog(null);
              void (async () => {
                const confirmed = await confirmGitAction({
                  title: t("Delete tag?"),
                  message: t(
                    "The tag “{p0}” is deleted here. A copy already pushed to a remote stays there.",
                    {
                      p0: name,
                    },
                  ),
                  confirmLabel: t("Delete tag"),
                });
                if (confirmed) await run(() => gitDeleteTag(cwd, name));
              })();
            },
          },
        );
    }
  };

  return (
    <>
      {toolbar
        ? [
            { id: "fetch", label: t("Fetch"), icon: ArrowDownCircle },
            { id: "sync", label: t("Sync changes"), icon: RefreshCw },
            { id: "push", label: t("Push"), icon: CloudUpload },
            { id: "stage-all", label: t("Stage all changes"), icon: Plus },
            { id: "commit", label: t("Commit"), icon: Check },
          ].map(({ id, label, icon: Icon }) => {
            const item = items
              .flatMap((item) => (item.kind === "item" ? [item, ...(item.submenu ?? [])] : []))
              .find((item) => item.kind === "item" && item.id === id);
            return (
              <Button
                key={id}
                variant="ghost"
                size="sm"
                iconOnly
                label={label}
                disabled={!item || item.kind !== "item" || !!item.disabled || !!busy}
                disabledReason={
                  busy
                    ? t("Wait for the current operation to finish")
                    : t("{p0} is not available right now.", { p0: label })
                }
                onClick={() => void handle(id)}
              >
                <Icon className="icon-sm" strokeWidth={1.5} />
              </Button>
            );
          })
        : null}
      <Button
        variant="ghost"
        size="sm"
        iconOnly
        label={t("Branch actions")}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy !== null}
        disabledReason={busy !== null ? t("Wait for the current operation to finish") : undefined}
        onClick={(event) => {
          const button = event.currentTarget;
          setAnchor((current) => (current ? null : button));
        }}
      >
        {busy === GIT_MENU_BUSY ? (
          <Spinner />
        ) : (
          <MoreHorizontal className="icon-sm" strokeWidth={1.5} />
        )}
      </Button>
      {anchor ? (
        <ExplorerMenu
          anchor={anchor}
          items={[
            ...(onRefresh
              ? [
                  {
                    kind: "item" as const,
                    id: "refresh-panel",
                    label: t("Refresh source control"),
                    disabled: headerDisabled,
                  },
                ]
              : []),
            ...(onManageWorktrees
              ? [
                  {
                    kind: "item" as const,
                    id: "manage-worktrees",
                    label: t("Manage worktrees…"),
                    disabled: headerDisabled,
                  },
                ]
              : []),
            ...(onRefresh || onManageWorktrees ? [{ kind: "sep" as const }] : []),
            ...items,
          ]}
          ariaLabel={t("Branch actions")}
          width={232}
          onPick={(id) => {
            if (id === "retry-lookups") {
              void runLookups(cwd, "failed");
              return;
            }
            setAnchor(null);
            if (id === "refresh-panel") return onRefresh?.();
            if (id === "manage-worktrees") return onManageWorktrees?.();
            void handle(id);
          }}
          onClose={() => setAnchor(null)}
        />
      ) : null}
      {dialog?.kind === "branches" ? (
        <BranchManagerDialog cwd={cwd} onClose={() => setDialog(null)} />
      ) : null}
      {dialog?.kind === "pick" ? (
        <GitPickDialog
          key={dialog.title}
          title={dialog.title}
          description={dialog.description}
          placeholder={dialog.placeholder}
          emptyText={dialog.emptyText}
          items={dialog.items}
          onPick={dialog.onPick}
          onCancel={() => setDialog(null)}
        />
      ) : null}
      {dialog?.kind === "name" ? (
        <RefNameDialog
          key={dialog.title}
          title={dialog.title}
          description={dialog.description}
          label={dialog.label}
          placeholder={dialog.placeholder}
          submitLabel={dialog.submitLabel}
          initialValue={dialog.initialValue}
          extra={dialog.extra}
          busy={false}
          onSubmit={dialog.onSubmit}
          onCancel={() => setDialog(null)}
        />
      ) : null}
    </>
  );
}
