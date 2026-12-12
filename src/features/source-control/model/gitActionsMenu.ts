import { createElement } from "react";
import type { GitOperation } from "../../../platform/tauri/fs";
import type { ExplorerMenuItem } from "../../files";
import { t } from "../../../shared/i18n/git";
import {
  Archive,
  ArrowDownCircle,
  ArrowLeftRight,
  Check,
  CheckCheck,
  CheckCircle,
  CircleAlert,
  CircleX,
  Clock,
  CloudUpload,
  Download,
  Eye,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitVertical,
  GitMerge,
  Globe,
  Minus,
  Pencil,
  PenLine,
  Pin,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Undo2,
  type IconComponent,
} from "../../../shared/ui/icons";
import { operationLabel } from "./commitActions";

const menuIcon = (Icon: IconComponent) =>
  createElement(Icon, { className: "icon-sm", strokeWidth: 1.5 });

/** What the Changes header menu needs to know to enable and label its items. */
export type GitMenuState = {
  /** The whole menu is available: this computer, or a machine whose host has
   * `git.actions`. Otherwise only Pull is. */
  actions: boolean;
  /** Why the rest is missing when the machine's host is too old to run it. */
  updateNotice?: string | null;
  /** Another git action is already running. */
  busy: boolean;
  /** Generation leaves staging available, but cannot race any commit variant. */
  generating?: boolean;
  /** Current branch, or null when HEAD is detached. */
  branch: string | null;
  /** HEAD points at a commit (false in a fresh repository). */
  hasCommits: boolean;
  hasRemote: boolean;
  hasUpstream: boolean;
  /** Commits not yet pushed to the upstream. */
  ahead: number;
  stagedCount: number;
  unstagedCount: number;
  /** Files with any change, staged or not. */
  changedCount: number;
  operation: GitOperation | null;
  /** Branches other than the current one, local and remote. */
  otherBranchCount: number;
  /** Local branches other than the current one. */
  otherLocalBranchCount: number;
  stashCount: number;
  tagCount: number;
  remoteCount: number;
  autoFetch: boolean;
  /** A repository section of several: offers narrowing the list to it, or showing all again. */
  repositoryScope?: { only: boolean };
};

export type CommitMenuOptions = {
  /**
   * `smart` commits what is staged, or stages everything first when nothing is.
   * `staged` commits the index only. `all` stages everything, then commits.
   */
  scope: "smart" | "staged" | "all";
  amend: boolean;
  signoff: boolean;
};

const COMMIT_OPTIONS: Record<string, CommitMenuOptions> = {
  commit: { scope: "smart", amend: false, signoff: false },
  "commit-staged": { scope: "staged", amend: false, signoff: false },
  "commit-all": { scope: "all", amend: false, signoff: false },
  amend: { scope: "smart", amend: true, signoff: false },
  "amend-staged": { scope: "staged", amend: true, signoff: false },
  "amend-all": { scope: "all", amend: true, signoff: false },
  signoff: { scope: "smart", amend: false, signoff: true },
  "signoff-staged": { scope: "staged", amend: false, signoff: true },
  "signoff-all": { scope: "all", amend: false, signoff: true },
};

/** How a Commit submenu item commits, or null for any other menu item. */
export function commitMenuOptions(id: string): CommitMenuOptions | null {
  return Object.prototype.hasOwnProperty.call(COMMIT_OPTIONS, id) ? COMMIT_OPTIONS[id]! : null;
}

type Entry = Extract<ExplorerMenuItem, { kind: "item" }>;
type SubEntry = NonNullable<Entry["submenu"]>[number];

const SEP = { kind: "sep" } as const;

function entry(id: string, label: string, enabled: boolean, extra: Partial<Entry> = {}): Entry {
  return { kind: "item", id, label, disabled: !enabled, ...extra };
}

function group(id: string, label: string, items: SubEntry[], icon?: IconComponent): Entry {
  return { kind: "item", id, label, ...(icon ? { icon: menuIcon(icon) } : {}), submenu: items };
}

