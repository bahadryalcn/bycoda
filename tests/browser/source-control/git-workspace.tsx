import { GitConflictImages } from "../../../src/features/source-control/ui/GitConflictImages";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BranchPicker } from "../../../src/features/source-control/ui/BranchPicker";
import { GitCommitBlameView } from "../../../src/features/source-control/ui/GitCommitBlameView";
import { GitHistoryGraph } from "../../../src/features/source-control/ui/GitHistoryGraph";
import { GitGraphWorkspace } from "../../../src/features/source-control/ui/GitGraphWorkspace";
import { WorkspaceSourceControl } from "../../../src/features/source-control/ui/WorkspaceSourceControl";
import { SourceControl } from "../../../src/features/source-control/ui/SourceControl";
import { SidebarWorktreeSwitcher } from "../../../src/features/source-control/ui/SidebarWorktreeSwitcher";
import {
  setWorktreeFocus,
  useWorktreeFocus,
} from "../../../src/features/source-control/model/worktreeFocus";
import { GitChangesPanel } from "../../../src/features/source-control/ui/GitChangesPanel";
import { PullRequestOpenContext } from "../../../src/features/source-control/ui/PullRequestOpenContext";
import { PullRequestSessionsContext } from "../../../src/features/source-control/ui/PullRequestSessionsContext";
import { BranchManagerDialog } from "../../../src/features/source-control/ui/BranchManagerDialog";
import { GitConflictCompare } from "../../../src/features/source-control/ui/GitConflictCompare";
import { AppConfirmHost } from "../../../src/app/shell/AppConfirmHost";
import { SidebarAccountFooter } from "../../../src/app/shell/SidebarAccountFooter";
import type { Worktree } from "../../../src/features/source-control/model/worktrees";
import { answerPullRequestHost, fixturePullRequestDetail } from "../support/pullRequestHost";
import "../../../src/styles/index.css";
// Eagerly include the workspace in fixture discovery so Vite optimizes its
// desktop dependencies before the scenario opens the lazy production surface.
void GitGraphWorkspace;

