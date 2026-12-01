import { processConstructions } from "../processConstruction.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TurnNotReadyError, type HarnessEvent } from "../../core/types";
import { moveLimit } from "./claudeSubagentMove";

// Record shapes captured from Claude Code 2.1.319 (`--input-format stream-json`).
const sent: string[] = [];
let onLine: ((line: string) => void) | undefined;
const writeChild = vi.fn(async (_id: string, line: string) => {
  sent.push(line);
});

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
    spawnChild: vi.fn(async () => undefined),
    killChild: async () => undefined,
    unwatchChild: () => undefined,
    watchChild: (_id: string, line: (l: string) => void) => {
      onLine = line;
    },
    writeChild,
    readHarnessTaskOutput: vi.fn(async () => ({ text: "", truncated: false })),
  }),
);

const {
  cancelClaudeTurn,
  claudeSteerReady,
  sendClaudeTurn,
  steerClaudeTurn,
  stopClaudeSession,
  __claudeTestReset,
} = await import("./claude");

const parse = () => sent.map((line) => JSON.parse(line) as Record<string, unknown>);
const users = () => parse().filter((message) => message.type === "user");
const interrupts = () =>
  parse().filter((m) => (m.request as { subtype?: string } | undefined)?.subtype === "interrupt");
const emit = (rec: Record<string, unknown>) => onLine!(JSON.stringify(rec));
/** Claude reports a lifecycle only for a message that carries its own uuid. */
const primary = () => {
  const uuid = users()[0]?.uuid;
  expect(uuid).toEqual(expect.any(String));
  return uuid as string;
};
const lifecycle = (uuid: string, state: string) =>
  emit({ type: "command_lifecycle", command_uuid: uuid, state, session_id: "sess_1" });
const reply = (text: string) => {
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({ type: "assistant", session_id: "sess_1", message: { content: [{ type: "text", text }] } });
};
const result = () => emit({ type: "result", subtype: "success", session_id: "sess_1" });

const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

function send(text = "explore") {
  const events: HarnessEvent[] = [];
  const turn = sendClaudeTurn({
    sessionId: "s1",
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: {},
    runtimeMode: "supervised",
    text,
    attachments: [],
    onEvent: (event) => events.push(event),
  });
  return { events, turn };
}

async function startTurn() {
  const usersAtStart = users().length;
  const started = send();
  await waitFor(
    () => parse().some((m) => (m.request as { subtype?: string })?.subtype === "initialize"),
    "initialize",
  );
  const initialize = parse().find(
    (m) => (m.request as { subtype?: string })?.subtype === "initialize",
  )!;
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: initialize.request_id },
  });
  await waitFor(() => users().length > usersAtStart, "user prompt");
  return started;
}

const steer = (text: string) =>
  steerClaudeTurn({ sessionId: "s1", cwd: "/repo", model: "claude:claude-sonnet-5", text });

function settledFlag(turn: Promise<void>) {
  const state = { settled: false };
  void turn.then(() => (state.settled = true));
  return state;
}

beforeEach(() => {
  sent.length = 0;
  onLine = undefined;
  writeChild.mockClear();
  __claudeTestReset();
  moveLimit.ms = 40; // a subagent move nobody answers must not stall a test for the full 5 s
});

afterEach(async () => {
  await stopClaudeSession("s1");
  __claudeTestReset();
});

