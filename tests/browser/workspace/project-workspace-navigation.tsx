import { useState } from "react";
import { SessionPreviewFixture } from "../support/session-preview";
import { createRoot } from "react-dom/client";
import { ProjectRail } from "../../../src/app/shell/ProjectRail";
import { SourceControl } from "../../../src/features/source-control/ui/SourceControl";
import { SidebarWorktreeSwitcher } from "../../../src/features/source-control/ui/SidebarWorktreeSwitcher";
import { setWorktreeFocus } from "../../../src/features/source-control/model/worktreeFocus";
import { UsageFooter } from "../../../src/app/shell/UsageFooter";
import { SessionRecoveryControl } from "../../../src/app/shell/SessionRecoveryControl";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type {
  ProviderRateLimits,
  RateLimitProvider,
} from "../../../src/features/providers/model/rateLimits";
import { setCachedRateLimits } from "../../../src/features/providers/model/rateLimitsCache";
import {
  editProviderAccount,
  saveProviderAccount,
} from "../../../src/features/providers/model/providerAccounts";
import { InboxView } from "../../../src/features/inbox/ui/InboxView";
import {
  saveInboxConnections,
  saveInboxSource,
} from "../../../src/features/inbox/model/inboxFilters";
import {
  saveProjectGroups,
  saveProjectGroupAssignments,
} from "../../../src/features/projects/model/projectGroups";
import { savePinnedProjects } from "../../../src/features/projects/model/recents";
import { languageReady } from "../../../src/shared/i18n";
import { Button } from "../../../src/shared/ui/Button";
import { installInputModality } from "../../../src/shared/ui/inputModality";
import { applyRemoteGroupRecords } from "../../../src/features/sync/model/syncGroups";
import {
  captureLocalProjectChanges,
  projectIdForPath,
} from "../../../src/features/sync/model/syncProjects";
import { rememberProject } from "../../../src/features/projects/model/recents";
import "../support/w7-shell.css";

// Exercise the production rail without changing a real repository or session.
saveProjectGroups([
  {
    id: "wallet",
    name: "wallet",
    collapsed: false,
    workspaceFile: "G:/wallet/wallet.code-workspace",
    workspaceFolders: ["G:/wallet/api", "G:/wallet/mobile"],
  },
  { id: "team", name: "Team", collapsed: false },
]);
saveProjectGroupAssignments({
  "g:/wallet/api": "wallet",
  "g:/wallet/mobile": "wallet",
  "g:/team/service": "team",
});
savePinnedProjects(["G:/wallet"]);
// A group with two workspaces and a direct project, which must line up as siblings.
const nestedWorkspaces = new URLSearchParams(location.search).has("nested-workspaces");
if (nestedWorkspaces) {
  const workspace = (id: string, collapsed: boolean) => ({
    id,
    name: id,
    collapsed,
    workspaceFile: `G:/${id}/${id}.code-workspace`,
    workspaceFolders: [`G:/${id}/api`],
  });
  saveProjectGroups([
    workspace("shop", true),
    workspace("docs", false),
    { id: "team", name: "Team", collapsed: false, kind: "work" },
  ]);
  saveProjectGroupAssignments({
    "g:/shop": "team",
    "g:/docs": "team",
    "g:/tools": "team",
    "g:/shop/api": "shop",
    "g:/docs/api": "docs",
  });
}
const emptyProjects = new URLSearchParams(location.search).has("empty-projects");
if (emptyProjects) {
  saveProjectGroups([]);
  saveProjectGroupAssignments({});
  savePinnedProjects([]);
}
const syncedWorkspace = new URLSearchParams(location.search).has("synced-workspace");
const syncedRoot = "remote://windows/G:/wallet";
const syncedChild = `${syncedRoot}/mobile`;
if (syncedWorkspace) {
  saveProjectGroups([]);
  rememberProject(syncedRoot);
  rememberProject(syncedChild);
  captureLocalProjectChanges("fixture-host");
  const rootId = projectIdForPath(syncedRoot)!;
  const childId = projectIdForPath(syncedChild)!;
  applyRemoteGroupRecords("fixture-host", [
    { table: "group", id: "team", rev: 1, value: { id: "team", name: "Team" } },
    { table: "group", id: "wallet", rev: 2, value: { id: "wallet", name: "Wallet" } },
    {
      table: "workspaceLayout",
      id: "wallet",
      rev: 3,
      value: { rootProjectId: rootId, includesRoot: false },
    },
    { table: "assignment", id: rootId, rev: 4, value: { projectId: rootId, groupId: "team" } },
    { table: "assignment", id: childId, rev: 5, value: { projectId: childId, groupId: "wallet" } },
  ]);
}
const layoutClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
const layoutNow = Date.now();
const layoutQuery = new URLSearchParams(location.search);
const usageResets = layoutQuery.has("usage-resets");
const piUsage = layoutQuery.has("pi-usage");
const usageProviders: RateLimitProvider[] = usageResets
  ? ["claude", "codex", "opencode", "grok"]
  : ["claude", "codex"];
