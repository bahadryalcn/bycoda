import { InboxPrChecks } from "../../../src/features/inbox/ui/InboxPrChecks";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { InboxView } from "../../../src/features/inbox/ui/InboxView";
import { InboxPrChangesGlance } from "../../../src/features/inbox/ui/InboxPrOverview";
import { InboxComments, InboxCommentForm } from "../../../src/features/inbox/ui/InboxComments";
import { InboxProjectPicker } from "../../../src/features/inbox/ui/InboxPresentation";
import { CheckEvidence } from "../../../src/features/inbox/ui/CheckEvidence";
import { LinkedWorkItemUpdateNotice } from "../../../src/features/inbox/ui/LinkedWorkItemUpdateNotice";
import { inboxLabelItems } from "../../../src/features/inbox/ui/InboxPresentation";
import { BadgeList } from "../../../src/shared/ui/BadgeList";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { JiraBoardView } from "../../../src/features/inbox/ui/JiraBoardView";
import { PrMergeControl } from "../../../src/features/pull-requests/public/panel";
import type { PullRequestDetail } from "../../../src/shared/model/host-contracts/pull-requests";
import { answerPullRequestHost, fixturePullRequestDetail } from "../support/pullRequestHost";
import { InboxFiltersMenu } from "../../../src/features/inbox/ui/InboxFiltersMenu";
import { DEFAULT_INBOX_FILTERS } from "../../../src/features/inbox/model/inboxFilters";
import { Button } from "../../../src/shared/ui/Button";
import type { JiraBoardIssue } from "../../../src/features/inbox/model/jiraBoard";
import { setLanguagePreference } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";
import { inboxAudit, inboxAuditResponse, InboxAuditFixture } from "./inbox-audit";

// Offline fixture: no live Jira credentials, requests or mutations.
localStorage.setItem("bycoda.jiraAllowedBoards", "[7]");
localStorage.removeItem("bycoda.jiraHiddenProjects");
const calls: { command: string; args: Record<string, unknown> }[] = [];
const accountEmpty = new URLSearchParams(location.search).get("accountEmpty");
const pendingProvider = new URLSearchParams(location.search).get("pendingProvider");
const pendingProviderReads: (() => void)[] = [];
let pendingProviderReleased = false;
Object.assign(window, {
  inboxFixtureFinishPending: () => {
    pendingProviderReleased = true;
    for (const finish of pendingProviderReads.splice(0)) finish();
  },
});
let fail = false;
let failStatusRefresh = false;
const issue = (key: string, title: string, statusId: string): JiraBoardIssue => ({
  provider: "jira",
  kind: "jira",
  id: key,
  identifier: key,
  number: Number(key.split("-")[1]),
  title,
  url: `https://example.atlassian.net/browse/${key}`,
  state: statusId === "1" ? "To Do" : "In Progress",
  statusId,
  stateType: statusId === "1" ? "new" : "indeterminate",
  updatedAt: "",
  labels: [],
  assignees: [
    { login: "Ada Lovelace", accountId: "ada" },
    { login: "Grace Hopper", accountId: "grace" },
  ],
  draft: false,
  repo: "ENG",
  teamId: "1",
  teamName: "Engineering",
  projectPath: "",
});
const seedIssues = [
  issue("ENG-1", "Support Jira board management", "1"),
  issue("ENG-2", "Review authentication flow", "3"),
  issue("ENG-3", "Prepare the next release", "1"),
];
const dense = new URLSearchParams(location.search).has("dense");
const windowing = new URLSearchParams(location.search).has("windowing");
const filterParity = new URLSearchParams(location.search).has("filterParity");
const issues = dense
  ? Array.from({ length: 80 }, (_, index) =>
      issue(
        `ENG-${index + 1}`,
        index % 3 === 0
          ? "[UI/UX] Tekrarlı Ödeme Oluştur penceresinde oluşturma işlemi"
          : `Review payment integration ${index + 1}`,
        ["1", "2", "3", "4", "5", "6", "7", "9"][index % 8]!,
      ),
    )
  : windowing
    ? Array.from({ length: 65 }, (_, index) =>
        issue(
          `ENG-${index + 1}`,
          index === 0 ? "Review feature scope" : `Review release ${index + 1}`,
          "1",
        ),
      )
    : seedIssues;