describe("claude steering", () => {
  it("keeps the follow-up queued when the CLI reports no command lifecycle", async () => {
    await startTurn();
    const before = users().length;
    expect(claudeSteerReady("s1")).toBe(false);
    await expect(steer("also this")).rejects.toBeInstanceOf(TurnNotReadyError);
    expect(users()).toHaveLength(before);
  });

  it("writes nothing when the required provider session changed", async () => {
    const { turn } = await startTurn();
    lifecycle(primary(), "started");
    // A subagent in the foreground: not even the request to move it may go out.
    runningStates["a subagent"]();
    const before = [...sent];
    const refused = steerClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      text: "for the subagent",
      requiredProviderSessionId: "earlier",
    });
    await expect(refused).rejects.toMatchObject({ name: "ProviderSessionChangedError" });
    await expect(refused).rejects.toBeInstanceOf(TurnNotReadyError);
    expect(sent).toEqual(before);
    await stopClaudeSession("s1");
    await turn;
  });

  it("writes an identified message that Claude folds into the running query", async () => {
    const { turn } = await startTurn();
    lifecycle(primary(), "queued");
    lifecycle(primary(), "started");
    expect(claudeSteerReady("s1")).toBe(true);
    await steer("also this");
    const written = users().at(-1)!;
    expect(written.uuid).toEqual(expect.any(String));
    expect(written.message).toMatchObject({ content: [{ type: "text", text: "also this" }] });

    lifecycle(written.uuid as string, "queued");
    lifecycle(written.uuid as string, "started");
    lifecycle(written.uuid as string, "completed");
    result();
    await turn;
  });

  it("waits for the follow-up's own query when Claude runs it after the result", async () => {
    const { events, turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("then this");
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "queued");
    const state = settledFlag(turn);

    result();
    lifecycle(primary(), "completed");
    await new Promise((r) => setTimeout(r, 20));
    expect(state.settled).toBe(false);

    lifecycle(uuid, "started");
    reply("STEERED");
    result();
    lifecycle(uuid, "completed");
    await turn;
    expect(events).toContainEqual({ type: "message.delta", text: "STEERED" });
  });

  it("keeps the turn open when the result races the follow-up write", async () => {
    const { turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("late");
    const uuid = users().at(-1)!.uuid as string;
    const state = settledFlag(turn);
    result();
    await new Promise((r) => setTimeout(r, 20));
    expect(state.settled).toBe(false);
    lifecycle(uuid, "queued");
    lifecycle(uuid, "started");
    reply("late reply");
    result();
    await turn;
  });

  it("interrupts an unstarted follow-up after Stop and admits no message until its result", async () => {
    const { turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("after stop");
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "queued");

    await cancelClaudeTurn("s1");
    await turn;
    const interruptsAfterStop = interrupts().length;
    result(); // the interrupted primary query
    lifecycle(primary(), "cancelled");

    // Claude still runs the queued follow-up after the interrupt.
    lifecycle(uuid, "started");
    expect(interrupts()).toHaveLength(interruptsAfterStop + 1);
    await expect(send("next").turn).rejects.toBeInstanceOf(TurnNotReadyError);

    result(); // the interrupted follow-up query
    lifecycle(uuid, "cancelled");
    const usersBefore = users().length;
    const next = send("next");
    await waitFor(() => users().length > usersBefore, "next prompt");
    result();
    await next.turn;
  });

  it("pins priority next on a steer, never on the first prompt", async () => {
    const { turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("also this");
    expect(users()[0]).not.toHaveProperty("priority");
    expect(users().at(-1)).toMatchObject({ priority: "next" });
    lifecycle(users().at(-1)!.uuid as string, "started");
    result();
    await turn;
  });
});

const controlSubtypes = () =>
  parse()
    .filter((m) => m.type === "control_request")
    .map((m) => (m.request as { subtype?: string }).subtype);
const STOPPING = ["interrupt", "stop_task"];

/** Records one running state of the turn, as the CLI reports it, before the steer arrives. */
const runningStates: Record<string, () => void> = {
  "a foreground command": () =>
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          { type: "tool_use", id: "toolu_fg", name: "Bash", input: { command: "sleep 30" } },
        ],
      },
    }),
  "a background command": () => {
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_bg",
            name: "Bash",
            input: { command: "sleep 30", run_in_background: true },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "bg1",
      tool_use_id: "toolu_bg",
      description: "Wait",
      task_type: "local_bash",
    });
  },
  "a subagent": () => {
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Task",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "ag1",
      tool_use_id: "toolu_agent",
      description: "Explore",
      task_type: "local_agent",
    });
  },
  "thinking or writing": () =>
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Working on it" },
      },
    }),
};

