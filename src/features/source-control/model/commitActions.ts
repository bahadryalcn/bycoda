import { createElement } from "react";
import type { GitHistoryCommit, GitRemote, GitResetMode } from "../../../platform/tauri/fs";
import type { ExplorerMenuItem } from "../../files";
import { t } from "../../../shared/i18n/git";
import {
  Copy,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitCommitVertical,
  GitMerge,
  Pin,
  RotateCcw,
  Trash2,
  Undo2,
  UserRound,
  type IconComponent,
} from "../../../shared/ui/icons";

const menuIcon = (Icon: IconComponent) =>
  createElement(Icon, { className: "icon-sm", strokeWidth: 1.5 });

export type CommitAction =
  | "open-changes"
  | "blame"
  | "github"
  | "checkout"
  | "branch"
  | "tag"
  | "cherry-pick"
  | "revert"
  | `reset-${GitResetMode}`
  | "copy-sha"
  | "copy-message";

/** Context menu for one graph row, with mutations disabled during an operation. */
export function commitMenuItems(
  commit: GitHistoryCommit,
  mutationsDisabled = false,
): ExplorerMenuItem[] {
  return [
    { kind: "item", id: "open-changes", label: t("Open changes"), icon: menuIcon(FileDiff) },
    { kind: "item", id: "blame", label: t("Open in blame"), icon: menuIcon(UserRound) },
    { kind: "item", id: "github", label: t("Open on GitHub"), icon: menuIcon(ExternalLink) },
    { kind: "sep" },
    {
      kind: "item",
      id: "checkout",
      label: t("Checkout (Detached)"),
      disabled: mutationsDisabled,
      icon: menuIcon(GitCommitVertical),
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "branch",
      label: t("Create branch…"),
      disabled: mutationsDisabled,
      icon: menuIcon(GitBranch),
    },
    {
      kind: "item",
      id: "tag",
      label: t("Create Tag…"),
      disabled: mutationsDisabled,
      icon: menuIcon(Pin),
    },
    { kind: "sep" },
    {
      kind: "item",
      id: "cherry-pick",
      label: t("Cherry-Pick"),
      disabled: commit.head || mutationsDisabled,
      icon: menuIcon(GitMerge),
    },
    {
      kind: "item",
      id: "revert",
      label: t("Revert Commit"),
      disabled: mutationsDisabled,
      icon: menuIcon(Undo2),
    },
    {
      kind: "item",
      id: "reset",
      label: t("Reset Current Branch to Here"),
      disabled: commit.head || mutationsDisabled,
      icon: menuIcon(RotateCcw),
      submenu: [
        {
          kind: "item",
          id: "reset-soft",
          label: t("Soft"),
          description: t("Keep changes staged"),
          icon: menuIcon(Undo2),
        },
        {
          kind: "item",
          id: "reset-mixed",
          label: t("Mixed"),
          description: t("Keep changes unstaged"),
          icon: menuIcon(RotateCcw),
        },
        {
          kind: "item",
          id: "reset-hard",
          label: t("Hard"),
          description: t("Discard all changes"),
          danger: true,
          icon: menuIcon(Trash2),
        },
      ],
    },
    { kind: "sep" },
    { kind: "item", id: "copy-sha", label: t("Copy Commit ID"), icon: menuIcon(Copy) },
    { kind: "item", id: "copy-message", label: t("Copy Commit Message"), icon: menuIcon(Copy) },
  ];
}

/** Only repository URLs on GitHub can become an external commit link. */
export function githubCommitUrl(remotes: GitRemote[], sha: string): string | null {
  if (!/^[a-f0-9]{40,64}$/i.test(sha)) return null;
  const ordered = [...remotes].sort(
    (a, b) => Number(b.name === "origin") - Number(a.name === "origin"),
  );
  for (const remote of ordered) {
    const value = remote.url.trim();
    const scp = /^git@github\.com:([^?#]+)$/i.exec(value);
    let path: string;
    if (scp) path = scp[1];
    else {
      try {
        const url = new URL(value);
        if (
          url.hostname.toLowerCase() !== "github.com" ||
          !["https:", "http:", "ssh:"].includes(url.protocol)
        )
          continue;
        path = url.pathname.slice(1);
      } catch {
        continue;
      }
    }
    const match = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(path);
    if (match && ![match[1], match[2]].some((part) => part === "." || part === ".."))
      return `https://github.com/${match[1]}/${match[2]}/commit/${sha}`;
  }
  return null;
}

/** Commits whose subject, author, ref name, or id contains the query. */
export function filterHistory(commits: GitHistoryCommit[], query: string): GitHistoryCommit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return commits;
  return commits.filter(
    (commit) =>
      commit.subject.toLowerCase().includes(needle) ||
      commit.author.toLowerCase().includes(needle) ||
      commit.sha.toLowerCase().startsWith(needle) ||
      commit.refs.some((ref) => ref.name.toLowerCase().includes(needle)),
  );
}

/** A pull refused because local and remote both moved. Git localizes its hints, but the
 *  config keys it names stay English in every language. */
export function isDivergedPull(detail: string | undefined): boolean {
  return !!detail && /advice\.diverging|pull\.rebase|divergent branches/i.test(detail);
}

export function operationLabel(operation: "merge" | "rebase" | "cherry-pick" | "revert"): string {
  switch (operation) {
    case "rebase":
      return t("Rebase");
    case "cherry-pick":
      return t("Cherry-pick");
    case "revert":
      return t("Revert");
    case "merge":
      return t("Merge");
  }
}

type StoppedOperation = Parameters<typeof operationLabel>[0];

/**
 * Whole sentences about a stopped operation. A translated operation name is a heading word
 * (German nouns, a sentence-initial word), so it is never lower-cased into another sentence.
 */
export function operationSentence(
  operation: StoppedOperation,
  kind: "updating" | "update-failed" | "abort-question",
): string {
  const sentences: Record<StoppedOperation, Record<typeof kind, () => string>> = {
    merge: {
      updating: () => t("Updating the merge…"),
      "update-failed": () => t("Couldn’t update the merge"),
      "abort-question": () => t("Abort the merge?"),
    },
    rebase: {
      updating: () => t("Updating the rebase…"),
      "update-failed": () => t("Couldn’t update the rebase"),
      "abort-question": () => t("Abort the rebase?"),
    },
    "cherry-pick": {
      updating: () => t("Updating the cherry-pick…"),
      "update-failed": () => t("Couldn’t update the cherry-pick"),
      "abort-question": () => t("Abort the cherry-pick?"),
    },
    revert: {
      updating: () => t("Updating the revert…"),
      "update-failed": () => t("Couldn’t update the revert"),
      "abort-question": () => t("Abort the revert?"),
    },
  };
  return sentences[operation][kind]();
}