if (usageResets) {
  editProviderAccount("claude", "default", { label: "Personal", color: "green" });
  saveProviderAccount({ id: "work", provider: "claude", label: "Work", color: "teal" });
  saveProviderAccount({ id: "bycoda", provider: "claude", label: "Bycoda", color: "orange" });
}
const creditKinds = ["weekly", "fable", "fable", "fable"] as const;
for (const provider of usageProviders) {
  const stale = usageResets && provider === "claude";
  const limits: ProviderRateLimits = {
    provider,
    session:
      stale || provider === "grok"
        ? null
        : { usedPercent: 24, windowMinutes: 300, resetsAt: layoutNow + 3_600_000 },
    weekly: { usedPercent: 39, windowMinutes: 10080, resetsAt: layoutNow + 86_400_000 },
    monthly:
      provider === "opencode"
        ? { usedPercent: 51, windowMinutes: 43200, resetsAt: layoutNow + 604_800_000 }
        : null,
    resetCredits:
      usageResets && (provider === "claude" || provider === "codex")
        ? {
            availableCount: stale ? 4 : 2,
            credits: creditKinds.slice(0, stale ? 4 : 2).map((kind, index) => ({
              id: `fixture-reset-${index}`,
              kind: stale ? kind : undefined,
              resetType: stale ? "unknown" : "codexRateLimits",
              status: "available",
              grantedAt: null,
              expiresAt: layoutNow + (index === 0 ? 16 : 105) * 86_400_000,
              title: index === 0 ? "Referral reward" : "Backup reset",
              description: null,
            })),
          }
        : null,
    updatedAt: layoutNow - (stale ? 47 * 60_000 : 0),
    error: stale ? "Fixture refresh failed" : null,
    status: stale ? "error" : "ok",
  };
  layoutClient.setQueryData(["rate-limits", provider, "default"], limits);
  setCachedRateLimits(provider, "default", limits);
}

function ShellLayoutFixture() {
  const [selected, setSelected] = useState("");
  return (
    <QueryClientProvider client={layoutClient}>
      <div className="flex h-dvh min-w-0 flex-col bg-background-base text-content">
        <div className="flex min-h-0 flex-1">
          <ProjectRail
            visible
            cwd={
              emptyProjects
                ? "~"
                : syncedWorkspace
                  ? selected
                  : selected === "~"
                    ? "~"
                    : "G:/wallet/api"
            }
            recents={
              emptyProjects
                ? []
                : syncedWorkspace
                  ? [syncedRoot, syncedChild].map((path) => ({ path, openedAt: 1 }))
                  : Array.from(
                      { length: layoutQuery.has("many-projects") ? 60 : 18 },
                      (_, index) => ({
                        path: `G:/project-${index}`,
                        openedAt: 1,
                      }),
                    )
            }
            onSelectProject={setSelected}
            onOpenNoProject={() => setSelected("~")}
            onOpenProject={() => setSelected("open-project")}
            onSelectAgent={setSelected}
            onOpenServers={() => {}}
            onOpenNotes={() => {}}
            onOpenTasks={() => {}}
            notesEnabled
            recentSessions={{
              history: [],
              live: Array.from({ length: 8 }, (_, index) => ({
                id: `recent-${index}`,
                cwd: "G:/wallet/api",
                title: `Recent workspace discussion ${index + 1}`,
                harness: "codex",
                model: "gpt-6.1",
                status: "done",
                activityAt: layoutNow - index * 60_000,
              })),
              onPin: async () => {},
            }}
            recoveryControl={
              <SessionRecoveryControl count={16} onOpen={() => setSelected("recovery")} />
            }
            liveAgents={Array.from({ length: 8 }, (_, index) => ({
              id: `live-${index}`,
              // Eight cross-project rows exercise Activity's bounded scroll area.
              cwd: `G:/project-${index}`,
              title: `Improve the shared interface and preserve long session titles ${index + 1}`,
              harness: index % 2 === 0 ? "codex" : "claude",
              activity:
                index >= 6
                  ? "Done"
                  : index === 1
                    ? "Need approval"
                    : "pnpm exec playwright test --project chromium --reporter=list",
              startedAt: layoutNow - 220_000 - index * 15_000,
              needsApproval: index === 1,
              done: index >= 6,
            }))}
          />
          <main className="min-w-0 flex-1 p-4">
            <output aria-label="Selected live session">{selected}</output>
          </main>
        </div>
        <UsageFooter
          providers={usageProviders}
          session={piUsage ? { harness: "pi", model: "pi:openai-codex/gpt-5.4" } : undefined}
          onNewTerminal={() => setSelected("terminal")}
        />
      </div>
    </QueryClientProvider>
  );
}

