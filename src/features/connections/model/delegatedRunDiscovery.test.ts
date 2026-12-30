// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import type { Session } from "../../sessions";
import type { HostSession, HostSessionSummary, RemoteMachine } from "./protocol";
import { discoverDelegatedRuns, type DelegatedDiscoveryPort } from "./delegatedRunDiscovery";
import { rememberRemoteSession, remoteSessionFor } from "./connections";

it("copies the live child's questions without mutating the Host snapshot and clears stale input", async () => {
  const parent = { id: "parent", cwd: "/project" } as Session;
  const question = { requestId: 7, questions: [{ id: "q", prompt: "Choose" }] };
  const host = {
    projectId: "project",
    revision: 1,
    status: "running",
    updatedAt: 1,
    session: {
      id: "child",
      cwd: "/project",
      title: "Child",
      blocks: [
        { id: "prompt", role: "user", text: "Work" },
        { id: "step", role: "tool", text: "Reading files" },
      ],
      modelSettings: {
        delegationParent: JSON.stringify({
          parentSessionId: "parent",
          runId: "run",
          kind: "advisor",
          model: "m",
          startedAt: 1,
        }),
      },
      pendingQuestion: question,
      submittedQuestions: [{ requestId: 3 }],
    },
  } as unknown as HostSession;
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async () => [{ id: "child" } as HostSessionSummary],
    read: async () => host,
  };
  const known = new Map<string, HostSession>();
  const [child] = await discoverDelegatedRuns(parent, port, known, () => true);
  expect(remoteSessionFor(child.id)).toBe("child");
  expect(child.blocks).toEqual(host.session.blocks);
  expect(child.continuingElsewhere).toBe(true);
  expect(child.pendingQuestion).toEqual(question);
  expect(child.submittedQuestions).toEqual(host.session.submittedQuestions);
  expect(child.pendingQuestion).not.toBe(host.session.pendingQuestion);
  expect(child.submittedQuestions).not.toBe(host.session.submittedQuestions);
  child.pendingQuestion!.questions[0].prompt = "Changed locally";
  expect(question.questions[0].prompt).toBe("Choose");
  host.session.pendingQuestion = undefined;
  host.session.submittedQuestions = undefined;
  host.session.blocks = [...host.session.blocks, { id: "reply", role: "assistant", text: "Done" }];
  host.status = "idle";
  host.revision = 2;
  const [updated] = await discoverDelegatedRuns(parent, port, known, () => true);
  expect(updated.pendingQuestion).toBeUndefined();
  expect(updated.submittedQuestions).toBeUndefined();
  expect(updated.blocks.map((block) => block.id)).toEqual(["prompt", "step", "reply"]);
  expect(updated.continuingElsewhere).toBeUndefined();
  rememberRemoteSession("other-shell", "child");
  await expect(discoverDelegatedRuns(parent, port, known, () => true)).rejects.toThrow(
    "bound to another session",
  );
  expect(remoteSessionFor("other-shell")).toBe("child");
});

it("remembers a listed session that is not this parent's child, so the next poll asks by revision", async () => {
  const parent = { id: "parent", cwd: "/project" } as Session;
  const unrelated = {
    projectId: "project",
    revision: 4,
    status: "idle",
    updatedAt: 1,
    session: { id: "stray", cwd: "/project", title: "Stray", blocks: [] },
  } as unknown as HostSession;
  const reads: (HostSession | undefined)[] = [];
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async () => [{ id: "stray" } as HostSessionSummary],
    read: async (_machine, _id, known) => {
      reads.push(known);
      return unrelated;
    },
  };
  const known = new Map<string, HostSession>();
  expect(await discoverDelegatedRuns(parent, port, known, () => true)).toEqual([]);
  expect(await discoverDelegatedRuns(parent, port, known, () => true)).toEqual([]);
  expect(reads).toEqual([undefined, unrelated]);
});

/** A parent whose listed children all exist on one fake Host; `reads` records what was asked. */
function settledFamily(parentId: string, summaries: HostSessionSummary[]) {
  const parent = { id: parentId, cwd: "/project" } as Session;
  const reads: { id: string; known?: HostSession }[] = [];
  const output = "x".repeat(100_000);
  const state = { summaries };
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async (_machine, _project, owner) => (owner === parentId ? state.summaries : []),
    read: async (_machine, id, known) => {
      reads.push({ id, known });
      const summary = state.summaries.find((entry) => entry.id === id)!;
      return {
        projectId: "project",
        revision: summary.revision,
        status: summary.status,
        updatedAt: 1,
        session: {
          id,
          cwd: parent.cwd,
          title: "Child",
          blocks: [
            { id: "brief", role: "user", text: "Work", startedAt: 1, durationMs: 2 },
            {
              id: "call",
              role: "tool",
              text: "Read a file",
              tool: { kind: "read", title: "Read a file", status: "completed", detail: output },
            },
            { id: "report", role: "assistant", text: "Done" },
          ],
          modelSettings: {
            delegationParent: JSON.stringify({
              parentSessionId: parentId,
              runId: id,
              kind: "subagent",
              model: "m",
              startedAt: 1,
            }),
          },
        },
      } as unknown as HostSession;
    },
  };
  return { parent, port, reads, state, output };
}