// This fixture exercises the actual UI against a deterministic desktop bridge.
// No user repository or remote is changed by these scenarios.
const sha = (n: number) => n.toString(16).padStart(40, "0");
const large = new URLSearchParams(location.search).has("large");
const plainFolder = new URLSearchParams(location.search).has("plain-folder");
let folderInitialized = false;
const checkouts = new URLSearchParams(location.search).has("checkouts");
const allRepositories = checkouts && new URLSearchParams(location.search).has("all-repositories");
const diffUsability = new URLSearchParams(location.search).has("diff-usability");
const actionFeedback = new URLSearchParams(location.search).has("action-feedback");
const footer = new URLSearchParams(location.search).has("footer");
const commitTransition = new URLSearchParams(location.search).has("commit-transition");
const dirtySwitch = new URLSearchParams(location.search).has("dirty-switch");
const blameLong = new URLSearchParams(location.search).has("blame-long");
/** `?linked`: sessions of that pull request, and an upstream two commits behind the branch. */
const linked = new URLSearchParams(location.search).has("linked");
/** `?action-feedback&pr=running|failing|passed`: the branch's open pull request above the graph. */
const prFixture = (() => {
  const state = new URLSearchParams(location.search).get("pr");
  if (!state) return null;
  const at = (minutes: number) => new Date(Date.UTC(2026, 11, 5, 12, minutes)).toISOString();
  const check = (name: string, checkState: string, minutes = 3) => ({
    name,
    workflow: "Check",
    state: checkState,
    url: `https://github.com/bycoda/bycoda/actions/runs/1/job/${name.length}`,
    startedAt: at(0),
    completedAt: checkState === "pending" ? null : at(minutes),
  });
  const passed = Array.from({ length: state === "passed" ? 25 : 21 }, (_, index) =>
    check(`suite ${index + 1}`, "pass"),
  );
  const rest =
    state === "passed"
      ? []
      : state === "running"
        ? ["web-tests", "rust (windows)", "browser (chromium)", "lint"].map((name) =>
            check(name, "pending"),
          )
        : [
            check("web-tests", "fail", 4),
            check("lint", "fail", 1),
            check("rust (windows)", "pending"),
            check("browser (chromium)", "pass", 5),
          ];
  return {
    pr: {
      number: 1886,
      title: "fix(sessions): keep All Sessions open on new session and persist mode",
      url: "https://github.com/bycoda/bycoda/pull/1886",
      state: "open",
    },
    checks: [...rest, ...passed],
  };
})();
const HOST_CHECK_STATUS = { pass: "success", fail: "failure", pending: "running" } as const;
/** `prFixture` as the Host's pull request detail, which also serves as its snapshot. */
function fixturePullRequest() {
  const fixture = prFixture!;
  return fixturePullRequestDetail({
    repo: "bycoda/bycoda",
    number: fixture.pr.number,
    title: fixture.pr.title,
    headSha: commits[0].sha.padEnd(40, "0").slice(0, 40),
    headBranch: "main",
    checks: fixture.checks.map((check) => ({
      name: check.name,
      workflow: check.workflow,
      status: HOST_CHECK_STATUS[check.state as keyof typeof HOST_CHECK_STATUS],
      url: check.url,
      startedAt: check.startedAt,
      ...(check.completedAt ? { completedAt: check.completedAt } : {}),
    })),
  });
}
const blameAuthors = [
  "Bahar Kaya-Yıldırım (contractor, platform infrastructure)",
  "Deniz Yılmaz",
  "Maximilian von Hohenzollern-Sigmaringen",
];
const blameSummaries = [
  "Rework the workspace navigation controller so keyboard focus survives remounts of the sidebar",
  "Fix typo",
  "Revert “Improve workspace navigation” because it broke split panes on narrow windows",
];
const blameLongLines = [
  "export function navigateWorkspace(target: WorkspaceTarget, options: NavigationOptions = {}) {",
  '  const current = readCurrentWorkspaceSelection(options.scope ?? "project", options.fallback);',
  '  if (!current) return openFirstAvailableWorkspace(target, { reason: "no-selection", preserveFocus: true });',
  '  return focusWorkspaceRegion(current, target, { restore: options.restoreFocus ?? true, source: "keyboard" });',
  "}",
  "",
];
const pendingActions = new Map<string, () => void>();
const diffRepository = "/fixture/engineering/long-repository-name-for-working-tree-review";
const diffRelative =
  "src/features/a-very-long-feature-directory/another-long-nested-directory/selected-hunk-review.ts";
const diffOriginal =
  Array.from({ length: 24 }, (_, n) => `const value${n + 1} = ${n + 1};`).join("\n") + "\n";
const diffCurrent = diffOriginal
  .replace("value2 = 2", "value2 = 200")
  .replace("value22 = 22", "value22 = 2200");
let failHunk = true;
const commitCount = large ? 5000 : 40;
const commits = Array.from({ length: commitCount }, (_, n) => ({
  sha: sha(commitCount - n),
  shortSha: sha(commitCount - n).slice(-7),
  parents: n === commitCount - 1 ? [] : [sha(commitCount - n - 1)],
  subject: n === 0 ? "Improve workspace navigation" : `Workspace change ${commitCount - n}`,
  author: n % 2 ? "Deniz Yılmaz" : "Bahar Kaya",
  timestamp: 1791567000 - n * 3600,
  head: n === 0,
  refs:
    n === 0
      ? [
          { name: "main", kind: "local" },
          ...(linked ? [] : [{ name: "origin/main", kind: "remote" }]),
        ]
      : n === 2 && linked
        ? [{ name: "origin/main", kind: "remote" }]
        : n === 3
          ? [{ name: "feature/graph", kind: "local" }]
          : [],
}));
let branches = [
  { name: "main", current: true, remote: null },
  { name: "feature/graph", current: false, remote: null },
  { name: "develop", current: false, remote: null },
  { name: "main", current: false, remote: "origin" },
  { name: "feature/team", current: false, remote: "origin" },
  ...(new URLSearchParams(location.search).has("many-branches")
    ? Array.from({ length: 64 }, (_, index) => ({
        name: `feature/${String(index + 1).padStart(2, "0")}-layout-check`,
        current: false,
        remote: null,
      }))
    : []),
  // Held by another worktree in the checkouts scenarios: listed under "Existing worktrees".
  ...(new URLSearchParams(location.search).has("checkouts")
    ? [
        {
          name: new URLSearchParams(location.search).has("all-repositories")
            ? "bycoda/s/cross-provider-settings-parity"
            : "audit/2026-10-14-long-branch-name-for-responsive-review",
          current: false,
          remote: null,
        },
      ]
    : []),
];
const file = (relative: string, staged = false) => ({
  relative,
  path: `/fixture/${relative}`,
  status: "modified",
  additions: 4,
  deletions: 2,
  staged,
  unstaged: !staged,
});
let files = [file("src/workspace.tsx"), file("src/theme.css"), file("README.md", true)];
if (commitTransition) files = [file("README.md", true)];
if (new URLSearchParams(location.search).has("file-typography"))
  files = [
    file("audio-service/src/routes/clientTp.ts"),
    file("audio-service/src/utils/clientTp.ts"),
    file("audio-service/src/routes/getAudioByCaptchaId.ts"),
    file("docker-compose.yaml"),
  ];