describe("a Claude steer never stops work", () => {
  // Guard tests: the steer path already wrote only a user message; these keep it that way.
  it.each(Object.keys(runningStates))(
    "writes only a user message while %s runs, and Stop still stops",
    async (state) => {
      const { turn } = await startTurn();
      lifecycle(primary(), "started");
      runningStates[state]();
      const controlsBefore = controlSubtypes().length;
      await steer("also check the weekday");
      // Only a foreground subagent is moved to the background; nothing else is written.
      expect(controlSubtypes().slice(controlsBefore)).toEqual(
        state === "a subagent" ? ["background_tasks"] : [],
      );
      expect(controlSubtypes().filter((subtype) => STOPPING.includes(subtype ?? ""))).toEqual([]);
      // Stop is still a real stop.
      await cancelClaudeTurn("s1");
      await turn;
      expect(controlSubtypes()).toContain("interrupt");
    },
  );
});

const taskStarted = (patch: Record<string, unknown> = {}) =>
  emit({
    type: "system",
    subtype: "task_started",
    task_id: "ag1",
    tool_use_id: "toolu_agent",
    description: "Explore",
    task_type: "local_agent",
    spawn_depth: 1,
    ...patch,
  });
const agentCall = (id = "toolu_agent") =>
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id,
          name: "Task",
          input: { description: "Explore", subagent_type: "explore" },
        },
      ],
    },
  });
const agentResult = (text: string, id = "toolu_agent") =>
  emit({
    type: "user",
    session_id: "sess_1",
    message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] },
  });
const moves = () =>
  parse().filter(
    (m) => (m.request as { subtype?: string } | undefined)?.subtype === "background_tasks",
  );
const moveResponse = (index: number, response: Record<string, unknown> | "error") => {
  const requestId = moves()[index].request_id;
  emit({
    type: "control_response",
    response:
      response === "error"
        ? { subtype: "error", request_id: requestId, error: "no such task" }
        : { subtype: "success", request_id: requestId, response },
  });
};
/** The subagent ends: Claude's `task_updated` and its notification, as for a backgrounded task. */
const taskNotification = (status = "completed") => {
  emit({ type: "system", subtype: "task_updated", task_id: "ag1", patch: { status } });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: "ag1",
    tool_use_id: "toolu_agent",
    status,
    summary: "Explore finished",
  });
};
/** Claude wakes on the notification, reports the subagent's result and ends that query. */
const wake = () => {
  reply("The subagent finished");
  result();
};
const agentCard = (events: HarnessEvent[]) =>
  events.filter(
    (event) =>
      (event.type === "tool.started" || event.type === "tool.updated") &&
      event.callId === "toolu_agent",
  );
const cardStatus = (events: HarnessEvent[]) =>
  (agentCard(events).at(-1) as { status: string }).status;
const order = () => parse().map((m) => (m.type === "user" ? "user" : (m.request as any)?.subtype));

const droppedNotices = (events: HarnessEvent[]) =>
  events.filter(
    (event) => event.type === "status" && /was not read|did not read/i.test(event.text ?? ""),
  );