it("keeps no command output of finished children, and all of a running one", async () => {
  const summaries = [
    { id: "done-1", revision: 1, status: "idle" },
    { id: "done-2", revision: 1, status: "interrupted" },
    { id: "live", revision: 1, status: "running" },
  ] as HostSessionSummary[];
  const { parent, port, output } = settledFamily("slim-parent", summaries);
  const known = new Map<string, HostSession>();
  const children = await discoverDelegatedRuns(parent, port, known, () => true);
  const details = children.map((child) => child.blocks[1].tool?.detail);
  expect(details).toEqual([undefined, undefined, output]);
  expect(children[0].blocks.map((block) => block.text)).toEqual(["Work", "Read a file", "Done"]);
  // Only a running child is followed by delta, so only its whole snapshot stays in memory.
  expect([...known.keys()]).toEqual(["live"]);
});

it("does not read finished children again when their chat is shown again", async () => {
  const summaries = Array.from({ length: 40 }, (_, i) => ({
    id: `again-${i}`,
    revision: 1,
    status: "idle",
  })) as HostSessionSummary[];
  const { parent, port, reads } = settledFamily("shown-again", summaries);
  // Each time a chat is shown, its discovery starts with nothing known.
  const show = () => discoverDelegatedRuns(parent, port, new Map(), () => true);
  const first = await show();
  expect(reads).toHaveLength(40);
  const second = await show();
  expect(reads).toHaveLength(40);
  expect(second.every((child, index) => child === first[index])).toBe(true);
});

it("reads a finished child whole when it works again, never as a delta on its summary", async () => {
  const { parent, port, reads, state, output } = settledFamily("resumed", [
    { id: "worker", revision: 1, status: "idle" } as HostSessionSummary,
  ]);
  const known = new Map<string, HostSession>();
  const poll = () => discoverDelegatedRuns(parent, port, known, () => true);
  await poll();
  state.summaries = [{ id: "worker", revision: 2, status: "running" } as HostSessionSummary];
  const [resumed] = await poll();
  expect(resumed.blocks[1].tool?.detail).toBe(output);
  expect(reads.map((read) => read.known)).toEqual([undefined, undefined]);
  await poll();
  expect(reads[2].known?.revision).toBe(2);
});

it("reuses settled children only while their revision still matches", async () => {
  const parent = { id: "parent", cwd: "/project" } as Session;
  let summary = { id: "settled", revision: 1, status: "idle" } as HostSessionSummary;
  let reads = 0;
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async () => [summary],
    read: async () => {
      reads++;
      return {
        projectId: "project",
        revision: summary.revision,
        status: summary.status,
        updatedAt: 1,
        session: {
          id: summary.id,
          cwd: parent.cwd,
          title: "Child",
          blocks: [],
          modelSettings: {
            delegationParent: JSON.stringify({
              parentSessionId: parent.id,
              runId: "r",
              kind: "advisor",
              model: "m",
              startedAt: 1,
            }),
          },
        },
      } as unknown as HostSession;
    },
  };
  const known = new Map<string, HostSession>();
  const poll = () => discoverDelegatedRuns(parent, port, known, () => true);
  const [first] = await poll();
  expect(first.id).toBe(summary.id);
  expect((await poll())[0]).toBe(first);
  expect(reads).toBe(1);
  summary = { ...summary };
  // Another child changed the list; this one has the same revision.
  expect((await poll())[0]).toBe(first);
  expect(reads).toBe(1);
  summary = { ...summary, revision: 2, status: "running" };
  await poll();
  await poll();
  expect(reads).toBe(3);
});