function InboxLayoutFixture() {
  const review = new URL(location.href).searchParams.has("inbox-review");
  const [visible, setVisible] = useState(true);
  return (
    <QueryClientProvider client={layoutClient}>
      <div className="flex h-dvh min-w-0 flex-col bg-background-base text-content">
        {review ? (
          <Button variant="ghost" onClick={() => setVisible(!visible)}>
            {visible ? "Leave Inbox" : "Return to Inbox"}
          </Button>
        ) : null}
        {visible ? (
          <InboxView
            pullRequestsOnly={review}
            cwd="G:/wallet/api"
            recents={[{ path: "G:/wallet/api", openedAt: 1 }]}
            onAsk={async () => ""}
            onAskRestart={async () => ""}
            onAskMount={() => {}}
            onOpenIntegrations={() => {}}
          />
        ) : null}
      </div>
    </QueryClientProvider>
  );
}

function Fixture() {
  const worktreesDemo = new URL(window.location.href).searchParams.has("worktrees");
  const [cwd, setCwd] = useState("G:/wallet/api");
  const [review, setReview] = useState("");
  const [renamedFolder, setRenamedFolder] = useState("");
  // Source Control reads the branch's pull request through the app's query client, as in the app.
  return (
    <QueryClientProvider client={layoutClient}>
      <div className="flex h-screen bg-background-base text-content">
        <ProjectRail
          visible={!worktreesDemo}
          cwd={cwd}
          recents={(nestedWorkspaces
            ? ["G:/shop", "G:/shop/api", "G:/docs", "G:/docs/api", "G:/tools"]
            : ["G:/wallet", "G:/wallet/api", "G:/wallet/mobile", "G:/team/service"]
          ).map((path) => ({ path, openedAt: 1 }))}
          onSelectProject={setCwd}
          onOpenProject={() => {}}
          onOpenServers={() => {}}
          onOpenNotes={() => {}}
          onOpenTasks={() => {}}
          onRenameProjectFolder={async (path, name) => {
            setRenamedFolder(`${path}:${name}`);
          }}
        />
        <div
          className={
            worktreesDemo
              ? "flex h-full min-w-0 flex-1 flex-col"
              : "flex h-full w-[520px] min-w-0 flex-col border-e border-stroke"
          }
        >
          <output aria-label="Selected project" className="p-3">
            {cwd}
          </output>
          {worktreesDemo ? (
            // The sidebar header is the only worktree selector; the panel follows its focus.
            <div className="shrink-0 px-2 py-1">
              <SidebarWorktreeSwitcher cwd={cwd} onSelect={(next) => setWorktreeFocus(cwd, next)} />
            </div>
          ) : null}
          <SourceControl
            cwd={cwd}
            enabled
            repositoryPaths={
              cwd === "G:/wallet" ? ["G:/wallet/api", "G:/wallet/mobile"] : undefined
            }
            onOpenRepository={(request) =>
              setReview(
                `${request.type}:${request.cwd}:${"path" in request ? (request.path ?? "all") : request.commit.sha}`,
              )
            }
            onOpenFile={() => {}}
            onOpenAllChanges={() => {}}
            onOpenCommit={() => {}}
          />
        </div>
        <output aria-label="Selected review" className={worktreesDemo ? "sr-only" : "p-3"}>
          {review}
        </output>
        <output aria-label="Renamed folder">{renamedFolder}</output>
      </div>
    </QueryClientProvider>
  );
}
await languageReady;
if (new URL(location.href).searchParams.has("inbox-review")) {
  localStorage.setItem("bycoda.inboxSeen", JSON.stringify({ seeded: true, items: {} }));
  saveInboxConnections({
    github: true,
    linear: false,
    jira: false,
    gitlab: false,
    azuredevops: false,
  });
  saveInboxSource("github");
}
if (new URL(location.href).searchParams.has("inbox-layout")) {
  saveInboxConnections({
    github: false,
    linear: false,
    jira: true,
    gitlab: false,
    azuredevops: false,
  });
  saveInboxSource("jira");
}
// The app tracks keyboard versus pointer input at startup; keyboard-only focus cues depend on it.
installInputModality();
createRoot(document.getElementById("root")!).render(
  new URL(location.href).searchParams.has("session-preview") ? (
    <SessionPreviewFixture />
  ) : new URL(location.href).searchParams.has("inbox-layout") ||
    new URL(location.href).searchParams.has("inbox-review") ? (
    <InboxLayoutFixture />
  ) : new URL(location.href).searchParams.has("layout") ? (
    <ShellLayoutFixture />
  ) : (
    <Fixture />
  ),
);