if (filterParity) {
  seedIssues[2]!.assignees = [];
  seedIssues[1]!.updatedAt = new Date().toISOString();
}

function filterFixtureIssues(rows: JiraBoardIssue[], args: Record<string, unknown>) {
  if (!filterParity) return rows;
  const filters = args.filters as
    | {
        assignedToMe?: boolean;
        assigneeIds?: string[];
        unassigned?: boolean;
        statuses?: string[];
        open?: boolean;
        closed?: boolean;
      }
    | undefined;
  if (!filters) return rows;
  const me = args.assignedToMe || filters.assignedToMe;
  const ids = filters.assigneeIds ?? [];
  return rows.filter((row) => {
    if (filters.statuses?.length && !filters.statuses.includes(row.state)) return false;
    if (filters.open && !filters.closed && row.stateType === "done") return false;
    if (filters.closed && !filters.open && row.stateType !== "done") return false;
    if (!me && !ids.length && !filters.unassigned) return true;
    return (
      (filters.unassigned && row.assignees.length === 0) ||
      row.assignees.some(
        ({ accountId }) => (me && accountId === "ada") || ids.includes(accountId ?? ""),
      )
    );
  });
}
const uiControls = new URLSearchParams(location.search).has("uiControls");
const pullRequestCwd = "C:/fixture/project";
const pullRequestBase = fixturePullRequestDetail({
  repo: "fixture/repository",
  number: 12,
  title: "Fixture pull request",
  headSha: "a".repeat(40),
});
const pullRequest: PullRequestDetail = {
  ...pullRequestBase,
  viewer: { ...pullRequestBase.viewer, canMerge: true, canUpdate: true },
  capabilities: { ...pullRequestBase.capabilities, merge: true, draft: true, close: true },
};
const filterWrites: string[][] = [];
const membership = new Map([
  ["ENG-1", "backlog"],
  ["ENG-2", "sprint:21"],
  ["ENG-3", "backlog"],
]);
let pauseBoardReads = new URLSearchParams(location.search).has("boardLoading");
const pendingBoardReads: (() => void)[] = [];
Object.assign(window, {
  jiraFixtureCalls: calls,
  jiraFixturePauseBoard: () => {
    pauseBoardReads = true;
  },
  jiraFixtureResumeBoard: () => {
    pauseBoardReads = false;
    for (const finish of pendingBoardReads.splice(0)) finish();
  },
  __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: () => {} },
  inboxFixtureFilterWrites: filterWrites,
  jiraFixtureFail: () => {
    fail = true;
  },
  jiraFixtureFailStatusRefresh: () => {
    failStatusRefresh = true;
  },
  __TAURI_INTERNALS__: {
    metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
    transformCallback: () => 1,
    unregisterCallback: () => {},
    convertFileSrc: (path: string) => path,
    invoke: async (command: string, args: Record<string, unknown> = {}) => {
      calls.push({ command, args });
      const auditResponse = await inboxAuditResponse(command, args);
      if (auditResponse !== undefined) return auditResponse;
      if (command === "git_commit_file_diff")
        return {
          current: "const first = 1;\nexpect(first).toBe(2);\nfinish();",
          original: "",
          binary: false,
          tooLarge: false,
        };
      const pullRequestHost = uiControls
        ? answerPullRequestHost(command, args, (method) =>
            method === "pullRequests.action" ? { ...pullRequest, state: "merged" } : undefined,
          )
        : undefined;
      if (pullRequestHost !== undefined) return pullRequestHost;
      if (command.endsWith("_status"))
        return {
          connected: accountEmpty
            ? command === `${accountEmpty === "azuredevops" ? "azure_devops" : accountEmpty}_status`
            : pendingProvider
              ? command === "gitlab_status" || command === "linear_status"
              : command === "jira_status",
          site: "https://example.atlassian.net",
          email: "fixture@example.test",
        };
      if (command === "gitlab_list_todos" && pendingProvider)
        return pendingProviderReleased
          ? []
          : new Promise((resolve) => {
              pendingProviderReads.push(() => resolve([]));
            });
      if (command === "gitlab_list_todos" || command === "azure_devops_list_todos") return [];
      if (command === "linear_list_teams") return [{ id: "1", key: "ENG", name: "Engineering" }];
      if (command === "linear_list_issues")
        return [{ ...issues[0], provider: "linear", kind: "linear" }];
      if (command === "jira_list_projects") return [{ id: "1", key: "ENG", name: "Engineering" }];
      if (command === "jira_issue_details") {
        if (failStatusRefresh) {
          failStatusRefresh = false;
          throw new Error("Jira detail unavailable");
        }
        const current = issues.find((issue) => issue.identifier === args.key);
        return {
          body: "## Bulgu\n\nTekrarlı Ödeme Oluştur penceresinde oluşturma işlemi yanıt vermiyor.\n\n| Alan | Değer |\n| --- | --- |\n| Modül | Ödeme İşlemleri |\n| Alt ekran | Tekrarlı Ödemeler |",
          author: "Fixture reporter",
          status: current && {
            statusId: current.statusId,
            state: current.state,
            stateType: current.stateType,
          },
        };
      }
      if (command === "jira_issue_thread")
        return {
          comments: [
            {
              id: "one",
              author: "Fixture reviewer",
              kind: "comment",
              url: "",
              state: "",
              path: "",
              line: null,
              resolved: false,
              threadId: "one",
              replies: [],
              body: "Ready for review.",
              createdAt: "2026-11-12T10:00:00Z",
            },
          ],
          truncated: false,
        };
      if (command === "jira_list_issue_page") {
        const offset = args.nextPageToken ? 40 : 0;
        const matching = filterFixtureIssues(issues, args);
        return {
          issues: structuredClone(matching.slice(offset, offset + 40)),
          nextPageToken: offset === 0 && dense ? "second" : null,
          total: matching.length,
        };
      }
      if (command === "jira_list_boards")
        return [{ id: 7, name: "Engineering board", kind: "scrum" }];
      if (command === "jira_board_configuration")
        return {
          columns: dense
            ? [
                "Pending",
                "On hold",
                "Development in progress",
                "Ready to test",
                "Test",
                "Test approved",
                "Release candidate",
                "Released",
              ].map((name, index) => ({
                name,
                statusIds: [["1", "2", "3", "4", "5", "6", "7", "9"][index]!],
              }))
            : [
                { name: "To Do", statusIds: ["1"] },
                { name: "In Progress", statusIds: ["3"] },
                { name: "Done", statusIds: ["9"] },
              ],
          rankFieldId: 10,
          sprints: [
            { id: 21, name: "Sprint 21", state: "active", goal: "Ship the board experience" },
            { id: 22, name: "Sprint 22", state: "future", goal: "" },
          ],
        };
      if (command === "jira_board_issues") {
        if (pauseBoardReads) await new Promise<void>((resolve) => pendingBoardReads.push(resolve));
        const scope = args.scope === "sprint" ? `sprint:${args.sprintId}` : String(args.scope);
        const matching = filterFixtureIssues(
          issues.filter((issue) => scope === "board" || membership.get(issue.identifier) === scope),
          args,
        );
        return {
          issues: structuredClone(
            matching.slice(
              args.nextPageToken ? 40 : 0,
              args.nextPageToken ? 80 : dense ? 40 : undefined,
            ),
          ),
          nextPageToken: dense && !args.nextPageToken && scope === "board" ? "second" : null,
        };
      }
      if (command === "jira_issue_transitions")
        return [
          {
            id: "31",
            name: "Start work",
            statusId: "3",
            statusName: "In Progress",
            requiresFields: false,
          },
          { id: "91", name: "Complete", statusId: "9", requiresFields: false },
          ...(location.search.includes("statusRecovery")
            ? [{ id: "92", name: "Resolve", statusId: "9", requiresFields: true }]
            : []),
        ];
      if (command === "jira_issue_transition" || command === "jira_board_move") {
        if (fail) {
          fail = false;
          throw new Error("Jira permission denied");
        }
        const selected = issues.find((i) => i.identifier === args.key)!;
        if (command === "jira_issue_transition") {
          selected.statusId = args.transitionId === "31" ? "3" : "9";
          selected.state = selected.statusId === "3" ? "In Progress" : "Done";
          selected.stateType = selected.statusId === "3" ? "indeterminate" : "done";
        } else if (args.target !== "rank")
          membership.set(
            selected.identifier,
            args.target === "sprint" ? `sprint:${args.sprintId}` : String(args.target),
          );
        if (args.beforeKey || args.afterKey) {
          issues.splice(issues.indexOf(selected), 1);
          const anchor = issues.findIndex(
            (i) => i.identifier === (args.beforeKey || args.afterKey),
          );
          issues.splice(anchor + (args.afterKey ? 1 : 0), 0, selected);
        }
        return null;
      }
      return null;
    },
  },
});
await setLanguagePreference(
  new URLSearchParams(location.search).get("lang") === "tr" ? "tr" : "en",
);
if (new URLSearchParams(location.search).get("theme") === "light")
  document.documentElement.classList.add("theme-light");