if (new URLSearchParams(location.search).has("large-counts"))
  files = [true, false].flatMap((staged) => [
    { ...file(`ai-data/url-state-map-${staged}.json`, staged), additions: 1261, deletions: 249 },
    {
      ...file(`generated-dashboard-map-${staged}.ts`, staged),
      additions: 13_739,
      deletions: 12_844,
    },
  ]);
if (diffUsability) files = [{ ...file(diffRelative), path: `${diffRepository}/${diffRelative}` }];
if (large)
  files.push(...Array.from({ length: 597 }, (_, n) => file(`src/features/feature-${n}/index.ts`)));
const submodules = new URLSearchParams(location.search).has("submodules");
// The parent also records a moved `core-pack` gitlink, listed once on its submodule row.
if (submodules && new URLSearchParams(location.search).has("pointer"))
  files.push(file("core-pack"));
const repositoryFiles = new Map<string, typeof files>();
const filesFor = (cwd: string) => {
  if (!repositoryFiles.has(cwd))
    repositoryFiles.set(
      cwd,
      (allRepositories
        ? cwd === "/fixture/mobile"
          ? [file("app/index.tsx"), file("app/theme.ts"), file("app.json", true)]
          : cwd === "/trees/cross-provider"
            ? [
                file("src/providers/parity.ts"),
                file("src/providers/accounts.ts"),
                file("README.md", true),
              ]
            : [file("src/workspace.tsx"), file("src/theme.css"), file("README.md", true)]
        : files
      ).map((f) => ({ ...f, path: `${cwd}/${f.relative}` })),
    );
  return repositoryFiles.get(cwd)!;
};
let conflicts = new URLSearchParams(location.search).has("conflict")
  ? [
      {
        path: "/fixture/src/conflict.ts",
        relative: "src/conflict.ts",
        kind: "both-modified",
      },
    ]
  : [];
let operation: string | null = conflicts.length ? "merge" : null;
let disk =
  "<<<<<<< HEAD\nconst theme = 'dark';\n=======\nconst theme = 'light';\n>>>>>>> feature/theme\n";