describe("a steer Claude drops unread", () => {
  it.each(["cancelled", "discarded", "refused"])(
    "ends the turn instead of hanging when the CLI reports %s after the result",
    async (state) => {
      const { events, turn } = await startTurn();
      lifecycle(primary(), "started");
      await steer("never read");
      const uuid = users().at(-1)!.uuid as string;
      lifecycle(uuid, "queued");
      result(); // the query ends with the steer still unstarted: the turn stays open
      lifecycle(primary(), "completed");
      const flag = settledFlag(turn);
      await new Promise((r) => setTimeout(r, 20));
      expect(flag.settled).toBe(false);
      lifecycle(uuid, state);
      await turn; // before the fix nothing looked at the turn again, and it never ended
      expect(droppedNotices(events)).toHaveLength(1);
      // Nothing was written again, and nothing was stopped.
      expect(users().filter((m) => m.uuid === uuid)).toHaveLength(1);
      expect(controlSubtypes().filter((subtype) => STOPPING.includes(subtype ?? ""))).toEqual([]);
    },
  );

  it("tells the owner when the CLI drops it before the result, and the turn ends with its result", async () => {
    const { events, turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("never read");
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "queued");
    lifecycle(uuid, "discarded");
    expect(droppedNotices(events)).toHaveLength(1);
    result();
    await turn;
  });

  it("stays quiet for a steer that was read, however it ends", async () => {
    const { events, turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("read me");
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "queued");
    lifecycle(uuid, "started");
    lifecycle(uuid, "cancelled"); // interrupted after it was read: not an unread drop
    result();
    await turn;
    expect(droppedNotices(events)).toHaveLength(0);
  });

  it("never reports a drop that Stop caused", async () => {
    const { events, turn } = await startTurn();
    lifecycle(primary(), "started");
    await steer("after stop");
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "queued");
    await cancelClaudeTurn("s1");
    await turn;
    result();
    lifecycle(primary(), "cancelled");
    lifecycle(uuid, "cancelled");
    expect(droppedNotices(events)).toHaveLength(0);
    // It stays with its owner: nothing here writes it again.
    expect(users().filter((m) => m.uuid === uuid)).toHaveLength(1);
  });
});