it("reports running children as they are read, several at a time, without waiting for old ones", async () => {
  const parent = { id: "parent", cwd: "/project" } as Session;
  const summaries = Array.from({ length: 9 }, (_, i) => ({
    id: `batch-${i}`,
    status: i < 6 ? "idle" : "running",
    updatedAt: i,
  })) as HostSessionSummary[];
  const pending = new Map<string, () => void>();
  let most = 0;
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async (_machine, _project, owner) => (owner === "parent" ? summaries : []),
    read: (_machine, id) =>
      new Promise((resolve) => {
        const answer = {
          projectId: "project",
          revision: 1,
          status: summaries.find((summary) => summary.id === id)!.status,
          updatedAt: 1,
          session: {
            id,
            cwd: "/project",
            title: id,
            blocks: [],
            modelSettings: {
              delegationParent: JSON.stringify({
                parentSessionId: "parent",
                runId: id,
                kind: "subagent",
                model: "m",
                startedAt: 1,
              }),
            },
          },
        } as unknown as HostSession;
        pending.set(id, () => {
          pending.delete(id);
          resolve(answer);
        });
        most = Math.max(most, pending.size);
      }),
  };
  const seen: string[] = [];
  const found = discoverDelegatedRuns(
    parent,
    port,
    new Map(),
    () => true,
    new Map(),
    (child) => seen.push(child.id),
  );
  await vi.waitFor(() =>
    expect([...pending.keys()].sort()).toEqual(["batch-6", "batch-7", "batch-8"]),
  );
  pending.get("batch-7")!();
  // One answer is shown at once, while every other child is still being read.
  await vi.waitFor(() => expect(seen).toEqual(["batch-7"]));
  let done = false;
  void found.then(
    () => (done = true),
    () => (done = true),
  );
  await vi.waitFor(() => {
    for (const answer of pending.values()) answer();
    expect(done).toBe(true);
  });
  expect(most).toBe(3);
  // The result keeps the Host's order whatever order the reads finished in.
  expect((await found).map((child) => child.id)).toEqual(summaries.map((summary) => summary.id));
});

it("reads a subagent's own subagents while it runs, and once more after it finishes", async () => {
  const parent = { id: "parent", cwd: "/project" } as Session;
  const hosted = (id: string, owner: string, kind: string, status: string) =>
    ({
      projectId: "project",
      revision: 1,
      status,
      updatedAt: 1,
      session: {
        id,
        cwd: "/project",
        title: id,
        blocks: [],
        modelSettings: {
          delegationParent: JSON.stringify({
            parentSessionId: owner,
            runId: `run-${id}`,
            kind,
            model: "m",
            startedAt: 1,
          }),
        },
      },
    }) as unknown as HostSession;
  const sessions: Record<string, HostSession> = {
    sub: hosted("sub", "parent", "subagent", "running"),
    adv: hosted("adv", "parent", "advisor", "running"),
    grand: hosted("grand", "sub", "subagent", "running"),
  };
  const listedFor: string[] = [];
  const port: DelegatedDiscoveryPort = {
    host: async () => ({
      machine: { id: "machine", environmentId: "env" } as RemoteMachine,
      projectId: "project",
    }),
    list: async (_machine, _project, owner) => {
      listedFor.push(owner);
      return Object.values(sessions)
        .filter((host) => host.session.modelSettings?.delegationParent?.includes(`"${owner}"`))
        .map((host) => ({ id: host.session.id }) as HostSessionSummary);
    },
    read: async (_machine, id) => sessions[id],
  };
  const known = new Map<string, HostSession>();
  const listed = new Map<string, number>();
  const found = await discoverDelegatedRuns(parent, port, known, () => true, listed);
  expect(found.map((session) => remoteSessionFor(session.id))).toEqual(["sub", "adv", "grand"]);
  // An advisor never owns subagents, so it is never listed as a parent.
  expect(listedFor).toEqual(["parent", "sub"]);
  const poll = async () => {
    listedFor.length = 0;
    await discoverDelegatedRuns(parent, port, known, () => true, listed);
    return [...listedFor];
  };
  // The subagent yielded, but its own subagent still runs: keep reading it.
  sessions.sub = hosted("sub", "parent", "subagent", "idle");
  expect(await poll()).toEqual(["parent", "sub"]);
  expect(await poll()).toEqual(["parent", "sub"]);
  sessions.grand = hosted("grand", "sub", "subagent", "idle");
  // One read sees the finish, one more confirms it settled; then it stops.
  expect(await poll()).toEqual(["parent", "sub"]);
  expect(await poll()).toEqual(["parent", "sub"]);
  expect(await poll()).toEqual(["parent"]);
  // The same worker can delegate in a later round and finish before the next poll.
  // A settled read of round one cannot certify round two's descendant list.
  sessions.sub = { ...sessions.sub, revision: 2 };
  sessions.late = hosted("late", "sub", "subagent", "idle");
  const resumed = await discoverDelegatedRuns(parent, port, known, () => true, listed);
  expect(resumed.map((session) => session.id)).toContain("late");
  expect(await poll()).toEqual(["parent"]);
});