const calls: { command: string; args: Record<string, unknown> }[] = [];
let failFetchOnce = new URLSearchParams(location.search).has("fail-fetch");
const failBranchNaming = new URLSearchParams(location.search).has("fail-branch-naming");
let committed = false;
Object.assign(window, {
  gitFixtureCalls: calls,
  gitFixtureFinishAction: (command: string) => {
    pendingActions.get(command)?.();
    pendingActions.delete(command);
  },
  __TAURI_INTERNALS__: {
    metadata: {
      currentWindow: { label: "main" },
      currentWebview: { label: "main" },
    },
    transformCallback: () => 1,
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      if (command === "remote_request" && args.method === "git.generateText" && actionFeedback) {
        await new Promise<void>((resolve) => pendingActions.set("summary", resolve));
        if (new URLSearchParams(location.search).has("summary-error"))
          throw new Error("Provider unavailable");
        return {
          message:
            "Refresh product tour with Studio captures and navigation\n\n- Add tour controls and tabbed feature stories\n- Update product media, copy, and capture checks",
        };
      }
      if (commitTransition && command === "git_commit") {
        committed = true;
        files = [];
        return;
      }
      if (actionFeedback && ["git_sync", "git_stash", "git_stash_action"].includes(command))
        await new Promise<void>((resolve) => pendingActions.set(command, resolve));
      if (diffUsability && command === "git_stage_contents") {
        if (failHunk) {
          failHunk = false;
          throw new Error("Fixture index.lock: review is preserved; retry the same hunk.");
        }
        return;
      }
      if (command === "git_submodules") {
        if (new URLSearchParams(location.search).has("slow-discovery"))
          await new Promise((resolve) => setTimeout(resolve, 500));
        if (allRepositories && args.cwd === "/fixture")
          return args.includeRepositories === true ? ["mobile"] : [];
        return submodules && args.cwd === "/fixture" ? ["core-pack", "core-pack/nested"] : [];
      }
      if (command === "git_worktrees")
        return {
          worktrees: checkouts ? Object.values(checkoutTrees) : [checkoutTrees["/fixture"]],
          defaultRoot: "/trees",
        };
      if (
        (submodules || checkouts) &&
        [
          "git_stage_all",
          "git_unstage_all",
          "git_stage_file",
          "git_unstage_file",
          "git_commit",
        ].includes(command)
      ) {
        const cwd = String(args.cwd);
        repositoryFiles.set(
          cwd,
          command === "git_commit"
            ? filesFor(cwd).filter((f) => !f.staged)
            : filesFor(cwd).map((f) =>
                command.endsWith("_file") && f.relative !== args.relative
                  ? f
                  : {
                      ...f,
                      staged: command === "git_stage_all" || command === "git_stage_file",
                      unstaged: command !== "git_stage_all" && command !== "git_stage_file",
                    },
              ),
        );
        return;
      }
      if (command === "git_init" && plainFolder && args.cwd === "/fixture") {
        folderInitialized = true;
        return;
      }
      if (command === "git_history") {
        if (plainFolder && args.cwd === "/fixture") {
          if (!folderInitialized) throw new Error("fatal: not a git repository");
          return { head: null, commits: [] };
        }
        return { head: commits[0].sha, commits: commits.slice(0, Number(args.limit ?? 200)) };
      }
      if (command === "git_branches")
        return {
          current: branches.find((b) => b.current)?.name,
          detached: new URLSearchParams(location.search).has("detached-branches"),
          branches,
        };
      if (command === "git_diff_index" || command === "git_diff_files") {
        const fallbackCounts =
          new URLSearchParams(location.search).has("fallback-counts") &&
          (!checkouts || args.cwd === "/trees/clean-one");
        if (plainFolder && args.cwd === "/fixture")
          return { repository: folderInitialized, files: [], additions: 0, deletions: 0 };
        if (commitTransition && committed)
          await new Promise<void>((resolve) => pendingActions.set(command, resolve));
        return {
          repository: true,
          branch: checkouts
            ? args.cwd === "/fixture/mobile"
              ? "mobile/main"
              : checkoutTrees[String(args.cwd)]?.branch
            : branches.find((b) => b.current)?.name,
          head: checkouts
            ? args.cwd === "/fixture/mobile"
              ? sha(12)
              : checkoutTrees[String(args.cwd)]?.head
            : commits[0].sha,
          files: fallbackCounts ? [] : submodules || checkouts ? filesFor(String(args.cwd)) : files,
          conflicts,
          operation,
          additions: 12,
          deletions: 6,
          remote: "origin",
          upstream: fallbackCounts ? null : "origin/main",
          defaultBranch: "main",
          ahead: fallbackCounts ? 785 : commitTransition ? Number(committed) : 2,
          behind: fallbackCounts || submodules || commitTransition ? 0 : 1,
          headPushed: false,
          aheadOfDefault: fallbackCounts ? 785 : 2,
        };
      }
      if (command === "git_commit_files") return [file("src/workspace.tsx"), file("src/theme.css")];
      if (command === "git_commit_message") return "Workspace change 39\n\nFull commit body.\n";
      if (command === "git_blame" && blameLong)
        return blameLongLines.map((text, index) => {
          const group = Math.floor(index / 2);
          return {
            line: index + 1,
            sha: sha(900 + group),
            shortSha: sha(900 + group).slice(-7),
            author: blameAuthors[group],
            timestamp: 1791567000 - group * 86400,
            summary: blameSummaries[group],
          };
        });
      if (command === "git_blame")
        return [
          {
            line: 1,
            sha: args.sha,
            shortSha: "0000027",
            author: "Deniz Yılmaz",
            timestamp: 1791567000,
            summary: "Workspace change 39",
          },
          {
            line: 2,
            sha: args.sha,
            shortSha: "0000027",
            author: "Deniz Yılmaz",
            timestamp: 1791567000,
            summary: "Workspace change 39",
          },
        ];
      if (command === "git_remotes")
        return [{ name: "origin", url: "git@github.com:fixture/workspace.git" }];
      if (command === "git_file_diff" || command === "git_commit_file_diff")
        return {
          ...file(String(args.relative)),
          original: diffUsability ? diffOriginal : `// ${args.relative}\nconst before = true;\n`,
          current: diffUsability ? diffCurrent : `// ${args.relative}\nconst after = true;\n`,
          binary: false,
          tooLarge: false,
        };
      if (command === "git_stash_list")
        return [
          {
            index: 0,
            sha: sha(45),
            message: "WIP: keyboard navigation",
            timestamp: 1791566500,
          },
        ];
      // ?dirty-switch: git refuses the checkout because local changes would be overwritten.
      if (command === "git_checkout" && dirtySwitch)
        throw new Error(
          "error: Your local changes to the following files would be overwritten by checkout:\n\tsrc/workspace.tsx\nPlease commit your changes or stash them before you switch branches.",
        );
      if (command === "git_checkout") {
        branches = branches.map((b) => ({
          ...b,
          current: b.name === args.name && !b.remote,
        }));
        return args.name;
      }
      if (command === "git_fetch" && failFetchOnce) {
        failFetchOnce = false;
        throw new Error("Could not resolve host: origin");
      }
      if (command === "git_rename_branch") {
        if (failBranchNaming) throw new Error("Branch name already exists");
        return args.newName;
      }
      if (command === "git_create_branch_from" || command === "git_create_branch_at") {
        if (failBranchNaming) throw new Error("Branch name already exists");
        branches = branches.map((b) => ({ ...b, current: false }));
        branches.push({ name: String(args.name), current: true, remote: null });
        return args.name;
      }
      if (command === "git_stage_all") {
        files = files.map((f) => ({ ...f, staged: true, unstaged: false }));
        return;
      }
      if (command === "git_unstage_all") {
        files = files.map((f) => ({ ...f, staged: false, unstaged: true }));
        return;
      }
      if (command === "git_stash") {
        files = [];
        return;
      }
      if (command === "git_delete_branch") {
        branches = branches.filter((b) => b.remote || b.name !== args.name);
        return;
      }
      if (command === "git_delete_remote_branch") {
        branches = branches.filter((b) => b.remote !== args.remote || b.name !== args.name);
        return;
      }
      if (command === "git_stage_file") {
        conflicts = conflicts.filter((f) => f.relative !== args.relative);
        files = files.map((f) =>
          f.relative === args.relative ? { ...f, staged: true, unstaged: false } : f,
        );
        return;
      }
      if (command === "git_conflict_stages")
        return {
          relative: args.relative,
          path: "/fixture/src/conflict.ts",
          kind: "both-modified",
          base: "const theme = 'system';\n",
          ours: "const theme = 'dark';\n",
          theirs: "const theme = 'light';\n",
          binary: false,
          tooLarge: false,
        };
      if (command === "read_text_file") return disk;
      if (command === "write_text_file") {
        disk = String(args.content);
        return;
      }
      if (command === "git_resolve_conflict") {
        conflicts = [];
        return;
      }
      if (command === "git_operation_continue" || command === "git_operation_abort") {
        operation = null;
        return;
      }
      if (command === "git_operation_state") return operation;
      if (command === "git_conflicts") return conflicts.map((f) => f.relative);
      // The branch's pull request and its checks come from the Host's pull request service.
      const pullRequestHost = answerPullRequestHost(command, args, (method, params) => {
        const pullRequest = prFixture ? fixturePullRequest() : null;
        if (method === "pullRequests.forBranch") return { snapshot: pullRequest };
        if (!pullRequest) return undefined;
        if (method === "pullRequests.detail") return pullRequest;
        if (method === "pullRequests.snapshot")
          return { snapshots: (params.refs as unknown[]).map(() => pullRequest) };
        return undefined;
      });
      if (pullRequestHost !== undefined) return pullRequestHost;
      if (command === "git_head_message") return "Improve workspace navigation";
      if (command === "git_tags" || command === "stat_files") return [];
      if (command === "plugin:dialog|ask" || command === "plugin:dialog|confirm") return true;
      if (command === "plugin:dialog|message") {
        const buttons = args.buttons as { OkCancelCustom?: string[] } | undefined;
        return buttons?.OkCancelCustom?.[0] ?? "Yes";
      }
      if (command === "plugin:event|listen") return 1;
      return null;
    },
  },
});
document.body.style.cssText =
  "height:100vh;margin:0;background:var(--color-background-base);color:var(--color-content)";