document.body.style.cssText =
  "height:100vh;margin:0;background:var(--color-background-base);color:var(--color-content)";
function Fixture() {
  const [revision, setRevision] = useState(0);
  return (
    <div style={{ height: "100vh", display: "flex", flexDirection: "column" }}>
      <JiraBoardView
        revision={revision}
        onSelect={() => {}}
        onChanged={() => setRevision((r) => r + 1)}
      />
    </div>
  );
}
function SharedControlsFixture() {
  const [detail, setDetail] = useState(pullRequest);
  const [open, setOpen] = useState(false);
  const [filters, setFilters] = useState(DEFAULT_INBOX_FILTERS);
  const [hidden, setHidden] = useState(["2", "stale-project"]);
  return (
    <main className="flex min-w-0 flex-wrap items-center gap-2 p-4">
      <PrMergeControl cwd={pullRequestCwd} detail={detail} onDetail={setDetail} />
      <Button onClick={() => setOpen((value) => !value)}>Filters</Button>
      {open ? (
        <InboxFiltersMenu
          x={16}
          y={80}
          source="jira"
          items={issues}
          projects={[]}
          linearProjects={[]}
          linearTeams={[]}
          hiddenLinearTeamIds={[]}
          jiraProjects={[
            { id: "1", key: "ENG", name: "Engineering" },
            { id: "2", key: "DOC", name: "Documentation" },
          ]}
          hiddenJiraProjectIds={hidden}
          filters={filters}
          onChange={setFilters}
          onLinearTeamsChange={() => {}}
          onJiraProjectsChange={(ids) => {
            filterWrites.push(ids);
            setHidden(ids);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </main>
  );
}
function InboxFixture() {
  return (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <div className="flex h-dvh min-w-0 flex-col">
        <InboxView
          cwd={accountEmpty || pendingProvider ? "" : "/fixture/workspace"}
          recents={
            accountEmpty || pendingProvider
              ? []
              : [
                  { path: "/fixture/workspace", openedAt: 1 },
                  { path: "/fixture/portal", openedAt: 1 },
                ]
          }
          onAsk={async () => ""}
          onAskRestart={async () => ""}
          onAskMount={() => {}}
          onOpenIntegrations={() => {}}
          onStart={() => {}}
        />
      </div>
    </QueryClientProvider>
  );
}
const inbox = new URLSearchParams(location.search).has("inbox");
if (inbox) {
  const selectedSource = accountEmpty ?? pendingProvider ?? "jira";
  localStorage.setItem("bycoda.inboxSource", selectedSource);
  if (accountEmpty || pendingProvider)
    localStorage.setItem(
      "bycoda.inboxFilters",
      JSON.stringify({ ...DEFAULT_INBOX_FILTERS, assignedToMe: true }),
    );
  localStorage.setItem("bycoda.inboxSeen", JSON.stringify({ seeded: true, items: {} }));
  localStorage.setItem(
    "bycoda.inboxConnections",
    JSON.stringify({
      github: false,
      linear: !!pendingProvider,
      jira: selectedSource === "jira",
      gitlab: selectedSource === "gitlab",
      azuredevops: selectedSource === "azuredevops",
    }),
  );
}
function CommentEditorFixture() {
  const [project, setProject] = useState("G:/portal");
  return (
    <main className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <InboxProjectPicker
        value={project}
        onChange={setProject}
        projects={[
          {
            path: "G:/portal",
            name: "pf-ui-portal",
            logoPath: null,
            mascotName: null,
            mascotColor: "",
          },
          {
            path: "G:/website",
            name: "bycoda-website",
            logoPath: null,
            mascotName: null,
            mascotColor: "",
          },
        ]}
      />
      <InboxCommentForm
        draftKey="offline-preview"
        target="Jira"
        replyTo={null}
        posting={false}
        error={null}
        onCancelReply={() => {}}
        onSubmit={async () => {
          throw new Error("Offline fixture: no Jira writes");
        }}
      />
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  inboxAudit ? (
    <InboxAuditFixture />
  ) : new URLSearchParams(location.search).has("commentEditor") ? (
    <CommentEditorFixture />
  ) : new URLSearchParams(location.search).has("checks-fixture") ? (
    // Check rows read GitHub logs through the app's query client, as in the app.
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <main style={{ padding: 24, maxWidth: 720 }}>
        <InboxPrChecks
          view={{
            checks: {
              headOid: "abc",
              checks: [
                {
                  name: "Build",
                  workflow: "CI",
                  state: "fail",
                  url: null,
                  startedAt: null,
                  completedAt: null,
                },
                {
                  name: "Tests",
                  workflow: "CI",
                  state: "pending",
                  url: null,
                  startedAt: null,
                  completedAt: null,
                },
                {
                  name: "Lint",
                  workflow: "CI",
                  state: "pass",
                  url: null,
                  startedAt: null,
                  completedAt: null,
                },
              ],
            },
            loading: false,
            refreshing: false,
            error: null,
            stale: false,
            refresh: () => {},
          }}
          onRefresh={() => {}}
        />
      </main>
    </QueryClientProvider>
  ) : new URLSearchParams(location.search).has("evidence-fixture") ? (
    <main style={{ padding: 24, maxWidth: 720 }}>
      <CheckEvidence
        annotations={[
          { path: "src/example.ts", line: 2, level: "failure", message: "Assertion failed" },
        ]}
        cwd="/repo"
        repo="acme/app"
        headOid={"a".repeat(40)}
      />
      <LinkedWorkItemUpdateNotice
        sessionId="fixture"
        card={{
          kind: "pr",
          repo: "acme/app",
          number: 42,
          title: "Update sidebar activity",
          url: "https://github.com/acme/app/pull/42",
          state: "open",
          since: 1,
          updatedAt: 2,
          status: "ready",
          counts: { comments: 1, reviews: 0, commits: 0 },
          entries: [],
          truncated: false,
        }}
        onAcknowledge={() => {}}
        onDismiss={() => {}}
        onOpenDiscussion={() => {}}
        onAddToChat={() => true}
      />
    </main>
  ) : new URLSearchParams(location.search).has("timeline-fixture") ? (
    <main style={{ padding: 24, maxWidth: 720 }}>
      <InboxComments
        thread={
          {
            truncated: false,
            comments: [
              {
                id: "c1",
                kind: "comment",
                author: "Maya",
                body: "Review message",
                createdAt: "2026-10-03T09:00:00Z",
                url: "",
                state: "",
                path: "",
                line: null,
                resolved: false,
                replies: [],
              },
            ],
            commits: [
              {
                oid: "abc1234def",
                messageHeadline: "First commit",
                author: "Maya",
                committedDate: "2026-10-03T10:00:00Z",
                url: "https://example.test/commit/first",
              },
              {
                oid: "def5678abc",
                messageHeadline: "Second commit",
                author: "Maya",
                committedDate: "2026-10-03T10:05:00Z",
                url: "",
              },
            ],
          } as never
        }
        loading={false}
        error={null}
        cwd="/repo"
        provider="github"
      />
    </main>
  ) : new URLSearchParams(location.search).has("changes-fixture") ? (
    <main style={{ padding: 24, maxWidth: 720 }}>
      <BadgeList label="Labels" items={inboxLabelItems([{ name: "Bug", color: "ff0000" }])} />
      <InboxPrChangesGlance
        diff={{
          additions: 20,
          deletions: 10,
          files: [
            { path: "src/first.ts", additions: 15, deletions: 5 },
            { path: "src/second.ts", additions: 5, deletions: 5 },
          ],
          patch: "",
          truncated: false,
        }}
        loading={false}
        error={null}
        onOpenFile={() => {}}
      />
    </main>
  ) : inbox ? (
    <InboxFixture />
  ) : uiControls ? (
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <SharedControlsFixture />
    </QueryClientProvider>
  ) : (
    <Fixture />
  ),
);