describe("a Claude steer moves foreground subagents to the background", () => {
  async function withSubagent(patch: Record<string, unknown> = {}) {
    // Tests answer the request themselves, so the wait must outlast their polling.
    moveLimit.ms = 2_000;
    const started = await startTurn();
    lifecycle(primary(), "started");
    agentCall();
    taskStarted(patch);
    return started;
  }

  it("asks for the move first, then writes the steer once the CLI answers", async () => {
    const { turn } = await withSubagent();
    const written = steer("also this");
    await waitFor(() => moves().length === 1, "background_tasks request");
    expect(moves()[0].request).toEqual({ subtype: "background_tasks", tool_use_id: "toolu_agent" });
    // The steer is not written while the CLI has not answered.
    expect(users()).toHaveLength(1);
    moveResponse(0, { backgrounded: true });
    await written;
    expect(order().slice(-2)).toEqual(["background_tasks", "user"]);
    expect(users().at(-1)).toMatchObject({ priority: "next" });
    lifecycle(users().at(-1)!.uuid as string, "started");
    result();
    taskNotification();
    wake();
    await turn;
  });

  it("keeps the subagent running and its card open, and the turn open for its result", async () => {
    const { events, turn } = await withSubagent();
    const written = steer("also this");
    await waitFor(() => moves().length === 1, "background_tasks request");
    // The CLI answers the Agent call at once with a launch notice, before it answers the request.
    agentResult("Agent is running in the background");
    expect(cardStatus(events)).toBe("in_progress");
    moveResponse(0, { backgrounded: true });
    await written;
    const uuid = users().at(-1)!.uuid as string;
    lifecycle(uuid, "started");
    result();
    lifecycle(uuid, "completed");
    const state = settledFlag(turn);
    await new Promise((r) => setTimeout(r, 30));
    // The subagent still runs: its card is open, nothing stopped it, the turn waits for it.
    expect(cardStatus(events)).toBe("in_progress");
    expect(state.settled).toBe(false);
    expect(controlSubtypes().filter((subtype) => STOPPING.includes(subtype ?? ""))).toEqual([]);
    taskNotification("completed");
    wake();
    await turn;
    expect(cardStatus(events)).toBe("completed");
  });

  it("answers the request even when the launch notice comes after the response", async () => {
    const { events, turn } = await withSubagent();
    const written = steer("also this");
    await waitFor(() => moves().length === 1, "background_tasks request");
    moveResponse(0, { backgrounded: true });
    await written;
    agentResult("Agent is running in the background");
    expect(cardStatus(events)).toBe("in_progress");
    lifecycle(users().at(-1)!.uuid as string, "started");
    result();
    taskNotification("completed");
    wake();
    await turn;
  });

  it.each([
    ["a foreground command", () => agentCall("toolu_fg")],
    ["a nested subagent", () => undefined],
    ["a subagent already in the background", () => undefined],
    ["a background command", () => undefined],
  ])("never moves %s", async (name) => {
    const { turn } = await startTurn();
    lifecycle(primary(), "started");
    if (name === "a foreground command")
      emit({
        type: "assistant",
        session_id: "sess_1",
        message: {
          content: [
            { type: "tool_use", id: "toolu_fg", name: "Bash", input: { command: "sleep 9" } },
          ],
        },
      });
    if (name === "a nested subagent") {
      agentCall();
      taskStarted({ spawn_depth: 2 });
    }
    if (name === "a subagent already in the background") {
      agentCall();
      taskStarted({ is_backgrounded: true });
    }
    if (name === "a background command") {
      emit({
        type: "system",
        subtype: "task_started",
        task_id: "bg1",
        tool_use_id: "toolu_bg",
        description: "Wait",
        task_type: "local_bash",
      });
    }
    await steer("also this");
    expect(moves()).toHaveLength(0);
    await cancelClaudeTurn("s1");
    await turn;
  });

  it("moves a task once, even when two steers arrive", async () => {
    const { turn } = await withSubagent();
    const first = steer("one");
    await waitFor(() => moves().length === 1, "background_tasks request");
    moveResponse(0, { backgrounded: true });
    await first;
    // The task's is_backgrounded patch arrives; a later steer finds nothing to move.
    emit({
      type: "system",
      subtype: "task_updated",
      task_id: "ag1",
      patch: { is_backgrounded: true },
    });
    await steer("two");
    expect(moves()).toHaveLength(1);
    await cancelClaudeTurn("s1");
    await turn;
  });

  it("writes the steer after the limit when the CLI never answers, and the task stays foreground", async () => {
    const { events, turn } = await withSubagent();
    moveLimit.ms = 40;
    await steer("also this");
    expect(moves()).toHaveLength(1);
    expect(order().slice(-2)).toEqual(["background_tasks", "user"]);
    // Nobody answered: the subagent's own report is its real result and closes its card.
    agentResult("Found the auth module");
    expect(cardStatus(events)).toBe("completed");
    lifecycle(users().at(-1)!.uuid as string, "started");
    result();
    await turn;
  });

  it.each([["error"], [{ backgrounded: false }]] as const)(
    "writes the steer when the request fails (%j) and settles a result that came meanwhile",
    async (answer) => {
      const { events, turn } = await withSubagent();
      const written = steer("also this");
      await waitFor(() => moves().length === 1, "background_tasks request");
      agentResult("Found the auth module"); // finished while the request was out
      expect(cardStatus(events)).toBe("in_progress");
      moveResponse(0, answer as never);
      await written;
      expect(cardStatus(events)).toBe("completed");
      expect(users().at(-1)).toMatchObject({ priority: "next" });
      lifecycle(users().at(-1)!.uuid as string, "started");
      result();
      await turn;
    },
  );

  it("lets Stop win during the wait: nothing is written after it, and Stop still interrupts", async () => {
    moveLimit.ms = 5_000;
    const { turn } = await withSubagent();
    const usersBefore = users().length;
    const written = steer("also this");
    const refused = expect(written).rejects.toBeInstanceOf(TurnNotReadyError);
    await waitFor(() => moves().length === 1, "background_tasks request");
    const stopping = cancelClaudeTurn("s1");
    await stopping;
    await refused;
    await turn;
    moveResponse(0, { backgrounded: true }); // a late answer changes nothing
    await new Promise((r) => setTimeout(r, 20));
    expect(users()).toHaveLength(usersBefore);
    expect(moves()).toHaveLength(1);
    expect(controlSubtypes()).toContain("interrupt");
  });
});