const checkoutTrees: Record<string, Worktree> = Object.fromEntries(
  (allRepositories
    ? ["/fixture", "/trees/cross-provider"]
    : [
        "/fixture",
        "/trees/audit/very-long-worktree-folder-name",
        "/trees/detached",
        // `?idle` adds a worktree with no work: its section starts collapsed.
        ...(new URLSearchParams(location.search).has("idle") ? ["/trees/clean-one"] : []),
      ]
  ).map((path, index) => [
    path,
    {
      path,
      branch:
        index === 0
          ? "main"
          : index === 1
            ? allRepositories
              ? "bycoda/s/cross-provider-settings-parity"
              : "audit/2026-10-14-long-branch-name-for-responsive-review"
            : path === "/trees/clean-one"
              ? "chore/clean-one"
              : null,
      head: "fd3caac123456",
      isMain: index === 0,
      locked: false,
      prunable: false,
      missing: false,
      dirty: path !== "/trees/clean-one",
      unpushed: path === "/trees/clean-one" ? 0 : 1,
      sessionIds: [],
    },
  ]),
);
// The production composition: the sidebar header is the only worktree selector, and the Changes
// panel follows its focus (none means the All-worktrees overview).
function CheckoutsFixture() {
  const focus = useWorktreeFocus("/fixture");
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-2 py-1">
        <SidebarWorktreeSwitcher
          cwd="/fixture"
          onSelect={(next) => setWorktreeFocus("/fixture", next)}
        />
      </div>
      <SourceControl
        cwd="/fixture"
        enabled
        onOpenRepository={() => {}}
        onOpenFile={() => {}}
        onOpenAllChanges={() => {}}
        onOpenCommit={() => {}}
      />
      <output aria-label="Header focus" className="sr-only">
        {focus?.path ?? "all"}
      </output>
    </div>
  );
}
const queryClient = new QueryClient();
const root = createRoot(document.getElementById("root")!);
const renderFixture = () =>
  root.render(
    <QueryClientProvider client={queryClient}>
      {/* Git confirmations render in the shared in-app dialog; the platform fallback is not available here. */}
      <AppConfirmHost />
      {footer ? (
        <div
          className="bycoda-rail-tools bycoda-rail-tools--footer @container/rail shrink-0"
          style={{ position: "fixed", bottom: 0, left: 0, width: 240 }}
        >
          <SidebarAccountFooter onOpenSettings={() => {}} />
        </div>
      ) : null}
      <div
        // Browser fixtures are excluded from Tailwind scanning; constrain the viewport explicitly.
        style={{
          height: "100vh",
          ...(allRepositories ? { width: 570, maxWidth: "100vw" } : {}),
          ...(footer ? { marginLeft: 240, width: 520 } : {}),
        }}
        className={
          new URLSearchParams(location.search).has("checkouts")
            ? "w-full max-w-[520px] border-r border-stroke"
            : "w-80 border-r border-stroke"
        }
      >
        {dirtySwitch ? (
          <div style={{ padding: 12 }}>
            <BranchPicker cwd="/fixture" branch="main" initialOpen enabled />
          </div>
        ) : blameLong ? (
          <div style={{ display: "flex", height: "100%", width: "100vw" }}>
            <GitCommitBlameView
              cwd="/fixture"
              sha={sha(40)}
              relative="src/workspace.tsx"
              text={blameLongLines.join("\n")}
            />
          </div>
        ) : new URLSearchParams(location.search).has("image-conflict") ? (
          <div style={{ display: "flex", height: "100%" }}>
            <GitConflictImages
              sides={["ours", "theirs"]}
              stages={{
                path: "/fixture/icon.png",
                relative: "icon.png",
                kind: "deleted-by-them",
                base: "",
                ours: "",
                theirs: null,
                binary: true,
                tooLarge: false,
                images: {
                  base: null,
                  ours: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==",
                  theirs: null,
                },
              }}
            />
          </div>
        ) : new URLSearchParams(location.search).has("visual-conflict") ? (
          <GitConflictCompare cwd="/fixture" relative="src/conflict.ts" onClose={() => {}} />
        ) : new URLSearchParams(location.search).has("detached-branches") ? (
          <BranchManagerDialog cwd="/fixture" onClose={() => {}} />
        ) : actionFeedback || commitTransition ? (
          <PullRequestOpenContext.Provider
            value={
              footer
                ? (url) => {
                    calls.push({ command: "fixture.review", args: { url } });
                  }
                : null
            }
          >
            <PullRequestSessionsContext.Provider
              value={
                linked
                  ? {
                      linked: () => [
                        { id: "s1", title: "Easy computer connect", status: "working" },
                        { id: "s2", title: "TLS identity review", status: "done" },
                      ],
                      onOpen: (id) => calls.push({ command: "fixture.session", args: { id } }),
                      repair: {
                        sessions: [{ id: "s1", title: "Easy computer connect" }],
                        onStart: async () => {},
                      },
                    }
                  : null
              }
            >
              <GitChangesPanel
                cwd="/fixture"
                enabled
                onOpenFile={() => {}}
                onOpenAllChanges={(kind) =>
                  calls.push({ command: "fixture.open-all", args: { kind } })
                }
                onOpenCommit={() => {}}
              />
            </PullRequestSessionsContext.Provider>
          </PullRequestOpenContext.Provider>
        ) : diffUsability ? (
          <GitGraphWorkspace
            cwd={diffRepository}
            commit={null}
            onCommit={() => {}}
            onDirty={() => {}}
            onBranch={() => {}}
            graph={null}
          />
        ) : submodules ? (
          <SourceControl
            cwd="/fixture"
            enabled
            onOpenRepository={(request) => calls.push({ command: "fixture.open", args: request })}
            onOpenFile={() => {}}
            onOpenAllChanges={() => {}}
            onOpenCommit={() => {}}
          />
        ) : checkouts ? (
          <CheckoutsFixture />
        ) : new URLSearchParams(location.search).has("repositories") ? (
          <WorkspaceSourceControl
            cwd="/fixture"
            paths={
              new URLSearchParams(location.search).has("many")
                ? [
                    "/fixture",
                    "/fixture/api/dto",
                    "/fixture/web/dto",
                    "/fixture/mobile",
                    "/fixture/server",
                  ]
                : Object.keys(checkoutTrees)
            }
            worktrees={checkoutTrees}
            enabled
            onOpen={() => {}}
          />
        ) : (
          <GitHistoryGraph
            cwd="/fixture"
            enabled
            expanded
            onToggleExpanded={() => {}}
            onOpenCommit={() => {
              throw new Error("Workspace selections must stay in the graph");
            }}
          />
        )}
      </div>
    </QueryClientProvider>,
  );
Object.assign(window, {
  // Model leaving and returning to the sidebar without navigating the document.
  gitFixtureRemount: async () => {
    // A frame can run before React commits the unmount. Keep the two commits distinct.
    flushSync(() => root.render(null));
    flushSync(renderFixture);
  },
});
renderFixture();
