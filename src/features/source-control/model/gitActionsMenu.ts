import { createElement } from "react";
import type { GitOperation } from "../../../platform/tauri/fs";
import type { ExplorerMenuItem } from "../../files";
import { t as defaultT } from "../../../shared/i18n/git";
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
  /** Whether the host supports snapshot-verified stash clearing (`git.stash.clearSnapshot`). */
  canClearStashes?: boolean;
  /** True when the remote host definitely predates `git.stash.clearSnapshot`. */
  clearStashesUnsupported?: boolean;
  tagCount: number;
  remoteCount: number;
  autoFetch: boolean;
  /** One or more menu lookups failed to load; offers a read-only retry. */
  lookupFailed?: boolean;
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
export function gitActionsMenuItems(
  state: GitMenuState,
  t: typeof defaultT = defaultT,
): ExplorerMenuItem[] {
  const hasBranch = state.branch !== null;
  const canPull = state.hasRemote && state.hasUpstream;
  const canPush = state.hasRemote && hasBranch && (!state.hasUpstream || state.ahead > 0);
  const canFetch = state.hasRemote;
  const hasChanges = state.changedCount > 0;
  const hasStaged = state.stagedCount > 0;
  const hasStash = state.stashCount > 0;

  const pull = entry("pull", t("Pull"), canPull, { icon: menuIcon(Download) });
  if (!state.actions) {
    const limited: ExplorerMenuItem[] = state.updateNotice
      ? [
          pull,
          SEP,
          entry("host-update", t("More actions need a newer Bycoda Host"), false, {
            description: t(state.updateNotice),
            icon: menuIcon(CircleAlert),
          }),
        ]
      : [pull];
    return state.busy ? lock(limited) : limited;
  }

  const items: ExplorerMenuItem[] = [
    pull,
    entry("push", t("Push"), canPush, { icon: menuIcon(CloudUpload) }),
    entry("checkout", t("Checkout to…"), true, { icon: menuIcon(GitBranch) }),
    entry("fetch", t("Fetch"), canFetch, { icon: menuIcon(ArrowDownCircle) }),
    SEP,
    group(
      "commit-menu",
      t("Commit"),
      [
        entry("commit", t("Commit"), hasChanges, { icon: menuIcon(Check) }),
        entry("commit-staged", t("Commit Staged"), hasStaged, { icon: menuIcon(CheckCircle) }),
        entry("commit-all", t("Commit All"), hasChanges, { icon: menuIcon(CheckCheck) }),
        entry("undo-commit", t("Undo Last Commit"), state.hasCommits, { icon: menuIcon(Undo2) }),
        entry(
          "abort-operation",
          state.operation
            ? t("Abort {p0}", { p0: operationLabel(state.operation) })
            : t("Abort Operation"),
          state.operation !== null,
          { icon: menuIcon(CircleX) },
        ),
        SEP,
        entry("amend", t("Commit (Amend)"), state.hasCommits, { icon: menuIcon(PenLine) }),
        entry("amend-staged", t("Commit Staged (Amend)"), state.hasCommits, {
          icon: menuIcon(PenLine),
        }),
        entry("amend-all", t("Commit All (Amend)"), state.hasCommits, { icon: menuIcon(PenLine) }),
        SEP,
        entry("signoff", t("Commit (Signed Off)"), hasChanges, { icon: menuIcon(ShieldCheck) }),
        entry("signoff-staged", t("Commit Staged (Signed Off)"), hasStaged, {
          icon: menuIcon(ShieldCheck),
        }),
        entry("signoff-all", t("Commit All (Signed Off)"), hasChanges, {
          icon: menuIcon(ShieldCheck),
        }),
      ],
      GitCommitVertical,
    ),
    group(
      "changes-menu",
      t("Changes"),
      [
        entry("stage-all", t("Stage all changes"), state.unstagedCount > 0, {
          icon: menuIcon(Plus),
        }),
        entry("unstage-all", t("Unstage All Changes"), hasStaged, { icon: menuIcon(Minus) }),
        entry("discard-all", t("Discard All Changes"), state.unstagedCount > 0, {
          danger: true,
          icon: menuIcon(Undo2),
        }),
      ],
      FileDiff,
    ),
    group(
      "sync-menu",
      t("Pull, Push"),
      [
        entry("sync", t("Sync"), state.hasRemote && hasBranch, { icon: menuIcon(RefreshCw) }),
        entry("pull", t("Pull"), canPull, { icon: menuIcon(Download) }),
        entry("pull-rebase", t("Pull (Rebase)"), canPull, { icon: menuIcon(GitMerge) }),
        entry("push", t("Push"), canPush, { icon: menuIcon(CloudUpload) }),
        SEP,
        entry("fetch", t("Fetch"), canFetch, { icon: menuIcon(ArrowDownCircle) }),
        entry("fetch-prune", t("Fetch (Prune)"), canFetch, { icon: menuIcon(ArrowDownCircle) }),
      ],
      RefreshCw,
    ),
    group(
      "branch-menu",
      t("Branch"),
      [
        entry("branch-merge", t("Merge Branch…"), hasBranch && state.otherBranchCount > 0, {
          icon: menuIcon(GitMerge),
        }),
        entry("branch-rebase", t("Rebase Branch…"), hasBranch && state.otherBranchCount > 0, {
          icon: menuIcon(ArrowLeftRight),
        }),
        SEP,
        entry("branch-create", t("Create branch…"), true, { icon: menuIcon(Plus) }),
        entry("branch-create-from", t("Create branch from…"), state.hasCommits, {
          icon: menuIcon(GitBranch),
        }),
        SEP,
        entry("branch-rename", t("Rename branch…"), hasBranch, { icon: menuIcon(Pencil) }),
        entry("branch-delete", t("Delete Branch…"), state.otherLocalBranchCount > 0, {
          icon: menuIcon(Trash2),
        }),
        SEP,
        entry(
          "branch-publish",
          t("Publish Branch"),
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
      t("Remote"),
      [
        entry("remote-add", t("Add Remote…"), true, { icon: menuIcon(Plus) }),
        entry("remote-remove", t("Remove Remote…"), state.remoteCount > 0, {
          icon: menuIcon(Trash2),
        }),
      ],
      Globe,
    ),
    group(
      "stash-menu",
      t("Stash"),
      [
        entry("stash", t("Stash"), hasChanges, { icon: menuIcon(Archive) }),
        entry("stash-untracked", t("Stash (Include Untracked)"), hasChanges, {
          icon: menuIcon(Archive),
        }),
        entry("stash-staged", t("Stash Staged"), hasStaged, { icon: menuIcon(Archive) }),
        SEP,
        entry("stash-apply-latest", t("Apply Latest Stash"), hasStash, {
          icon: menuIcon(Download),
        }),
        entry("stash-apply", t("Apply Stash…"), hasStash, { icon: menuIcon(Download) }),
        SEP,
        entry("stash-pop-latest", t("Pop Latest Stash"), hasStash, { icon: menuIcon(Undo2) }),
        entry("stash-pop", t("Pop Stash…"), hasStash, { icon: menuIcon(Undo2) }),
        SEP,
        entry("stash-drop", t("Drop Stash…"), hasStash, { icon: menuIcon(Trash2) }),
        entry(
          "stash-drop-all",
          t("Drop All Stashes…"),
          hasStash && state.canClearStashes !== false,
          {
            danger: true,
            ...(state.clearStashesUnsupported
              ? {
                  description: t(
                    "Update bycoda Host in Settings → Devices & sharing to use this on projects on another machine.",
                  ),
                }
              : {}),
            icon: menuIcon(Trash2),
          },
        ),
        SEP,
        entry("stash-view", t("View Stash…"), hasStash, { icon: menuIcon(Eye) }),
      ],
      Archive,
    ),
    group(
      "tags-menu",
      t("Tags"),
      [
        entry("tag-create", t("Create Tag…"), state.hasCommits, { icon: menuIcon(Plus) }),
        entry("tag-delete", t("Delete Tag…"), state.tagCount > 0, { icon: menuIcon(Trash2) }),
      ],
      Pin,
    ),
    SEP,
    entry("auto-fetch", t("Auto Fetch"), canFetch, {
      checked: state.autoFetch,
      icon: menuIcon(Clock),
    }),
    ...(state.repositoryScope
      ? [
          SEP,
          entry(
            "repository-scope",
            state.repositoryScope.only
              ? t("Show all repositories")
              : t("Show only this repository"),
            true,
            { icon: menuIcon(FolderGit2) },
          ),
        ]
      : []),
    ...(state.lookupFailed
      ? [
          SEP,
          entry("retry-lookups", t("Retry"), true, {
            description: t("Couldn’t load Git options"),
            icon: menuIcon(RefreshCw),
          }),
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
