import { useEffect, useRef } from "react";
import { useIdleSessionDetach } from "../../../src/app/hooks/useIdleSessionDetach";
import { newTab } from "../../../src/features/workspace/model/layout";
import { newSession, type Session } from "../../../src/features/sessions/model/session";
import {
  getSessions,
  setSessions,
  useSessionsSelector,
} from "../../../src/features/sessions/model/sessionsStore";
import { useDelegatedCardBlocks } from "../../../src/features/sessions/model/reactiveReads";
import { DelegatedRunOwner, SubagentStack } from "../../../src/features/sessions/ui/SubagentCards";
import {
  SessionSubagentSheet,
  useDelegatedSheet,
} from "../../../src/features/sessions/ui/SessionSubagentSheet";
import { SessionSubagentsMenu } from "../../../src/features/sessions/ui/SessionSubagentsMenu";
import { Button } from "../../../src/shared/ui/Button";
import { ActivityDock } from "../../../src/features/sessions/ui/ActivityDock";
import { RunningSubagentsLine } from "../../../src/features/sessions/ui/RunningSubagentsLine";

const parentId = "retention-parent";
const params = new URLSearchParams(location.search);
/** `?later`: the runs started in an earlier turn; `?runs=N` sets how many there are. */
const later = params.has("later");
const runCount = Number(params.get("runs") ?? 10);
const noop = () => {};

export function seedDelegatedRetention() {
  const startedAt = Date.now() - 5_000;
  const parent = {
    ...newSession("codex", "/fixture"),
    id: parentId,
    busy: false,
    blocks: [{ id: "ask", role: "user" as const, text: "Discuss physics", startedAt }],
  };
  setSessions([
    parent,
    ...Array.from({ length: runCount }, (_, index) => ({
      ...newSession("claude", "/fixture"),
      id: `retention-child-${index + 1}`,
      title: `Physics table ${index + 1}`,
      model: "claude:haiku",
      busy: true,
      modelSettings: {
        delegationParent: JSON.stringify({
          parentSessionId: parentId,
          runId: `retention-run-${index + 1}`,
          kind: "subagent",
          model: "claude:haiku",
          startedAt: startedAt + 1,
        }),
      },
      blocks: [
        {
          id: `brief-${index}`,
          role: "user" as const,
          text: "Discuss entropy and the arrow of time.",
          startedAt: startedAt + 1,
        },
        {
          id: `reply-${index}`,
          role: "assistant" as const,
          text: "Low initial entropy explains the thermodynamic arrow of time.",
        },
      ],
    })),
  ]);
}

/** One subagent that started two of its own: one waits on the owner, one finished. */
export function seedNestedDelegation() {
  const startedAt = Date.now() - 5_000;
  const link = (owner: string, runId: string) =>
    JSON.stringify({
      parentSessionId: owner,
      runId,
      kind: "subagent",
      model: "claude:haiku",
      startedAt: startedAt + 1,
    });
  const run = (id: string, title: string, owner: string, patch: Partial<Session>): Session => ({
    ...newSession("claude", "/fixture"),
    id,
    title,
    model: "claude:haiku",
    modelSettings: { delegationParent: link(owner, `run-${id}`) },
    blocks: [
      { id: `${id}-brief`, role: "user", text: `Task:\n${title}`, startedAt: startedAt + 1 },
      { id: `${id}-reply`, role: "assistant", text: `${title}: working through it.` },
    ],
    ...patch,
  });
  setSessions([
    {
      ...newSession("codex", "/fixture"),
      id: parentId,
      busy: false,
      blocks: [{ id: "ask", role: "user", text: "Audit the release", startedAt }],
    },
    // Yielded while its own subagents run; only its parent keeps it attached.
    run("nested-child", "Release audit", parentId, {}),
    run("nested-waiting", "Migration dry run", "nested-child", {
      busy: true,
      pendingOwnerApproval: true,
    }),
    run("nested-done", "Changelog check", "nested-child", {
      blocks: [
        { id: "nested-done-brief", role: "user", text: "Task:\nPick a number" },
        { id: "nested-done-reply", role: "assistant", text: "37" },
      ],
    }),
  ]);
}

/** Actual detach hook, store selectors, cards, history menu and sheet; no Host RPC. */
export function DelegatedRetentionFixture() {
  const sessions = useSessionsSelector((entries) => entries);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const tabsRef = useRef([newTab(parentId)]);
  const openingSessionIds = useRef(new Set<string>());
  const loadedSessionCache = useRef(new Map<string, Session>());
  const skipForgetSessionIds = useRef(new Set<string>());
  const parent = sessions.find((session) => session.id === parentId)!;
  // Match the fixture theme without touching persisted app preferences.
  useEffect(() => {
    document.documentElement.classList.toggle(
      "theme-light",
      new URLSearchParams(location.search).get("theme") === "light",
    );
  }, []);
  useIdleSessionDetach({
    sessions,
    sessionsRef,
    tabs: tabsRef.current,
    tabsRef,
    orchestrationRuns: [],
    liveAgentsEnabled: false,
    unseenFinishedIds: new Set(),
    openingSessionIds,
    loadedSessionCache,
    skipForgetSessionIds,
    persistSession: noop,
    setSessions,
  });
  const delegated = useDelegatedSheet({
    sessionId: parentId,
    blocks: parent.blocks,
    onStopSession: noop,
    closeNative: noop,
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- `?sheet=<child id>` opens that subagent's sheet once on load, for visual review.
  useEffect(() => {
    const child = new URLSearchParams(location.search).get("sheet");
    if (child) delegated.open(child);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fixture opens once; `delegated.open` is stable for the mounted pane.
  }, []);
  const cards = useDelegatedCardBlocks(parentId, parent.blocks, true).filter(
    (block) => block.role === "tool",
  );
  return (
    <main
      className="relative flex h-dvh min-w-0 flex-col gap-4 bg-background-base p-4 text-content"
      data-session-drop
      data-session-body
    >
      <p>Delegated session retention fixture</p>
      <Button
        onClick={() => setSessions(getSessions().map((session) => ({ ...session, busy: false })))}
      >
        Finish discussion
      </Button>
      <div data-testid="retained-cards">
        <DelegatedRunOwner.Provider value={parentId}>
          {later ? null : <SubagentStack blocks={cards} live={!!parent.busy} />}
          <RunningSubagentsLine turn={later ? parent.blocks : cards} />
        </DelegatedRunOwner.Provider>
      </div>
      <div data-session-composer data-composer>
        <ActivityDock
          sessionId={parentId}
          harness={parent.harness}
          blocks={parent.blocks}
          busy={!!parent.busy}
          pendingQuestion={false}
          atEnd
          delegatedAgents={delegated.agents}
          sessionSubagents={delegated.agents}
          onOpenAgent={(agent) => {
            if (agent.sessionId) delegated.open(agent.sessionId);
          }}
        />
      </div>
      <div>
        <div className="session-jump-to-bottom">
          <SessionSubagentsMenu
            sessionId={parentId}
            harness={parent.harness}
            agents={delegated.agents}
            onOpen={(agent) => delegated.open(agent.sessionId!)}
          />
        </div>
      </div>
      <SessionSubagentSheet
        visible
        busy={!!parent.busy}
        native={{
          close: noop,
          open: noop,
          showInTranscript: () => false,
          onOpenMain: noop,
          relay: { draft: "", setDraft: noop, send: noop },
        }}
        delegated={delegated}
        onSubmitToSession={() => false}
        onStopSession={noop}
      />
    </main>
  );
}