/** Everything is off while another git action runs, except the Auto Fetch setting. */
function lock(items: ExplorerMenuItem[]): ExplorerMenuItem[] {
  return items.map((item): ExplorerMenuItem => {
    if (item.kind === "sep" || item.id === "auto-fetch") return item;
    if (!item.submenu) return { ...item, disabled: true };
    return {
      ...item,
      disabled: true,
      submenu: item.submenu.map((sub) => (sub.kind === "sep" ? sub : { ...sub, disabled: true })),
    };
  });
}

/** The header "…" menu: top-level sync actions, grouped submenus, then Auto Fetch. */
export function gitActionsMenuItems(state: GitMenuState): ExplorerMenuItem[] {
  const hasBranch = state.branch !== null;
  const canPull = state.hasRemote && state.hasUpstream;
  const canPush = state.hasRemote && hasBranch && (!state.hasUpstream || state.ahead > 0);
  const canFetch = state.hasRemote;
  const hasChanges = state.changedCount > 0;
  const hasStaged = state.stagedCount > 0;
  const hasStash = state.stashCount > 0;

  const pull = entry("pull", "Pull", canPull, { icon: menuIcon(Download) });
  if (!state.actions) {
    const limited: ExplorerMenuItem[] = state.updateNotice
      ? [
          pull,
          SEP,
          entry("host-update", "More actions need a newer bycoda Host", false, {
            description: state.updateNotice,
            icon: menuIcon(CircleAlert),
          }),
        ]
      : [pull];
    return state.busy ? lock(limited) : limited;
  }

  const items: ExplorerMenuItem[] = [
    pull,
    entry("push", "Push", canPush, { icon: menuIcon(CloudUpload) }),
    entry("checkout", "Checkout to…", true, { icon: menuIcon(GitBranch) }),
    entry("fetch", "Fetch", canFetch, { icon: menuIcon(ArrowDownCircle) }),
    SEP,
    group(
      "commit-menu",
      "Commit",
      [
        entry("commit", "Commit", hasChanges, { icon: menuIcon(Check) }),
        entry("commit-staged", "Commit Staged", hasStaged, { icon: menuIcon(CheckCircle) }),
        entry("commit-all", "Commit All", hasChanges, { icon: menuIcon(CheckCheck) }),
        entry("undo-commit", "Undo Last Commit", state.hasCommits, { icon: menuIcon(Undo2) }),
        entry(
          "abort-operation",
          state.operation
            ? t("Abort {p0}", { p0: operationLabel(state.operation) })
            : "Abort Operation",
          state.operation !== null,
          { icon: menuIcon(CircleX) },
        ),
        SEP,
        entry("amend", "Commit (Amend)", state.hasCommits, { icon: menuIcon(PenLine) }),
        entry("amend-staged", "Commit Staged (Amend)", state.hasCommits, {
          icon: menuIcon(PenLine),
        }),
        entry("amend-all", "Commit All (Amend)", state.hasCommits, { icon: menuIcon(PenLine) }),
        SEP,
        entry("signoff", "Commit (Signed Off)", hasChanges, { icon: menuIcon(ShieldCheck) }),
        entry("signoff-staged", "Commit Staged (Signed Off)", hasStaged, {
          icon: menuIcon(ShieldCheck),
        }),
        entry("signoff-all", "Commit All (Signed Off)", hasChanges, {
          icon: menuIcon(ShieldCheck),
        }),
      ],
      GitCommitVertical,
    ),
    group(
      "changes-menu",
      "Changes",
      [
        entry("stage-all", "Stage all changes", state.unstagedCount > 0, { icon: menuIcon(Plus) }),
        entry("unstage-all", "Unstage All Changes", hasStaged, { icon: menuIcon(Minus) }),
        entry("discard-all", "Discard All Changes", state.unstagedCount > 0, {
          danger: true,
          icon: menuIcon(Undo2),
        }),
      ],
      FileDiff,
    ),
    group(
      "sync-menu",
      "Pull, Push",
      [
        entry("sync", "Sync", state.hasRemote && hasBranch, { icon: menuIcon(RefreshCw) }),
        entry("pull", "Pull", canPull, { icon: menuIcon(Download) }),
        entry("pull-rebase", "Pull (Rebase)", canPull, { icon: menuIcon(GitMerge) }),
        entry("push", "Push", canPush, { icon: menuIcon(CloudUpload) }),
        SEP,
        entry("fetch", "Fetch", canFetch, { icon: menuIcon(ArrowDownCircle) }),
        entry("fetch-prune", "Fetch (Prune)", canFetch, { icon: menuIcon(ArrowDownCircle) }),
      ],
      RefreshCw,
    ),
    group(
      "branch-menu",
      "Branch",
      [
        entry("branch-merge", "Merge Branch…", hasBranch && state.otherBranchCount > 0, {
          icon: menuIcon(GitMerge),
        }),
        entry("branch-rebase", "Rebase Branch…", hasBranch && state.otherBranchCount > 0, {
          icon: menuIcon(ArrowLeftRight),
        }),
        SEP,
        entry("branch-create", "Create branch…", true, { icon: menuIcon(Plus) }),
        entry("branch-create-from", "Create branch from…", state.hasCommits, {
          icon: menuIcon(GitBranch),
        }),
        SEP,
        entry("branch-rename", "Rename branch…", hasBranch, { icon: menuIcon(Pencil) }),
        entry("branch-delete", "Delete Branch…", state.otherLocalBranchCount > 0, {
          icon: menuIcon(Trash2),
        }),
        SEP,
        entry(
          "branch-publish",
          "Publish Branch",
          state.hasRemote && hasBranch && !state.hasUpstream,
          {
            icon: menuIcon(CloudUpload),
          },
        ),
      ],
      GitBranch,
    ),
    group(
      "remote-menu",
      "Remote",
      [
        entry("remote-add", "Add Remote…", true, { icon: menuIcon(Plus) }),
        entry("remote-remove", "Remove Remote…", state.remoteCount > 0, {
          icon: menuIcon(Trash2),
        }),
      ],
      Globe,
    ),
    group(
      "stash-menu",
      "Stash",
      [
        entry("stash", "Stash", hasChanges, { icon: menuIcon(Archive) }),
        entry("stash-untracked", "Stash (Include Untracked)", hasChanges, {
          icon: menuIcon(Archive),
        }),
        entry("stash-staged", "Stash Staged", hasStaged, { icon: menuIcon(Archive) }),
        SEP,
        entry("stash-apply-latest", "Apply Latest Stash", hasStash, { icon: menuIcon(Download) }),
        entry("stash-apply", "Apply Stash…", hasStash, { icon: menuIcon(Download) }),
        SEP,
        entry("stash-pop-latest", "Pop Latest Stash", hasStash, { icon: menuIcon(Undo2) }),
        entry("stash-pop", "Pop Stash…", hasStash, { icon: menuIcon(Undo2) }),
        SEP,
        entry("stash-drop", "Drop Stash…", hasStash, { icon: menuIcon(Trash2) }),
        entry("stash-drop-all", "Drop All Stashes…", hasStash, {
          danger: true,
          icon: menuIcon(Trash2),
        }),
        SEP,
        entry("stash-view", "View Stash…", hasStash, { icon: menuIcon(Eye) }),
      ],
      Archive,
    ),
    group(
      "tags-menu",
      "Tags",
      [
        entry("tag-create", "Create Tag…", state.hasCommits, { icon: menuIcon(Plus) }),
        entry("tag-delete", "Delete Tag…", state.tagCount > 0, { icon: menuIcon(Trash2) }),
      ],
      Pin,
    ),
    SEP,
    entry("auto-fetch", "Auto Fetch", canFetch, {
      checked: state.autoFetch,
      icon: menuIcon(Clock),
    }),
    ...(state.repositoryScope
      ? [
          SEP,
          entry(
            "repository-scope",
            state.repositoryScope.only ? "Show all repositories" : "Show only this repository",
            true,
            { icon: menuIcon(FolderGit2) },
          ),
        ]
      : []),
  ];
  const eligible = state.generating
    ? items.map((item) => {
        if (item.kind !== "item" || item.id !== "commit-menu") return item;
        return {
          ...item,
          submenu: item.submenu?.map((sub) =>
            sub.kind === "item" && commitMenuOptions(sub.id) ? { ...sub, disabled: true } : sub,
          ),
        };
      })
    : items;
  return state.busy ? lock(eligible) : eligible;
}
