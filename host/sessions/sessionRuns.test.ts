import { describe, expect, it } from "vitest";
import type { HostStore } from "../store";
import { launchSessionRun, sessionRunState } from "./sessionRuns";
import { sessionNotFound } from "./session-authority";
import { isSessionRunActivity } from "./session-run-activity";

it("never treats polls, metadata writes or another run's activity as observed output", async () => {
  const record = {
    status: "running",
    runId: "current",
    updatedAt: 999_999,
    session: { blocks: [] },
    runActivity: undefined as { runId: string; lastActivityAt: number } | undefined,
  };
  const store = { session: async () => record } as unknown as HostStore;
  const run = { sessionId: "s", runId: "current", startedAt: 100 };
  for (const activity of [
    undefined,
    { runId: "old", lastActivityAt: 200 },
    { runId: "current", lastActivityAt: 99 },
    { runId: "current", lastActivityAt: 1001 },
    { runId: "current", lastActivityAt: NaN },
  ]) {
    record.runActivity = activity;
    expect(await sessionRunState(store, run, 0, 1000)).toEqual({
      state: "running",
      needsInput: false,
    });
  }
  record.runActivity = { runId: "current", lastActivityAt: 200 };
  expect(await sessionRunState(store, run, 0, 1000)).toMatchObject({ lastActivityAt: 200 });
});
it("reports a deleted session only for a real not-found and rethrows other read errors", async () => {
  const run = { sessionId: "s", runId: "current", startedAt: 100 };
  const missing = {
    session: async () => {
      throw sessionNotFound();
    },
  } as unknown as HostStore;
  expect(await sessionRunState(missing, run, 0, 1000)).toEqual({
    state: "finished",
    status: "failed",
    error: "The run's session was deleted.",
    cause: "session_deleted",
  });
  const broken = {
    session: async () => {
      throw new Error("database is locked");
    },
  } as unknown as HostStore;
  await expect(sessionRunState(broken, run, 0, 1000)).rejects.toThrow("database is locked");
});
it("counts actual repeated output but excludes telemetry and periodic background snapshots", () => {
  expect(
    isSessionRunActivity({ type: "tool.updated", callId: "shell", detail: "still working" }, false),
  ).toBe(true);
  expect(isSessionRunActivity({ type: "message.delta", text: "same" }, false)).toBe(true);
  expect(isSessionRunActivity({ type: "message.delta", text: "" }, false)).toBe(false);
  expect(isSessionRunActivity({ type: "context", used: 1000 }, true)).toBe(false);
  expect(isSessionRunActivity({ type: "background.updated", tasks: ["shell"] }, true)).toBe(false);
  expect(isSessionRunActivity({ type: "status", text: "working" }, true)).toBe(false);
  expect(
    isSessionRunActivity({ type: "tool.updated", callId: "shell", status: "running" }, false),
  ).toBe(false);
});

describe("launchSessionRun intent", () => {
  const spec = {
    projectId: "p",
    harness: "codex" as const,
    model: "codex:gpt-6.1",
    modelSettings: {},
    runtimeMode: "default" as never,
    title: "Advisor",
    prompt: "Review this",
  };
  const fakeEngine = () => {
    const sends: Record<string, unknown>[] = [];
    const engine = {
      command: async (command: Record<string, unknown>) => {
        if (command.type === "create") return { sessionId: "child" };
        sends.push(command);
        return {};
      },
      updateSession: async () => undefined,
    };
    const store = { session: async () => ({ runId: "turn" }) } as unknown as HostStore;
    return { sends, engine, store };
  };

  it("delivers saved visual references with the actual provider turn", async () => {
    const { store, engine, sends } = fakeEngine();
    const attachments = [
      {
        id: "71043398-eb4f-4486-96d0-13b9de4dcda2",
        name: "target.png",
        kind: "image" as const,
        mimeType: "image/png",
        size: 128,
      },
    ];
    await launchSessionRun(store, engine as never, { ...spec, attachments });
    expect(sends).toMatchObject([{ type: "send", text: spec.prompt, attachments }]);
  });

  it("passes intent to the send command only when it is set", async () => {
    const withIntent = fakeEngine();
    await launchSessionRun(withIntent.store, withIntent.engine as never, {
      ...spec,
      intent: "plan",
    });
    expect(withIntent.sends[0]).toMatchObject({ type: "send", intent: "plan" });

    const without = fakeEngine();
    await launchSessionRun(without.store, without.engine as never, spec);
    expect(without.sends[0]).not.toHaveProperty("intent");
  });
});
