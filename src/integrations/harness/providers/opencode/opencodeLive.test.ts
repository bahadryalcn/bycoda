import { processConstructions } from "../processConstruction.testSupport";
import { retireProviderProcess } from "../../core/providerRetirement";
import {
  nativeOutputFrame,
  captureNativeOutputEvent,
  getNativeOutputEventOrigin,
} from "../../core/nativeOutputDelivery.testSupport";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type RuntimeMode } from "../../../../features/sessions/model/session";
import { applyHarnessEvent } from "../../core/apply";
import type { HostRunHandle } from "../../core/hostRun";
import type { HostHarnessHttpSource, HarnessHttpInput } from "../../core/child";
import type { ConversationToolsBridge } from "../../core/conversationToolsBridge";

const bridge = vi.hoisted(() => vi.fn<() => Promise<ConversationToolsBridge | null>>());
const acpSend = vi.hoisted(() => vi.fn());
/** The Host's `harness_hub_tool_scope` answer; no other provider command reaches it here. */
const providerCommand = vi.hoisted(() =>
  vi.fn(async (_command: string, _args: Record<string, unknown>): Promise<unknown> => undefined),
);
vi.mock("../../core/conversationToolsBridge", async (read) => ({
  ...(await read<typeof import("../../core/conversationToolsBridge")>()),
  conversationToolsBridge: bridge,
}));
vi.mock("../generic-acp/genericAcpAdapter", async (read) => ({
  ...(await read<typeof import("../generic-acp/genericAcpAdapter")>()),
  sendGenericAcpTurn: acpSend,
}));

let onStdout: ((line: string) => void) | undefined;
let onChildExit: ((code: number | null) => void) | undefined;
let onSseEvent: ((event: Record<string, unknown>) => void) | undefined;
let onSseEnd: ((error?: string) => void) | undefined;
let sessionMessages: unknown[] = [];
let openCodeVersion = "opencode 1.14.19";
/** v2 inbox ids handed out, in order, by the prompt and compact routes. */
let admittedIds: Record<string, string[]> = {};
/** Runs before an admission response returns, as a fast server would. */
let onAdmit: ((path: string, id: string | undefined) => void) | undefined;
let v2SessionDirectory = "/repo";
let v2ForkDirectory: string | undefined;
let v2MoveApplies = true;
let v2ForkFailure: { status: number; body: string } | undefined;
let archiveTime: number | undefined;
let archiveApplies = true;
const spawnChild = vi.fn(async () => {
  onStdout?.("opencode server listening on http://127.0.0.1:4096");
});
const killChild = vi.fn(async () => undefined);
const closeHarnessSse = vi.fn(async (_id: string) => undefined);
const harnessHttp = vi.fn(
  async (input: {
    url: string;
    method: string;
    body?: string;
  }): Promise<{ status: number; body: string }> => {
    const url = new URL(input.url);
    if (input.method === "POST" && url.pathname === "/api/session/session_1/generate") {
      return { status: 200, body: JSON.stringify({ data: { text: "answer" } }) };
    }
    // v2 reports a session's folder only under `location`.
    const v2Session = (id: string, directory: string) => ({
      status: 200,
      body: JSON.stringify({
        data: { id, location: { directory }, time: { archived: archiveTime } },
      }),
    });
    if (input.method === "POST" && url.pathname === "/api/session") {
      return v2Session("session_1", url.searchParams.get("directory") ?? "");
    }
    if (input.method === "GET" && url.pathname === "/api/session/session_1") {
      return v2Session("session_1", v2SessionDirectory);
    }
    if (input.method === "PATCH" && /^\/(?:api\/)?session\/session_1$/.test(url.pathname)) {
      const body = JSON.parse(input.body ?? "{}") as {
        archived?: boolean;
        time?: { archived?: number };
      };
      if (archiveApplies) archiveTime = (body.archived ? 1 : body.time?.archived) ?? archiveTime;
      return { status: 204, body: "" };
    }
    if (input.method === "POST" && url.pathname === "/api/session/session_1/fork") {
      if (v2ForkFailure) return v2ForkFailure;
      v2ForkDirectory = v2SessionDirectory;
      return v2Session("session_fork", v2ForkDirectory);
    }
    if (input.method === "POST" && url.pathname === "/api/session/session_fork/move") {
      if (v2MoveApplies) {
        v2ForkDirectory = (JSON.parse(input.body ?? "{}") as { directory: string }).directory;
      }
      return { status: 204, body: "" };
    }
    if (input.method === "GET" && url.pathname === "/api/session/session_fork") {
      return v2Session("session_fork", v2ForkDirectory ?? "");
    }
    if (input.method === "GET" && /^\/api\/session\/[^/]+\/message$/.test(url.pathname)) {
      return { status: 200, body: JSON.stringify({ data: [] }) };
    }
    if (
      (input.method === "POST" && url.pathname === "/session") ||
      (input.method === "GET" && url.pathname === "/session/session_1")
    ) {
      return {
        status: 200,
        body: JSON.stringify({
          id: "session_1",
          directory: "/repo",
          time: { archived: archiveTime },
        }),
      };
    }
    if (input.method === "GET" && url.pathname === "/session/session_1/message") {
      return { status: 200, body: JSON.stringify(sessionMessages) };
    }
    const admitted = input.method === "POST" ? admittedIds[url.pathname]?.shift() : undefined;
    if (
      input.method === "POST" &&
      /^\/api\/session\/[^/]+\/(?:prompt|compact)$/.test(url.pathname)
    ) {
      onAdmit?.(url.pathname, admitted);
    }
    if (admitted) {
      return { status: 200, body: JSON.stringify({ data: { id: admitted } }) };
    }
    return { status: 204, body: "" };
  },
);
type FixtureHostRun = { normal: HostRunHandle; normalOpen: boolean; control: boolean };
const hostRuns = new WeakMap<HostRunHandle, FixtureHostRun>();
const strictHttp: Array<{
  run: HostRunHandle;
  source: HostHarnessHttpSource;
  input: HarnessHttpInput;
}> = [];
let currentHttpOwner: HostRunHandle | undefined;
const captureHostHarnessHttp = vi.fn((run: HostRunHandle, source: HostHarnessHttpSource) => {
  const original = Object.freeze({ ...source });
  return async (input: HarnessHttpInput) => {
    const state = hostRuns.get(run);
    if (!state || original.baseUrl !== "http://127.0.0.1:4096" || original.directory !== "/repo")
      throw new Error("Unknown original fixture HTTP source");
    if (state.control) {
      if (!original.providerSessionId || currentHttpOwner !== state.normal)
        throw new Error("Original fixture cleanup source replaced");
      if (!/\/(?:abort|interrupt)$/.test(new URL(input.url).pathname) && input.method !== "DELETE")
        throw new Error("Fixture control view is cleanup only");
    } else {
      if (!state.normalOpen) throw new Error("Original fixture normal run is closed");
      currentHttpOwner = state.normal;
    }
    strictHttp.push({ run, source: original, input });
    return harnessHttp(input);
  };
});
function fixtureHostPair() {
  const hostRun = Object.freeze({}) as HostRunHandle;
  const hostControlRun = Object.freeze({}) as HostRunHandle;
  const normal: FixtureHostRun = { normal: hostRun, normalOpen: true, control: false };
  hostRuns.set(hostRun, normal);
  hostRuns.set(hostControlRun, { normal: hostRun, normalOpen: true, control: true });
  return {
    context: { operation: {}, hostRun, hostControlRun },
    closeNormal: () => {
      normal.normalOpen = false;
    },
  };
}

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () =>
  processConstructions.mock({
    closeHarnessSse,
    execChild: async (_command: string, args: string[]) =>
      args[0] !== "service"
        ? openCodeVersion
        : args[1] === "get"
          ? "secret"
          : "http://127.0.0.1:4096",
    harnessHttp,
    captureHostHarnessHttp,
    invokeProviderCommand: providerCommand,
    killChild,
    openHarnessSse: async () => undefined,
    resolveOpenCodeBinary: async () => ({ path: "/fake/opencode" }),
    spawnChild,
    unwatchChild: () => undefined,
    watchChild: (
      _id: string,
      stdout: (line: string) => void,
      exit: (code: number | null) => void,
    ) => {
      onStdout = stdout;
      onChildExit = exit;
    },
    watchSse: (_id: string, event: (data: string) => void, end?: (error?: string) => void) => {
      onSseEvent = (value) => event(JSON.stringify(value));
      onSseEnd = end;
    },
  }),
);

const {
  __openCodeTestReset,
  bindOpenCodeSession,
  cancelOpenCodeTurn,
  compactOpenCodeContext,
  __openCodeTestCacheSizes,
  respondOpenCodeApproval,
  respondOpenCodeQuestion,
  rewindOpenCodeLastTurn,
  sendOpenCodeTurn,
  steerOpenCodeTurn,
  stopOpenCodeSession,
} = await import("./opencode");
import type { HarnessEvent } from "../../core/types";

const waitFor = async (predicate: () => boolean, label: string) => {
  for (let index = 0; index < 200; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};

function turn(
  events: HarnessEvent[],
  options: {
    runtimeMode?: RuntimeMode;
    onAccepted?: () => void;
    archiveDelegateHistory?: boolean;
  } = {},
) {
  return sendOpenCodeTurn({
    sessionId: "opencode-live",
    cwd: "/repo",
    model: "opencode:openrouter/anthropic/claude-sonnet-4.6",
    runtimeMode: options.runtimeMode ?? "supervised",
    archiveDelegateHistory: options.archiveDelegateHistory,
    text: "delegate the investigation",
    attachments: [],
    onAccepted: options.onAccepted,
    onEvent: (event) => {
      captureNativeOutputEvent("opencode-live", event);
      events.push(event);
    },
  });
}

async function startTurn(events: HarnessEvent[]) {
  const done = turn(events);
  await waitFor(
    () => harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async")),
    "prompt",
  );
  return { done };
}

function sessionCreated(id: string, parentID?: string) {
  onSseEvent?.({
    type: "session.created",
    properties: { sessionID: id, info: { id, parentID, directory: "/repo" } },
  });
}

function askPermission(sessionID: string, id = "permission_child") {
  onSseEvent?.({
    type: "permission.asked",
    properties: {
      id,
      sessionID,
      permission: "external_directory",
      patterns: ["/home/user/*"],
      metadata: { filepath: "/home/user/.gitconfig" },
      tool: { messageID: "message_child", callID: `call_${id}` },
    },
  });
}

function idle(sessionID = "session_1") {
  onSseEvent?.({
    type: "session.status",
    properties: { sessionID, status: { type: "idle" } },
  });
}

beforeEach(() => {
  onStdout = undefined;
  onChildExit = undefined;
  onSseEvent = undefined;
  onSseEnd = undefined;
  sessionMessages = [];
  openCodeVersion = "opencode 1.14.19";
  admittedIds = {};
  onAdmit = undefined;
  v2SessionDirectory = "/repo";
  v2ForkDirectory = undefined;
  v2MoveApplies = true;
  v2ForkFailure = undefined;
  archiveTime = undefined;
  archiveApplies = true;
  spawnChild.mockClear();
  killChild.mockClear();
  closeHarnessSse.mockClear();
  harnessHttp.mockClear();
  captureHostHarnessHttp.mockClear();
  strictHttp.length = 0;
  currentHttpOwner = undefined;
  bridge.mockReset().mockResolvedValue(null);
  acpSend.mockReset().mockResolvedValue(undefined);
  __openCodeTestReset();
});

afterEach(async () => {
  await stopOpenCodeSession("opencode-live");
  __openCodeTestReset();
});

it.each([
  { version: "opencode v2.3.2", route: "/api/session", prompt: "prompt", body: { archived: true } },
  {
    version: "opencode 1.14.19",
    route: "/session",
    prompt: "prompt_async",
    body: { time: { archived: expect.any(Number) } },
  },
])(
  "archives an OpenCode $version delegate before the first prompt",
  async ({ version, route, prompt, body }) => {
    openCodeVersion = version;
    const done = turn([], { archiveDelegateHistory: true });
    void done.catch(() => undefined);
    const requests = () =>
      harnessHttp.mock.calls.map(([request]) => ({
        ...request,
        path: new URL(request.url).pathname,
      }));
    await waitFor(
      () => requests().some(({ path }) => path === `${route}/session_1/${prompt}`),
      "prompt",
    );
    const requestsToSession = requests().filter(({ path }) => path.startsWith(route));
    expect(requestsToSession.slice(0, 3).map(({ method, path }) => [method, path])).toEqual([
      ["POST", route],
      ["PATCH", `${route}/session_1`],
      ["GET", `${route}/session_1`],
    ]);
    expect(JSON.parse(requestsToSession[1].body ?? "{}")).toEqual(body);
    await cancelOpenCodeTurn("opencode-live");
    await done;
  },
);

it("withholds prompts when OpenCode does not confirm the archive", async () => {
  openCodeVersion = "opencode v2.3.2";
  archiveApplies = false;
  const done = turn([], { archiveDelegateHistory: true });
  await expect(done).rejects.toThrow(
    "OpenCode did not confirm that the delegated session was archived",
  );
  expect(harnessHttp.mock.calls.some(([{ url }]) => url.includes("/prompt"))).toBe(false);
  expect(harnessHttp.mock.calls.some(([{ method }]) => method === "DELETE")).toBe(false);
});

it("resumes the exact archived OpenCode delegate without creating or re-archiving a session", async () => {
  openCodeVersion = "opencode v2.3.2";
  archiveTime = 42;
  bindOpenCodeSession("opencode-live", "session_1", "/repo");
  const done = turn([], { archiveDelegateHistory: true });
  void done.catch(() => undefined);
  await waitFor(
    () => harnessHttp.mock.calls.some(([{ url }]) => url.includes("/session_1/prompt")),
    "resumed prompt",
  );
  expect(
    harnessHttp.mock.calls.some(
      ([{ method, url }]) => method === "POST" && new URL(url).pathname === "/api/session",
    ),
  ).toBe(false);
  expect(
    harnessHttp.mock.calls.some(
      ([{ method, body }]) => method === "PATCH" && JSON.parse(body ?? "{}").archived === true,
    ),
  ).toBe(false);
  await cancelOpenCodeTurn("opencode-live");
  await done;
});

it("fails closed before starting or steering an unisolated chat-only session", async () => {
  const input = {
    sessionId: "chat-only",
    cwd: "/scratch",
    model: "opencode:provider/model",
    runtimeMode: "supervised" as const,
    modelSettings: { leanContext: "on" },
    text: "private brief",
    attachments: [],
    onEvent: () => {},
  };
  await expect(sendOpenCodeTurn(input)).rejects.toThrow(
    "OpenCode chat-only history is unavailable",
  );
  await expect(steerOpenCodeTurn(input)).rejects.toThrow(
    "OpenCode chat-only generation cannot be steered",
  );
  await expect(compactOpenCodeContext(input)).rejects.toThrow(
    "does not support provider compaction",
  );
  await expect(rewindOpenCodeLastTurn(input)).rejects.toThrow("does not support provider rewind");
  expect(spawnChild).not.toHaveBeenCalled();
  expect(harnessHttp).not.toHaveBeenCalled();
});

it("uses tool-free v2 generation with Host history for chat-only replies", async () => {
  openCodeVersion = "opencode 2.3.2";
  const events: HarnessEvent[] = [];
  const input = {
    sessionId: "opencode-live",
    cwd: "/scratch",
    model: "opencode:provider/model",
    runtimeMode: "supervised" as const,
    modelSettings: { leanContext: "on" },
    chatOnlyHistory: "User: earlier\nAssistant: first answer",
    text: "follow up",
    attachments: [],
    onEvent: (event: HarnessEvent) => events.push(event),
  };
  await sendOpenCodeTurn(input);
  const calls = harnessHttp.mock.calls.map(([request]) => request);
  const create = calls.find(
    (request) => request.method === "POST" && new URL(request.url).pathname === "/api/session",
  );
  expect(JSON.parse(create?.body ?? "{}").permissions).toEqual([
    { action: "*", resource: "*", effect: "deny" },
  ]);
  const generated = calls.find((request) => new URL(request.url).pathname.endsWith("/generate"));
  expect(JSON.parse(generated?.body ?? "{}").prompt).toContain(
    "Assistant: first answer\n\nCurrent user message:\nfollow up",
  );
  expect(calls.some((request) => new URL(request.url).pathname.endsWith("/prompt"))).toBe(false);
  expect(events).toContainEqual({ type: "message.delta", text: "answer" });
  await sendOpenCodeTurn({ ...input, chatOnlyHistory: "", text: "fresh" });
  const generations = harnessHttp.mock.calls
    .map(([request]) => request)
    .filter((request) => new URL(request.url).pathname.endsWith("/generate"));
  expect(JSON.parse(generations[1].body ?? "{}").prompt).toBe("fresh");
});

it("refuses chat-only generation on OpenCode v1 before creating a session", async () => {
  await expect(
    sendOpenCodeTurn({
      sessionId: "opencode-live",
      cwd: "/scratch",
      model: "opencode:provider/model",
      runtimeMode: "supervised",
      modelSettings: { leanContext: "on" },
      chatOnlyHistory: "",
      text: "brief",
      attachments: [],
      onEvent: () => {},
    }),
  ).rejects.toThrow("requires OpenCode 2");
  expect(spawnChild).not.toHaveBeenCalled();
  expect(harnessHttp).not.toHaveBeenCalled();
});

it("does not deliver a late chat-only result after cancellation", async () => {
  openCodeVersion = "opencode 2.3.2";
  const original = harnessHttp.getMockImplementation()!;
  let settle: ((value: { status: number; body: string }) => void) | undefined;
  harnessHttp.mockImplementation((request) =>
    new URL(request.url).pathname.endsWith("/generate")
      ? new Promise((resolve) => {
          settle = resolve;
        })
      : original(request),
  );
  const events: HarnessEvent[] = [];
  const pending = sendOpenCodeTurn({
    sessionId: "opencode-live",
    cwd: "/scratch",
    model: "opencode:provider/model",
    runtimeMode: "supervised",
    modelSettings: { leanContext: "on" },
    chatOnlyHistory: "",
    text: "brief",
    attachments: [],
    onEvent: (event) => events.push(event),
  });
  await waitFor(() => settle !== undefined, "chat-only generation");
  await cancelOpenCodeTurn("opencode-live");
  settle!({ status: 200, body: JSON.stringify({ data: { text: "late answer" } }) });
  await pending;
  expect(events).not.toContainEqual({ type: "message.delta", text: "late answer" });
  harnessHttp.mockImplementation(original);
});

it("isolates v1 compaction settings and resumes the same conversation on changes and reset", async () => {
  for (const [index, autoCompact] of ["off", "on", "default"].entries()) {
    let accepted = false;
    const turn = sendOpenCodeTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openai/gpt-5",
      runtimeMode: "supervised",
      text: "test",
      attachments: [],
      modelSettings: { autoCompact },
      onEvent: () => undefined,
      onAccepted: () => {
        accepted = true;
      },
    });
    await vi.waitFor(() => expect(accepted).toBe(true));
    expect(spawnChild).toHaveBeenCalledTimes(index + 1);
    const override = (spawnChild.mock.calls.at(-1) as unknown[] | undefined)?.[10];
    expect(override).toBe(autoCompact === "default" ? undefined : autoCompact);
    expect(
      harnessHttp.mock.calls.filter(
        ([input]) => input.method === "POST" && new URL(input.url).pathname === "/session",
      ),
    ).toHaveLength(1);
    idle();
    await turn;
  }
});

it("starts a v1 live server with an OS-assigned port, not a pre-probed one", async () => {
  let accepted = false;
  const turn = sendOpenCodeTurn({
    sessionId: "opencode-live",
    cwd: "/repo",
    model: "opencode:openai/gpt-5",
    runtimeMode: "supervised",
    text: "test",
    attachments: [],
    modelSettings: { autoCompact: "default" },
    onEvent: () => undefined,
    onAccepted: () => {
      accepted = true;
    },
  });
  await vi.waitFor(() => expect(accepted).toBe(true));
  expect((spawnChild.mock.calls.at(-1) as unknown[] | undefined)?.[2]).toEqual([
    "serve",
    "--hostname=127.0.0.1",
    "--port=0",
  ]);
  idle();
  await turn;
});

it("refuses a stale v1 compaction override on a shared v2 service", async () => {
  openCodeVersion = "opencode v2.0.15";
  await expect(
    sendOpenCodeTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openai/gpt-5",
      runtimeMode: "supervised",
      text: "test",
      attachments: [],
      modelSettings: { autoCompact: "off" },
      onEvent: () => undefined,
    }),
  ).rejects.toThrow("does not support session auto-compaction settings");
  expect(spawnChild).not.toHaveBeenCalled();
});

it.each(["v1", "v2"] as const)(
  "keeps %s main HTTP views original and permits captured control after normal close",
  async (generation) => {
    // Actual provider/client and source guards; only process/HTTP endpoints are
    // controlled fixtures. This is not Host authority or SSE attribution proof.
    if (generation === "v2") openCodeVersion = "opencode v2.0.15";
    const a = fixtureHostPair();
    const b = fixtureHostPair();
    const eventsA: HarnessEvent[] = [];
    const eventsB: HarnessEvent[] = [];
    const base = {
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openai/gpt-5",
      runtimeMode: "supervised" as const,
      attachments: [],
    };
    let acceptedA = false;
    const first = sendOpenCodeTurn({
      ...base,
      text: "original A",
      operationContext: a.context,
      onAccepted: () => {
        acceptedA = true;
      },
      onEvent: (event) => eventsA.push(event),
    });
    await waitFor(() => acceptedA, "A admission response applied");
    expect(
      strictHttp.some(
        (request) =>
          request.run === a.context.hostRun &&
          new URL(request.input.url).pathname ===
            (generation === "v2" ? "/api/session" : "/session"),
      ),
    ).toBe(true);
    if (generation === "v2")
      onSseEvent?.({ type: "session.idle", data: { sessionID: "session_1" } });
    else idle();
    await first;
    a.closeNormal();
    let acceptedB = false;
    const second = sendOpenCodeTurn({
      ...base,
      runtimeMode: "full-access",
      text: "fresh B",
      operationContext: b.context,
      onAccepted: () => {
        acceptedB = true;
      },
      onEvent: (event) => eventsB.push(event),
    });
    await waitFor(() => acceptedB, "B admission response applied");
    expect(strictHttp.filter((request) => request.input.method === "PATCH").at(-1)?.run).toBe(
      b.context.hostRun,
    );
    const beforeLate = harnessHttp.mock.calls.length;
    await expect(
      steerOpenCodeTurn({ ...base, text: "late A", operationContext: a.context }),
    ).rejects.toThrow("The previous turn has finished");
    expect(harnessHttp.mock.calls).toHaveLength(beforeLate);
    await steerOpenCodeTurn({ ...base, text: "B steer", operationContext: b.context });
    expect(strictHttp.at(-1)?.run).toBe(b.context.hostRun);
    b.closeNormal();
    await stopOpenCodeSession("opencode-live", b.context);
    await second;
    expect(strictHttp.at(-1)?.run).toBe(b.context.hostControlRun);
    expect(strictHttp.at(-1)?.source.providerSessionId).toBe("session_1");
    expect(new URL(strictHttp.at(-1)!.input.url).pathname).toBe(
      generation === "v2" ? "/api/session/session_1/interrupt" : "/session/session_1/abort",
    );
    expect(strictHttp).toHaveLength(harnessHttp.mock.calls.length);
    expect(spawnChild).toHaveBeenCalledTimes(generation === "v2" ? 0 : 1);
  },
);

it.each(["idle", "active-descendant", "late-unknown"] as const)(
  "only omits Host SDK abort for proven idle original wire (%s)",
  async (state) => {
    const pair = fixtureHostPair();
    const events: HarnessEvent[] = [];
    let accepted = false;
    const done = sendOpenCodeTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openai/gpt-5",
      runtimeMode: "supervised",
      text: "original",
      attachments: [],
      operationContext: pair.context,
      onAccepted: () => {
        accepted = true;
      },
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => accepted, "original admission applied");
    if (state === "active-descendant") {
      sessionCreated("active-child", "session_1");
      await waitFor(
        () => (__openCodeTestCacheSizes("opencode-live")?.ancestry ?? 0) > 0,
        "observed active descendant",
      );
    }
    idle();
    await done;
    pair.closeNormal();
    if (state === "late-unknown") {
      onSseEvent?.({
        type: "message.updated",
        properties: {
          info: {
            id: "late-message",
            sessionID: "session_1",
            role: "assistant",
          },
        },
      });
      await waitFor(
        () => (__openCodeTestCacheSizes("opencode-live")?.roles ?? 0) > 0,
        "new input invalidates root idle observation",
      );
    }
    if (state === "idle") hostRuns.delete(pair.context.hostControlRun);
    const aborts = () =>
      strictHttp.filter((request) => new URL(request.input.url).pathname.endsWith("/abort"));
    expect(aborts()).toHaveLength(0);
    await stopOpenCodeSession("opencode-live");
    expect(aborts()).toHaveLength(state === "idle" ? 0 : 1);
    if (state !== "idle") expect(aborts()[0].run).toBe(pair.context.hostControlRun);
    expect(closeHarnessSse).toHaveBeenCalledWith("opencode-live");
    expect(killChild).toHaveBeenCalledTimes(1);
  },
);

it("preserves provider approval occurrences across real Live replacements and reused UI IDs", async () => {
  let previous: Extract<HarnessEvent, { type: "approval.requested" }> | undefined;
  for (let generation = 0; generation < 2; generation++) {
    harnessHttp.mockClear();
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    askPermission("session_1", "reused-permission");
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "permission request",
    );
    const asked = events.find(
      (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    )!;
    const replies = () =>
      harnessHttp.mock.calls.filter(([input]) => input.url.includes("/permission/"));
    respondOpenCodeApproval("opencode-live", asked.requestId, "allow");
    if (previous) {
      expect(asked.requestId).toBe(previous.requestId);
      expect(asked.occurrenceId).not.toBe(previous.occurrenceId);
      respondOpenCodeApproval("opencode-live", asked.requestId, "allow", previous.occurrenceId);
    }
    await Promise.resolve();
    expect(replies()).toHaveLength(0);
    respondOpenCodeApproval("opencode-live", asked.requestId, "deny", asked.occurrenceId);
    await waitFor(() => replies().length === 1, "matching original permission");
    expect(events).toContainEqual({
      type: "approval.resolved",
      requestId: asked.requestId,
      occurrenceId: asked.occurrenceId,
      decision: "deny",
    });
    respondOpenCodeApproval("opencode-live", asked.requestId, "allow", asked.occurrenceId);
    await Promise.resolve();
    expect(replies()).toHaveLength(1);
    previous = asked;
    idle();
    await done;
    await stopOpenCodeSession("opencode-live");
    __openCodeTestReset();
  }
});

it("reports when OpenCode accepts a turn", async () => {
  const events: HarnessEvent[] = [];
  const onAccepted = vi.fn();
  const done = turn(events, { onAccepted });

  await waitFor(() => onAccepted.mock.calls.length === 1, "turn acceptance");
  idle();
  await done;
  expect(onAccepted).toHaveBeenCalledOnce();
});

it("ends a 1.x turn on session.status, not the deprecated session.idle", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  let finished = false;
  void done.then(() => (finished = true));
  onSseEvent?.({ type: "session.idle", properties: { sessionID: "session_1" } });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(finished).toBe(false);
  idle();
  await done;
  expect(events).toContainEqual({ type: "message.completed" });
});

it("uses the v2 API and completes from a v2 event envelope", async () => {
  openCodeVersion = "opencode v2.0.15";
  const events: HarnessEvent[] = [];
  const done = turn(events);
  await waitFor(
    () =>
      harnessHttp.mock.calls.some(
        ([input]) => new URL(input.url).pathname === "/api/session/session_1/prompt",
      ),
    "v2 prompt",
  );
  expect(harnessHttp.mock.calls.map(([input]) => new URL(input.url).pathname)).toEqual(
    expect.arrayContaining([
      "/api/session",
      "/api/session/session_1/model",
      "/api/session/session_1/agent",
      "/api/session/session_1/prompt",
    ]),
  );
  expect(spawnChild).not.toHaveBeenCalled();
  expect(processConstructions.created).toEqual([]);
  onSseEvent?.({
    id: "evt_idle",
    type: "session.idle",
    data: { sessionID: "session_1" },
  });
  await done;
  expect(events).toContainEqual({ type: "message.completed" });
});

it("renders a v2 turn streamed as session step, text, reasoning, and tool events", async () => {
  openCodeVersion = "opencode v2.0.15";
  const events: HarnessEvent[] = [];
  const done = turn(events);
  await waitFor(
    () =>
      harnessHttp.mock.calls.some(
        ([input]) => new URL(input.url).pathname === "/api/session/session_1/prompt",
      ),
    "v2 prompt",
  );
  const sessionID = "session_1";
  const model = { id: "mimo-v2.6-flash-free", providerID: "opencode" };
  const send = (type: string, data: Record<string, unknown>) =>
    onSseEvent?.({ id: `evt_${type}`, type, data: { sessionID, ...data } });

  send("session.execution.started", {});
  send("session.step.started", { agent: "build", model, assistantMessageID: "msg_a" });
  send("session.reasoning.started", { assistantMessageID: "msg_a", ordinal: 0 });
  send("session.reasoning.delta", { assistantMessageID: "msg_a", ordinal: 0, delta: "Plan it." });
  send("session.tool.input.started", { assistantMessageID: "msg_a", id: "call_1", name: "shell" });
  send("session.reasoning.ended", { assistantMessageID: "msg_a", ordinal: 0, text: "Plan it." });
  send("session.tool.called", {
    assistantMessageID: "msg_a",
    id: "call_1",
    input: { command: "echo BYCODA_TOOL_TEST" },
  });
  send("session.tool.success", {
    assistantMessageID: "msg_a",
    id: "call_1",
    content: [{ type: "text", text: "BYCODA_TOOL_TEST\n" }],
    metadata: { status: "completed", exit: 0 },
  });
  send("session.step.ended", {
    assistantMessageID: "msg_a",
    finish: "tool-calls",
    tokens: { input: 100, output: 5, reasoning: 2, cache: { read: 50, write: 0 } },
  });
  send("session.step.started", { agent: "build", model, assistantMessageID: "msg_b" });
  send("session.text.started", { assistantMessageID: "msg_b", ordinal: 0 });
  send("session.text.delta", { assistantMessageID: "msg_b", ordinal: 0, delta: "DO" });
  send("session.text.delta", { assistantMessageID: "msg_b", ordinal: 0, delta: "NE" });
  send("session.text.ended", { assistantMessageID: "msg_b", ordinal: 0, text: "DONE" });
  send("session.step.ended", { assistantMessageID: "msg_b", finish: "stop" });
  send("session.execution.succeeded", {});
  await done;

  const text = events
    .filter((event) => event.type === "message.delta")
    .map((event) => (event as { text: string }).text)
    .join("");
  expect(text).toBe("DONE");
  expect(events).toContainEqual({ type: "reasoning.delta", text: "Plan it." });
  expect(events).toContainEqual(
    expect.objectContaining({ type: "tool.started", callId: "call_1", kind: "shell" }),
  );
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "tool.updated",
      callId: "call_1",
      status: "completed",
      detail: "BYCODA_TOOL_TEST\n",
    }),
  );
  expect(events).toContainEqual(expect.objectContaining({ type: "context" }));
  expect(events).toContainEqual({ type: "message.completed" });
});

it("surfaces a failed v2 execution as a session error", async () => {
  openCodeVersion = "opencode v2.0.15";
  const events: HarnessEvent[] = [];
  const done = turn(events);
  await waitFor(
    () =>
      harnessHttp.mock.calls.some(
        ([input]) => new URL(input.url).pathname === "/api/session/session_1/prompt",
      ),
    "v2 prompt",
  );
  onSseEvent?.({
    type: "session.execution.failed",
    data: { sessionID: "session_1", error: { type: "provider", message: "Rate limited" } },
  });
  await done.catch(() => undefined);
  expect(events).toContainEqual({ type: "session.error", message: "Rate limited" });
});

describe("OpenCode 2.x resumed session folders", () => {
  const paths = () =>
    harnessHttp.mock.calls.map(([input]) => `${input.method} ${new URL(input.url).pathname}`);
  const resumeTurn = async (events: HarnessEvent[] = []) => {
    bindOpenCodeSession("opencode-live", "session_1", "/repo");
    const done = turn(events);
    await waitFor(
      () =>
        paths().some((path) => path.endsWith("/prompt")) ||
        events.some((e) => e.type === "session.error"),
      "prompt",
    );
    onSseEvent?.({
      type: "session.execution.succeeded",
      data: {
        sessionID: paths().some((p) => p.includes("session_fork/prompt"))
          ? "session_fork"
          : "session_1",
      },
    });
    return done;
  };

  beforeEach(() => {
    openCodeVersion = "opencode v2.0.19";
  });

  it("adopts a session that already works in the current folder", async () => {
    v2SessionDirectory = "/repo/";
    await resumeTurn();
    expect(paths()).toContain("POST /api/session/session_1/prompt");
    expect(paths().some((path) => path.includes("/fork"))).toBe(false);
  });

  it("forks a session from another folder and moves the fork here", async () => {
    v2SessionDirectory = "/repo-old-worktree";
    const events: HarnessEvent[] = [];
    await resumeTurn(events);
    const move = harnessHttp.mock.calls.find(
      ([input]) => new URL(input.url).pathname === "/api/session/session_fork/move",
    );
    expect(JSON.parse(move?.[0].body ?? "{}")).toMatchObject({ directory: "/repo" });
    expect(paths()).toContain("POST /api/session/session_fork/prompt");
    expect(paths()).not.toContain("POST /api/session/session_1/move");
    expect(paths()).not.toContain("POST /api/session/session_1/prompt");
    expect(events).toContainEqual({
      type: "session.providerBound",
      providerSessionId: "session_fork",
    });
  });

  it("deletes the fork and fails when the move does not take effect", async () => {
    v2SessionDirectory = "/repo-old-worktree";
    v2MoveApplies = false;
    bindOpenCodeSession("opencode-live", "session_1", "/repo");
    await expect(turn([])).rejects.toThrow("did not move the forked session");
    expect(paths()).toContain("DELETE /api/session/session_fork");
    expect(paths().some((path) => path.endsWith("/prompt"))).toBe(false);
  });

  it("starts a new session when the other folder's session has no history", async () => {
    v2SessionDirectory = "/repo-old-worktree";
    v2ForkFailure = {
      status: 400,
      body: JSON.stringify({
        _tag: "InvalidRequestError",
        message: "Cannot fork empty session: session_1",
        kind: "empty_session",
      }),
    };
    await resumeTurn();
    const create = harnessHttp.mock.calls.find(
      ([input]) => input.method === "POST" && new URL(input.url).pathname === "/api/session",
    );
    expect(JSON.parse(create?.[0].body ?? "{}")).toMatchObject({
      location: { directory: "/repo" },
    });
  });
});

describe("OpenCode 2.x completion correlation", () => {
  const PROMPT = "/api/session/session_1/prompt";
  const COMPACT = "/api/session/session_1/compact";
  const v2 = (type: string, data: Record<string, unknown> = {}) =>
    onSseEvent?.({ id: `evt_${type}`, type, data: { sessionID: "session_1", ...data } });
  const calls = (path: string) =>
    harnessHttp.mock.calls.filter(([input]) => new URL(input.url).pathname === path).length;
  const settled = (promise: Promise<unknown>) => {
    let done = false;
    promise.then(
      () => (done = true),
      () => (done = true),
    );
    return () => done;
  };
  const drain = () => new Promise((resolve) => setTimeout(resolve, 20));
  const replyText = (events: HarnessEvent[]) =>
    events
      .filter((event) => event.type === "message.delta")
      .map((event) => (event as { text: string }).text)
      .join("");
  const compact = (events: HarnessEvent[]) =>
    compactOpenCodeContext({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openrouter/anthropic/claude-sonnet-4.6",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });

  beforeEach(() => {
    openCodeVersion = "opencode v2.0.19";
  });

  it("moves a shared v2 conversation to private ACP when a grant appears and requires the original session", async () => {
    admittedIds[PROMPT] = ["msg_first"];
    const first = turn([]);
    await waitFor(() => calls(PROMPT) === 1, "first prompt");
    await drain();
    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_first" });
    v2("session.execution.succeeded");
    await first;
    bridge.mockResolvedValue({ command: "fixture-host", args: [] });
    acpSend.mockRejectedValueOnce(new Error("Fixture resume failed."));
    await expect(turn([])).rejects.toThrow("Fixture resume failed.");
    await turn([]);
    expect(acpSend).toHaveBeenCalledTimes(2);
    for (const [input, program] of acpSend.mock.calls) {
      expect(input.requiredProviderSessionId).toBe("session_1");
      expect(program.args).toEqual(["acp"]);
    }
    expect(calls(PROMPT)).toBe(1);
    expect(closeHarnessSse).toHaveBeenCalledWith("opencode-live");
  });

  it("does not let a stopped run's late interrupt finish the next turn", async () => {
    admittedIds[PROMPT] = ["msg_first", "msg_second"];
    const first = turn([]);
    await waitFor(() => calls(PROMPT) === 1, "first prompt");
    await drain();
    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_first" });
    await cancelOpenCodeTurn("opencode-live");
    await first;

    // The interrupt response returns before its event; the event lands while
    // the next prompt is being admitted.
    onAdmit = (_path, id) => {
      if (id === "msg_second") v2("session.execution.interrupted", { reason: "user" });
    };
    const events: HarnessEvent[] = [];
    const second = turn(events);
    const secondDone = settled(second);
    await waitFor(() => calls(PROMPT) === 2, "second prompt");
    await drain();
    v2("session.execution.interrupted", { reason: "user" });
    await drain();
    expect(secondDone()).toBe(false);
    expect(events).not.toContainEqual({ type: "message.completed" });

    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_second" });
    v2("session.text.delta", { assistantMessageID: "msg_reply", delta: "SECOND_DONE" });
    v2("session.execution.succeeded");
    await second;
    expect(replyText(events)).toBe("SECOND_DONE");
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("finishes a run that completed before its admission response", async () => {
    admittedIds[PROMPT] = ["msg_fast"];
    onAdmit = (_path, id) => {
      v2("session.execution.started");
      v2("session.inbox.delivered", { inboxID: id });
      v2("session.text.delta", { assistantMessageID: "msg_reply", delta: "FAST" });
      v2("session.execution.succeeded");
    };
    const events: HarnessEvent[] = [];
    await turn(events);
    expect(replyText(events)).toBe("FAST");
    expect(events).toContainEqual({ type: "message.completed" });
  });

  describe.each(["with an inbox id", "without an inbox id"])("early completion %s", (admission) => {
    it.each(["succeeded", "failed", "interrupted"])(
      "preserves an early %s event when delivery is not reported",
      async (execution) => {
        if (admission === "with an inbox id") {
          admittedIds[PROMPT] = ["msg_fast"];
        }
        onAdmit = () => {
          v2("session.text.delta", {
            assistantMessageID: "msg_reply",
            delta: "FAST",
          });
          v2(`session.execution.${execution}`, {
            error: { message: "Rate limited" },
            reason: "shutdown",
          });
        };
        const events: HarnessEvent[] = [];
        const done = turn(events);
        const finished = settled(done);
        await waitFor(finished, "early terminal completion");
        await done;
        expect(replyText(events)).toBe("FAST");
        if (execution === "failed") {
          expect(events).toContainEqual({
            type: "session.error",
            message: "Rate limited",
          });
        } else {
          expect(events).toContainEqual({ type: "message.completed" });
        }
      },
    );
  });

  it("keeps early completion with delivery but no admission id", async () => {
    onAdmit = () => {
      v2("session.inbox.delivered", { inboxID: "msg_fast" });
      v2("session.execution.succeeded");
    };
    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(settled(done), "id-less early completion");
    await done;
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("preserves the first early outcome instead of a later idle event", async () => {
    admittedIds[PROMPT] = ["msg_fail"];
    onAdmit = () => {
      v2("session.execution.failed", { error: { message: "Rate limited" } });
      v2("session.idle");
    };
    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(settled(done), "first early outcome");
    await done;
    expect(events).toContainEqual({ type: "session.error", message: "Rate limited" });
    expect(events).not.toContainEqual({ type: "message.completed" });
  });

  it("does not replay an uncorrelated early outcome when delivery becomes available", async () => {
    admittedIds[PROMPT] = ["msg_current"];
    onAdmit = () => {
      v2("session.execution.interrupted", { reason: "user" });
      v2("session.inbox.delivered", { inboxID: "msg_current" });
    };
    const events: HarnessEvent[] = [];
    const done = turn(events);
    const finished = settled(done);
    await waitFor(() => calls(PROMPT) === 1, "prompt");
    await drain();
    expect(finished()).toBe(false);
    expect(events).not.toContainEqual({ type: "message.completed" });

    v2("session.text.delta", { assistantMessageID: "msg_reply", delta: "CURRENT" });
    v2("session.execution.succeeded");
    await done;
    expect(replyText(events)).toBe("CURRENT");
  });

  it("reports a failed run as a session error", async () => {
    admittedIds[PROMPT] = ["msg_fail"];
    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(() => calls(PROMPT) === 1, "prompt");
    await drain();
    v2("session.inbox.delivered", { inboxID: "msg_fail" });
    v2("session.execution.failed", { error: { message: "Rate limited" } });
    await done;
    expect(events).toContainEqual({ type: "session.error", message: "Rate limited" });
  });

  it("ends the active turn on a v2 session error and shows the message", async () => {
    admittedIds[PROMPT] = ["msg_boom"];
    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(() => calls(PROMPT) === 1, "prompt");
    await drain();
    v2("session.error", { error: { message: "Provider exploded" } });
    await done;
    expect(events).toContainEqual({ type: "session.error", message: "Provider exploded" });
  });

  it("shows a stale failed run between turns without finishing the next turn", async () => {
    admittedIds[PROMPT] = ["msg_first", "msg_second"];
    const firstEvents: HarnessEvent[] = [];
    const first = turn(firstEvents);
    await waitFor(() => calls(PROMPT) === 1, "first prompt");
    await drain();
    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_first" });
    v2("session.execution.succeeded");
    await first;

    v2("session.execution.failed", { error: { message: "Late failure" } });
    expect(firstEvents).toContainEqual({ type: "session.error", message: "Late failure" });

    const events: HarnessEvent[] = [];
    const second = turn(events);
    const secondDone = settled(second);
    await waitFor(() => calls(PROMPT) === 2, "second prompt");
    await drain();
    expect(secondDone()).toBe(false);

    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_second" });
    v2("session.text.delta", { assistantMessageID: "msg_reply", delta: "SECOND_DONE" });
    v2("session.execution.succeeded");
    await second;
    expect(replyText(events)).toBe("SECOND_DONE");
    expect(events).not.toContainEqual(expect.objectContaining({ type: "session.error" }));
  });

  it("keeps uncorrelated completion when the server never reports delivery", async () => {
    admittedIds[PROMPT] = ["msg_untracked"];
    const done = turn([]);
    await waitFor(() => calls(PROMPT) === 1, "prompt");
    await drain();
    v2("session.execution.succeeded");
    await done;
  });

  it("waits for compaction to end before sending the next prompt", async () => {
    admittedIds[COMPACT] = ["msg_compact"];
    admittedIds[PROMPT] = ["msg_after"];
    const compaction = compact([]);
    const compacted = settled(compaction);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    v2("session.execution.started");
    v2("session.inbox.delivered", { inboxID: "msg_compact" });
    v2("session.compaction.started", { reason: "manual", inputID: "msg_compact" });

    const events: HarnessEvent[] = [];
    const next = turn(events);
    await drain();
    expect(compacted()).toBe(false);
    expect(calls(PROMPT)).toBe(0);

    v2("session.compaction.ended", { reason: "manual", text: "summary" });
    await compaction;
    await waitFor(() => calls(PROMPT) === 1, "prompt after compaction");
    await drain();
    // The compaction's execution goes on to run the queued prompt.
    v2("session.inbox.delivered", { inboxID: "msg_after" });
    v2("session.text.delta", { assistantMessageID: "msg_reply", delta: "AFTER" });
    v2("session.execution.succeeded");
    await next;
    expect(replyText(events)).toBe("AFTER");
  });

  it("waits for compaction to end when admission returns no inbox id", async () => {
    const compaction = compact([]);
    const compacted = settled(compaction);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    expect(compacted()).toBe(false);
    v2("session.compaction.ended", { reason: "manual", text: "summary" });
    await compaction;
  });

  describe.each(["with an inbox id", "without an inbox id"])("early compaction %s", (admission) => {
    it.each(["ended", "failed"])(
      "preserves an early compaction.%s event when delivery is not reported",
      async (outcome) => {
        if (admission === "with an inbox id") {
          admittedIds[COMPACT] = ["msg_compact"];
        }
        onAdmit = () => {
          v2(`session.compaction.${outcome}`, {
            error: { message: "Context too large" },
          });
        };
        const done = compact([]);
        await waitFor(settled(done), "early compaction completion");
        if (outcome === "failed") {
          await expect(done).rejects.toThrow("Context too large");
        } else {
          await done;
        }
      },
    );
  });

  it("fails compaction when OpenCode reports a compaction failure", async () => {
    admittedIds[COMPACT] = ["msg_compact"];
    const compaction = compact([]);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    v2("session.inbox.delivered", { inboxID: "msg_compact" });
    v2("session.compaction.failed", {
      reason: "manual",
      inputID: "msg_compact",
      error: { message: "Context too large" },
    });
    await expect(compaction).rejects.toThrow("Context too large");
  });

  it("fails compaction when its run is interrupted before it ends", async () => {
    admittedIds[COMPACT] = ["msg_compact"];
    const compaction = compact([]);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    v2("session.inbox.delivered", { inboxID: "msg_compact" });
    v2("session.compaction.started", { reason: "manual", inputID: "msg_compact" });
    v2("session.execution.interrupted", { reason: "shutdown" });
    await expect(compaction).rejects.toThrow("interrupted");
  });

  it("settles compaction when the user stops it", async () => {
    admittedIds[COMPACT] = ["msg_compact"];
    const compaction = compact([]);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    await cancelOpenCodeTurn("opencode-live");
    await compaction;
  });

  it("fails compaction when the event stream ends", async () => {
    admittedIds[COMPACT] = ["msg_compact"];
    const compaction = compact([]);
    await waitFor(() => calls(COMPACT) === 1, "compact");
    await drain();
    onSseEnd?.("stream closed");
    await expect(compaction).rejects.toThrow("stream closed");
  });
});

describe("OpenCode subagent trails", () => {
  const part = (sessionID: string, value: Record<string, unknown>) =>
    onSseEvent?.({
      type: "message.part.updated",
      properties: { part: { sessionID, ...value } },
    });
  const message = (
    sessionID: string,
    id: string,
    role = "assistant",
    agent?: string,
    modelID?: string,
  ) =>
    onSseEvent?.({
      type: "message.updated",
      properties: { info: { sessionID, id, role, agent, modelID } },
    });
  const task = (callID: string, child: string) =>
    part("session_1", {
      id: `part_${callID}`,
      type: "tool",
      tool: "task",
      callID,
      state: { status: "running", title: `Task ${callID}`, metadata: { sessionId: child } },
    });

  it("pairs concurrent children by metadata and replays their latest parts after creating the row", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("child_b", "session_1");
    sessionCreated("child_a", "session_1");
    message("child_a", "msg_a", "assistant", undefined, "claude-haiku-4-5");
    message("child_b", "msg_b");
    part("child_b", { id: "prose_b", messageID: "msg_b", type: "text", text: "Second child" });
    for (let i = 0; i < 70; i++) {
      part("child_a", {
        id: "prose_a",
        messageID: "msg_a",
        type: "text",
        text: `First child ${i}`,
      });
    }
    task("a", "child_a");
    task("b", "child_b");
    idle("child_a");
    expect(events.some((event) => event.type === "message.completed")).toBe(false);
    idle();
    await done;
    const session = events.reduce(applyHarnessEvent, newSession("opencode", "/repo"));
    expect(session.blocks.find((block) => block.tool?.callId === "a")?.agentRun?.model).toBe(
      "claude-haiku-4-5",
    );
    expect(session.blocks.find((block) => block.tool?.callId === "a")?.agentRun?.steps).toEqual([
      expect.objectContaining({ text: "First child 69" }),
    ]);
    expect(session.blocks.find((block) => block.tool?.callId === "b")?.agentRun?.steps).toEqual([
      expect.objectContaining({ text: "Second child" }),
    ]);
    expect(events.filter((event) => event.type === "message.delta")).toEqual([]);
  });

  it("streams child reasoning and tools, including nested tasks, without user or hidden text", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    task("a", "child");
    sessionCreated("child", "session_1");
    message("child", "user_msg", "user");
    message("child", "hidden_msg", "assistant", "compaction");
    message("child", "assistant_msg");
    part("child", { id: "input", type: "text", messageID: "user_msg", text: "Private prompt" });
    part("child", { id: "hidden", type: "text", messageID: "hidden_msg", text: "Hidden summary" });
    part("child", { id: "think", type: "reasoning", messageID: "assistant_msg", text: "Trace " });
    onSseEvent?.({
      type: "message.part.delta",
      properties: { sessionID: "child", partID: "think", field: "text", delta: "imports" },
    });
    part("child", {
      id: "read",
      type: "tool",
      tool: "read",
      callID: "read",
      messageID: "assistant_msg",
      state: { status: "running", input: { filePath: "auth.ts" } },
    });
    part("child", {
      id: "read",
      type: "tool",
      tool: "read",
      callID: "read",
      messageID: "assistant_msg",
      state: { status: "error", input: { filePath: "auth.ts" }, error: "File missing" },
    });
    sessionCreated("grandchild", "child");
    message("grandchild", "nested_msg");
    part("grandchild", {
      id: "nested_text",
      type: "text",
      messageID: "nested_msg",
      text: "Nested answer",
    });
    part("child", {
      id: "nested_call",
      type: "tool",
      tool: "task",
      callID: "nested_call",
      messageID: "assistant_msg",
      state: { status: "running", metadata: { sessionId: "grandchild" } },
    });
    // Another session on the same server is not part of this run.
    sessionCreated("unrelated");
    message("unrelated", "other_msg");
    part("unrelated", { id: "other", type: "text", messageID: "other_msg", text: "Other session" });
    idle();
    await done;
    const session = events.reduce(applyHarnessEvent, newSession("opencode", "/repo"));
    const steps = session.blocks.find((block) => block.tool?.callId === "a")?.agentRun?.steps;
    expect(steps?.map((step) => step.text)).toEqual([
      "Trace imports",
      "Read auth.ts",
      "Subagent",
      "Nested answer",
    ]);
    expect(steps?.find((step) => step.toolKind === "read")?.status).toBe("failed");
    expect(steps?.find((step) => step.toolKind === "read")?.detail).toBe("File missing");
    expect(session.blocks.filter((block) => block.role === "assistant")).toEqual([]);
  });
});

describe("OpenCode event stream recovery", () => {
  it("reverts a rejected file turn before continuing a resumed session", async () => {
    sessionMessages = [
      {
        info: {
          id: "message_bad_file",
          sessionID: "session_1",
          role: "user",
          time: { created: 1 },
        },
        parts: [
          {
            type: "file",
            mime: "application/octet-stream",
            filename: "Info.plist",
          },
        ],
      },
      {
        info: {
          id: "message_bad_reply",
          parentID: "message_bad_file",
          sessionID: "session_1",
          role: "assistant",
          time: { created: 2 },
          error: {
            data: {
              message:
                "'file part media type application/octet-stream' functionality not supported.",
            },
          },
        },
        parts: [],
      },
    ];
    bindOpenCodeSession("opencode-live", "session_1", "/repo");

    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(([input]) => input.url.includes("/session/session_1/revert")),
      "attachment turn recovery",
    );
    await waitFor(
      () => harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async")),
      "resumed prompt",
    );

    const revertIndex = harnessHttp.mock.calls.findIndex(([input]) =>
      input.url.includes("/session/session_1/revert"),
    );
    const promptIndex = harnessHttp.mock.calls.findIndex(([input]) =>
      input.url.includes("/prompt_async"),
    );
    expect(revertIndex).toBeGreaterThanOrEqual(0);
    expect(promptIndex).toBeGreaterThan(revertIndex);
    expect(harnessHttp.mock.calls[revertIndex]?.[0]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ messageID: "message_bad_file" }),
    });

    idle();
    await done;
    expect(events).toContainEqual({ type: "message.completed" });
  });

  it("preserves history when a later assistant turn succeeded", async () => {
    sessionMessages = [
      {
        info: {
          id: "message_bad_file",
          role: "user",
          time: { created: 1 },
        },
        parts: [{ type: "file", mime: "application/octet-stream" }],
      },
      {
        info: {
          id: "message_bad_reply",
          parentID: "message_bad_file",
          role: "assistant",
          time: { created: 2 },
          error: {
            data: {
              message:
                "'file part media type application/octet-stream' functionality not supported.",
            },
          },
        },
        parts: [],
      },
      {
        info: {
          id: "message_recovered_reply",
          role: "assistant",
          time: { created: 3 },
        },
        parts: [{ type: "text", text: "Recovered" }],
      },
    ];
    bindOpenCodeSession("opencode-live", "session_1", "/repo");

    const events: HarnessEvent[] = [];
    const done = turn(events);
    await waitFor(
      () => harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async")),
      "resumed prompt",
    );
    expect(harnessHttp.mock.calls.some(([input]) => input.url.includes("/revert"))).toBe(false);

    idle();
    await done;
  });

  it("fails a cleanly-ended stream and reconnects on the next turn", async () => {
    const firstEvents: HarnessEvent[] = [];
    const first = turn(firstEvents);
    await waitFor(
      () => harnessHttp.mock.calls.some(([input]) => String(input.url).includes("/prompt_async")),
      "first prompt",
    );

    onSseEnd?.();
    await expect(first).rejects.toThrow("OpenCode event stream ended unexpectedly.");
    expect(firstEvents).toContainEqual({
      type: "session.error",
      message: "OpenCode event stream ended unexpectedly.",
    });

    const secondEvents: HarnessEvent[] = [];
    const second = turn(secondEvents);
    await waitFor(() => spawnChild.mock.calls.length === 2, "fresh transport");
    await waitFor(
      () =>
        harnessHttp.mock.calls.filter(([input]) => String(input.url).includes("/prompt_async"))
          .length === 2,
      "second prompt",
    );
    onSseEvent?.({
      type: "session.status",
      properties: { sessionID: "session_1", status: { type: "idle" } },
    });
    await second;
    expect(secondEvents).toContainEqual({ type: "message.completed" });
  });
});

describe("OpenCode edit recovery", () => {
  it("reverts the latest user message before resending an edited prompt", async () => {
    sessionMessages = [
      {
        info: {
          id: "message_first",
          role: "user",
          time: { created: 1 },
        },
      },
      {
        info: {
          id: "message_first_reply",
          role: "assistant",
          time: { created: 2 },
        },
      },
      {
        info: {
          id: "message_latest",
          role: "user",
          time: { created: 3 },
        },
      },
    ];
    bindOpenCodeSession("opencode-live", "session_1", "/repo");

    const rewind = rewindOpenCodeLastTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openrouter/anthropic/claude-sonnet-4.6",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(([input]) => input.url.includes("/session/session_1/revert")),
      "edited message revert",
    );

    const request = harnessHttp.mock.calls.find(([input]) =>
      input.url.includes("/session/session_1/revert"),
    )?.[0];
    expect(request).toMatchObject({
      method: "POST",
      body: JSON.stringify({ messageID: "message_latest" }),
    });
    expect(await rewind).toEqual({ submitted: false });
  });

  it("uses response order when a user timestamp is missing", async () => {
    sessionMessages = [
      {
        info: {
          id: "message_older",
          role: "user",
          time: { created: 100 },
        },
      },
      {
        info: {
          id: "message_latest",
          role: "user",
        },
      },
    ];
    bindOpenCodeSession("opencode-live", "session_1", "/repo");

    const rewind = rewindOpenCodeLastTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openrouter/anthropic/claude-sonnet-4.6",
      runtimeMode: "supervised",
      onEvent: () => undefined,
    });
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(([input]) => input.url.includes("/session/session_1/revert")),
      "edited message revert",
    );

    const request = harnessHttp.mock.calls.find(([input]) =>
      input.url.includes("/session/session_1/revert"),
    )?.[0];
    expect(request).toMatchObject({
      method: "POST",
      body: JSON.stringify({ messageID: "message_latest" }),
    });
    await expect(rewind).resolves.toEqual({ submitted: false });
  });
});
describe("OpenCode access modes", () => {
  it("holds queued B policy updates and callbacks until entry, and cancelling B preserves A before fresh C", async () => {
    const aEvents: HarnessEvent[] = [],
      bEvents: HarnessEvent[] = [],
      cEvents: HarnessEvent[] = [];
    const { done: a } = await startTurn(aEvents);
    const physical = processConstructions.created.at(-1)!;
    const bOperation = Object.freeze({});
    let selected!: () => void;
    const selection = new Promise<void>((resolve) => {
      selected = resolve;
    });
    const b = sendOpenCodeTurn({
      sessionId: "opencode-live",
      cwd: "/repo",
      model: "opencode:openrouter/anthropic/claude-sonnet-4.6",
      runtimeMode: "full-access",
      text: "never B",
      attachments: [],
      operationContext: Object.freeze({ operation: bOperation }),
      onOriginalProcess: () => selected(),
      onEvent: (event) => bEvents.push(event),
    });
    const outcome = b.catch((error: unknown) => error);
    await selection;
    expect(harnessHttp.mock.calls.some(([input]) => input.method === "PATCH")).toBe(false);
    askPermission("session_1", "queued-policy-permission");
    await waitFor(
      () =>
        [...aEvents, ...bEvents].some((event) => event.type === "approval.requested") ||
        harnessHttp.mock.calls.some(([input]) =>
          input.url.includes("/permission/queued-policy-permission/reply"),
        ),
      "original A permission policy",
    );
    const asked = aEvents.find(
      (event): event is Extract<HarnessEvent, { type: "approval.requested" }> =>
        event.type === "approval.requested",
    );
    expect(asked).toBeDefined();
    expect(bEvents).toEqual([]);
    expect(
      harnessHttp.mock.calls.some(([input]) =>
        input.url.includes("/permission/queued-policy-permission/reply"),
      ),
    ).toBe(false);
    respondOpenCodeApproval("opencode-live", asked!.requestId, "deny", asked!.occurrenceId);
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(([input]) =>
          input.url.includes("/permission/queued-policy-permission/reply"),
        ),
      "original A response",
    );
    await cancelOpenCodeTurn(
      "opencode-live",
      Object.freeze({ operation: bOperation, originalProcesses: Object.freeze([physical]) }),
    );
    idle();
    await a;
    expect(String(await outcome)).toContain("cancelled");
    expect(bEvents).toEqual([]);
    expect(harnessHttp.mock.calls.some(([input]) => input.method === "PATCH")).toBe(false);
    expect(killChild).not.toHaveBeenCalled();
    const c = turn(cEvents, { runtimeMode: "full-access" });
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(([input]) => input.method === "PATCH") &&
        harnessHttp.mock.calls.filter(([input]) => input.url.includes("/prompt_async")).length ===
          2,
      "fresh C permission update and prompt",
    );
    idle();
    await c;
    expect(cEvents).toContainEqual(expect.objectContaining({ type: "message.completed" }));
    expect(
      processConstructions.created.filter((handle) => handle.sessionId === "opencode-live"),
    ).toEqual([physical]);
  });

  it("updates a live session when access changes and auto-allows residual full-access prompts", async () => {
    const events: HarnessEvent[] = [];
    const first = turn(events);
    await waitFor(
      () => harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async")),
      "first prompt",
    );
    idle();
    await first;

    const second = turn(events, { runtimeMode: "full-access" });
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(
          ([input]) =>
            input.method === "PATCH" && new URL(input.url).pathname === "/session/session_1",
        ),
      "permission update",
    );
    expect(harnessHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "PATCH",
        url: "http://127.0.0.1:4096/session/session_1?directory=%2Frepo",
        body: JSON.stringify({
          permission: [{ permission: "*", pattern: "*", action: "allow" }],
        }),
      }),
    );
    await waitFor(
      () =>
        harnessHttp.mock.calls.filter(([input]) => input.url.includes("/prompt_async")).length ===
        2,
      "second prompt",
    );

    askPermission("session_1", "permission_residual");
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(
          ([input]) => new URL(input.url).pathname === "/permission/permission_residual/reply",
        ),
      "automatic full-access reply",
    );
    expect(harnessHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ reply: "once" }),
      }),
    );
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);

    idle();
    await second;
  });
});

describe("OpenCode child permission routing", () => {
  it.each([400, 500])(
    "retains a question after HTTP %s and retries only on an explicit user action",
    async (status) => {
      const events: HarnessEvent[] = [];
      const { done } = await startTurn(events);
      onSseEvent?.({
        type: "question.asked",
        properties: {
          id: "delivery_question",
          sessionID: "session_1",
          questions: [{ question: "Which scope?", options: [{ label: "Local" }] }],
        },
      });
      await waitFor(
        () => events.some((event) => event.type === "question.asked"),
        "delivery question",
      );
      const request = events.find((event) => event.type === "question.asked")!;
      const answer = { kind: "answered" as const, answers: { "Which scope?": ["Local"] } };
      harnessHttp.mockResolvedValueOnce({ status, body: "rejected" });
      respondOpenCodeQuestion("opencode-live", request.requestId, answer);
      await waitFor(
        () =>
          events.some(
            (event) =>
              event.type === "question.updated" &&
              event.delivery === (status === 400 ? "failed" : "unknown"),
          ),
        "delivery failure",
      );
      expect(events.some((event) => event.type === "question.resolved")).toBe(false);
      const calls = harnessHttp.mock.calls.length;
      await Promise.resolve();
      expect(harnessHttp.mock.calls.length).toBe(calls);
      respondOpenCodeQuestion("opencode-live", request.requestId, answer);
      if (status === 400) {
        await waitFor(
          () => events.some((event) => event.type === "question.resolved"),
          "corrected delivery",
        );
        expect(harnessHttp.mock.calls.length).toBe(calls + 1);
      } else {
        await Promise.resolve();
        expect(harnessHttp.mock.calls.length).toBe(calls);
      }
      idle();
      await done;
    },
  );

  it("queues simultaneous child questions so each stays reachable", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    for (const id of ["child_a", "child_b"]) {
      sessionCreated(id, "session_1");
      onSseEvent?.({
        type: "question.asked",
        properties: {
          id: `question_${id}`,
          sessionID: id,
          questions: [
            {
              question: `Question from ${id}`,
              options: [{ label: "Proceed" }],
            },
          ],
        },
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events.filter((event) => event.type === "question.asked")).toHaveLength(1);
    for (const id of ["child_a", "child_b"]) {
      const session = events.reduce(applyHarnessEvent, newSession("opencode", "/repo"));
      const request = session.pendingQuestion!;
      expect(request.questions[0].prompt).toBe(`Question from ${id}`);
      respondOpenCodeQuestion("opencode-live", request.requestId, {
        kind: "skipped",
      });
      await waitFor(
        () =>
          harnessHttp.mock.calls.some(([input]) =>
            input.url.includes(`/question/question_${id}/reject`),
          ),
        "question response",
      );
    }
    expect(
      events.reduce(applyHarnessEvent, newSession("opencode", "/repo")).pendingQuestion,
    ).toBeUndefined();
    idle();
    await done;
  });

  it("ends the turn visibly when a child approval reply fails", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("session_child", "session_1");
    askPermission("session_child");
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "child approval",
    );
    const approval = events.find((event) => event.type === "approval.requested")!;
    harnessHttp.mockResolvedValueOnce({
      status: 500,
      body: "Permission reply failed",
    });
    respondOpenCodeApproval("opencode-live", approval.requestId, "allow", approval.occurrenceId);
    await waitFor(
      () => events.some((event) => event.type === "session.error"),
      "permission failure",
    );
    await done;
    expect(events).toContainEqual({
      type: "session.error",
      message: "Could not route OpenCode event: Permission reply failed",
    });
  });

  it.each([
    ["session_1", "allow", "once"],
    ["session_1", "deny", "reject"],
    ["session_child", "allow", "once"],
    ["session_child", "deny", "reject"],
    ["session_grandchild", "allow", "once"],
    ["session_grandchild", "deny", "reject"],
  ] as const)("routes %s permission with %s", async (sessionID, decision, reply) => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("session_child", "session_1");
    sessionCreated("session_grandchild", "session_child");
    askPermission(sessionID);

    await waitFor(() => events.some((event) => event.type === "approval.requested"), "approval");
    const approval = events.find((event) => event.type === "approval.requested")!;
    expect(approval).toMatchObject({
      kind: "external_directory",
      callId: "call_permission_child",
      title: expect.stringContaining("/home/user"),
    });
    const session = events.reduce(applyHarnessEvent, newSession("opencode", "/repo"));
    expect(
      session.blocks.find((block) => block.approval?.requestId === approval.requestId),
    ).toMatchObject({
      tool: { callId: "call_permission_child", kind: "external_directory" },
      approval: { requestId: approval.requestId },
    });
    expect(events).not.toContainEqual({ type: "message.completed" });
    respondOpenCodeApproval("opencode-live", approval.requestId, decision, approval.occurrenceId);
    await waitFor(
      () =>
        harnessHttp.mock.calls.some(
          ([input]) => new URL(input.url).pathname === "/permission/permission_child/reply",
        ),
      "permission reply",
    );
    expect(harnessHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        url: "http://127.0.0.1:4096/permission/permission_child/reply?directory=%2Frepo",
        body: JSON.stringify({ reply }),
      }),
    );
    expect(events).toContainEqual({
      type: "approval.resolved",
      requestId: approval.requestId,
      occurrenceId: approval.occurrenceId,
      decision,
    });
    const resolved = events.reduce(applyHarnessEvent, newSession("opencode", "/repo"));
    expect(
      resolved.blocks.find((block) => block.approval?.requestId === approval.requestId)?.approval
        ?.decided,
    ).toBe(decision);

    idle("session_child");
    expect(events).not.toContainEqual({ type: "message.completed" });
    idle();
    await done;
    expect(events).toContainEqual({ type: "message.completed" });
    expect(events.some((event) => event.type === "session.error")).toBe(false);
  });

  it("looks up ancestry for an existing child whose creation was not observed", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    harnessHttp
      .mockResolvedValueOnce({
        status: 200,
        body: JSON.stringify({
          id: "session_grandchild",
          parentID: "session_child",
        }),
      })
      .mockResolvedValueOnce({
        status: 200,
        body: JSON.stringify({ id: "session_child", parentID: "session_1" }),
      });
    askPermission("session_grandchild");
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "existing child approval",
    );
    for (const sessionID of ["session_grandchild", "session_child"]) {
      expect(harnessHttp).toHaveBeenCalledWith(
        expect.objectContaining({
          method: "GET",
          url: `http://127.0.0.1:4096/session/${sessionID}?directory=%2Frepo`,
        }),
      );
    }
    await cancelOpenCodeTurn("opencode-live");
    await done;
    expect(harnessHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://127.0.0.1:4096/permission/permission_child/reply?directory=%2Frepo",
        body: JSON.stringify({ reply: "reject" }),
      }),
    );
  });

  it("ignores unrelated sessions and child transcript, status, and error events", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("session_child", "session_1");
    sessionCreated("session_other");
    sessionCreated("session_other_child", "session_other");
    const before = [...events];
    askPermission("session_other_child");
    for (const sessionID of ["session_child", "session_other"]) {
      onSseEvent?.({
        type: "message.updated",
        properties: {
          info: {
            id: "message_child",
            sessionID,
            role: "assistant",
            tokens: { input: 123 },
          },
        },
      });
      onSseEvent?.({
        type: "message.part.updated",
        properties: {
          part: {
            id: "part_child",
            sessionID,
            type: "text",
            text: "Child-only text",
          },
        },
      });
      onSseEvent?.({
        type: "message.part.updated",
        properties: {
          part: {
            id: "tool_child",
            sessionID,
            type: "tool",
            tool: "read",
            state: { status: "completed" },
          },
        },
      });
      idle(sessionID);
      onSseEvent?.({
        type: "session.error",
        properties: { sessionID, error: { message: "Child failed" } },
      });
    }
    idle();
    await done;
    expect(events).toEqual([
      ...before,
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);
    expect(harnessHttp.mock.calls.some(([input]) => input.url.includes("/permission/"))).toBe(
      false,
    );
  });

  it("keeps concurrent child requests distinct and deduplicates repeated events", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("session_child", "session_1");
    onSseEvent?.({
      type: "session.updated",
      properties: { info: { id: "session_sibling", parentID: "session_1" } },
    });
    askPermission("session_child", "permission_a");
    askPermission("session_sibling", "permission_b");
    askPermission("session_child", "permission_a");
    await waitFor(
      () => events.filter((event) => event.type === "approval.requested").length >= 2,
      "two approvals",
    );
    const approvals = events.filter((event) => event.type === "approval.requested");
    expect(approvals).toHaveLength(2);
    expect(approvals[0].requestId).not.toBe(approvals[1].requestId);
    respondOpenCodeApproval(
      "opencode-live",
      approvals[1].requestId,
      "deny",
      approvals[1].occurrenceId,
    );
    respondOpenCodeApproval(
      "opencode-live",
      approvals[0].requestId,
      "allow",
      approvals[0].occurrenceId,
    );
    idle();
    await done;
    const replies = harnessHttp.mock.calls.filter(([input]) => input.url.includes("/permission/"));
    expect(
      replies.map(([input]) => [new URL(input.url).pathname, JSON.parse(input.body!)]),
    ).toEqual([
      ["/permission/permission_b/reply", { reply: "reject" }],
      ["/permission/permission_a/reply", { reply: "once" }],
    ]);
  });

  it("lets the Host's approval stand in for a wired Hub tool OpenCode names `<server>_<tool>`", async () => {
    providerCommand.mockClear();
    providerCommand.mockImplementation(async (_command, args) =>
      args.toolName === "my_server_search" ? "host" : undefined,
    );
    const ask = (id: string, permission: string) =>
      onSseEvent?.({
        type: "permission.asked",
        properties: {
          id,
          sessionID: "session_1",
          permission,
          patterns: ["*"],
          metadata: {},
          tool: { messageID: "message_hub", callID: `call_${id}` },
        },
      });
    try {
      const events: HarnessEvent[] = [];
      const { done } = await startTurn(events);
      ask("hub_tool", "my_server_search");
      await waitFor(
        () =>
          harnessHttp.mock.calls.some(
            ([input]) => new URL(input.url).pathname === "/permission/hub_tool/reply",
          ),
        "Host-gated reply",
      );
      expect(providerCommand).toHaveBeenCalledWith("harness_hub_tool_scope", {
        sessionId: expect.any(String),
        toolName: "my_server_search",
        naming: "opencode",
      });
      expect(events.some((event) => event.type === "approval.requested")).toBe(false);

      // The Host does not claim it (the owner's own server): OpenCode's prompt stays.
      ask("own_tool", "my_server_admin_reset");
      // A built-in permission never asks the Host, even when a wired key could prefix it.
      askPermission("session_1", "builtin");
      await waitFor(
        () => events.filter((event) => event.type === "approval.requested").length >= 2,
        "both prompts",
      );
      expect(providerCommand).not.toHaveBeenCalledWith(
        "harness_hub_tool_scope",
        expect.objectContaining({ toolName: "external_directory" }),
      );
      for (const approval of events.filter((event) => event.type === "approval.requested"))
        respondOpenCodeApproval("opencode-live", approval.requestId, "deny", approval.occurrenceId);
      idle();
      await done;
      const replies = harnessHttp.mock.calls.filter(([input]) =>
        input.url.includes("/permission/"),
      );
      expect(replies).toHaveLength(3);
      expect(
        replies.map(([input]) => [new URL(input.url).pathname, JSON.parse(input.body!)]),
      ).toEqual(
        expect.arrayContaining([
          ["/permission/hub_tool/reply", { reply: "once" }],
          ["/permission/own_tool/reply", { reply: "reject" }],
          ["/permission/builtin/reply", { reply: "reject" }],
        ]),
      );
    } finally {
      providerCommand.mockReset();
      providerCommand.mockImplementation(async () => undefined);
    }
  });

  it("surfaces ancestry lookup errors instead of silently losing requests", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    harnessHttp.mockResolvedValueOnce({
      status: 500,
      body: "Session lookup failed",
    });
    askPermission("session_child");
    await done;
    expect(events).toContainEqual({
      type: "session.error",
      message: "Could not route OpenCode event: Session lookup failed",
    });
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
  });

  it("does not show a late child approval after cancellation", async () => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    let resolveLookup!: (response: { status: number; body: string }) => void;
    harnessHttp.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveLookup = resolve;
        }),
    );
    askPermission("session_child");
    await cancelOpenCodeTurn("opencode-live");
    resolveLookup({
      status: 200,
      body: JSON.stringify({ id: "session_child", parentID: "session_1" }),
    });
    await done;
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
  });

  it.each(["answered", "skipped"] as const)("routes child questions when %s", async (kind) => {
    const events: HarnessEvent[] = [];
    const { done } = await startTurn(events);
    sessionCreated("session_child", "session_1");
    onSseEvent?.({
      type: "question.asked",
      properties: {
        id: "question_child",
        sessionID: "session_child",
        questions: [
          {
            question: "Which directory?",
            options: [{ label: "Repo", description: "Use the repository" }],
          },
        ],
      },
    });
    await waitFor(() => events.some((event) => event.type === "question.asked"), "child question");
    const request = events.find((event) => event.type === "question.asked")!;
    const question = request.questions[0];
    respondOpenCodeQuestion(
      "opencode-live",
      request.requestId,
      kind === "answered"
        ? { kind, answers: { [question.id]: [question.options[0].id] } }
        : { kind },
    );
    await waitFor(
      () => events.some((event) => event.type === "question.resolved"),
      "question delivery acknowledgement",
    );
    idle();
    await done;
    expect(harnessHttp).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        url: `http://127.0.0.1:4096/question/question_child/${kind === "answered" ? "reply" : "reject"}?directory=%2Frepo`,
        body: JSON.stringify(kind === "answered" ? { answers: [["Repo"]] } : {}),
      }),
    );
    expect(events).toContainEqual({
      type: "question.resolved",
      requestId: request.requestId,
      decision: kind,
      ...(kind === "answered"
        ? { reply: { kind, answers: { [question.id]: [question.options[0].id] } } }
        : {}),
    });
  });
});

it("closes an event stream that ended on its own when the session stops", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  onSseEnd?.("stream closed");
  await done.catch(() => undefined);
  closeHarnessSse.mockClear();

  await stopOpenCodeSession("opencode-live");
  expect(closeHarnessSse).toHaveBeenCalledWith("opencode-live");
});

it("closes the event stream after the server exits on its own", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  onChildExit?.(1);
  await expect(done).rejects.toThrow("OpenCode server exited");
  expect(events).toContainEqual({ type: "session.ended", code: 1 });

  const original = processConstructions.created.find(
    (handle) => handle.sessionId === "opencode-live",
  )!;
  await vi.waitFor(() => expect(killChild).toHaveBeenCalledOnce());
  const originalCleanup = processConstructions.operations.filter(
    (operation) => operation.kind === "kill",
  );
  expect(originalCleanup.map((operation) => operation.handle)).toEqual([original]);

  await stopOpenCodeSession("opencode-live");
  expect(closeHarnessSse).toHaveBeenCalledExactlyOnceWith("opencode-live");
  // Core's exact source-exit hook already joined A. Explicit Stop observes that
  // known result rather than discovering or killing a newer current child.
  expect(killChild).toHaveBeenCalledExactlyOnceWith("opencode-live");
  expect(processConstructions.operations.filter((operation) => operation.kind === "kill")).toEqual(
    originalCleanup,
  );
});

it("waits A's actual shutdown before B starts and keeps late A cleanup off B", async () => {
  // HTTP/SSE protocol fake; actual Native receipt enforcement is tested elsewhere.
  const first = await startTurn([]);
  const original = processConstructions.created[0];
  expect(original).toBeDefined();
  const request = harnessHttp.getMockImplementation()!;
  let release!: () => void;
  let entered = false;
  harnessHttp.mockImplementation(async (input) => {
    if (
      !entered &&
      input.method === "POST" &&
      new URL(input.url).pathname === "/session/session_1/abort"
    ) {
      entered = true;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
    }
    return request(input);
  });
  const stopping = stopOpenCodeSession("opencode-live");
  let replacementTurn: Promise<void> | undefined;
  try {
    await waitFor(() => entered, "original abort admitted");
    await first.done;
    harnessHttp.mockClear();
    replacementTurn = turn([]);
    void replacementTurn.catch(() => undefined);
    // Flush this fake's immediate initialization promises through one event-loop
    // turn while the explicit A abort latch is still held.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "spawn")
        .map((operation) => operation.handle),
    ).toEqual([original]);
    expect(harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async"))).toBe(
      false,
    );
    release();
    await stopping;
    await waitFor(
      () => harnessHttp.mock.calls.some(([input]) => input.url.includes("/prompt_async")),
      "replacement prompt after original drain",
    );
    const replacement = processConstructions.created[1];
    expect(replacement).toBeDefined();
    expect(replacement).not.toBe(original);
    const cleanupAt = processConstructions.operations.length;
    await retireProviderProcess(original);
    const cleanup = processConstructions.operations
      .slice(cleanupAt)
      .filter((operation) => operation.kind === "kill");
    expect(cleanup).toEqual([]);
    expect(
      processConstructions.operations.filter((operation) => operation.kind === "spawn").at(-1)
        ?.handle,
    ).toBe(replacement);
    idle();
    await replacementTurn;
    expect(processConstructions.created).toHaveLength(2);
  } finally {
    release?.();
    await stopping;
    harnessHttp.mockImplementation(request);
    await stopOpenCodeSession("opencode-live");
    await replacementTurn;
  }
});

it("keeps the original child retirement when closing its ended stream fails", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  onSseEnd?.("stream closed");
  await expect(done).rejects.toThrow("stream closed");
  const original = processConstructions.created.find(
    (handle) => handle.sessionId === "opencode-live",
  )!;
  const retired = processConstructions.operations.filter((operation) => operation.kind === "kill");
  expect(retired).toHaveLength(1);
  expect(retired[0].handle).toBe(original);
  closeHarnessSse.mockClear();
  closeHarnessSse.mockRejectedValueOnce(new Error("SSE close failed"));

  // A failed SSE close is warned about; Stop still completes.
  await expect(stopOpenCodeSession("opencode-live")).resolves.toBeUndefined();
  expect(closeHarnessSse).toHaveBeenCalledExactlyOnceWith("opencode-live");
  expect(killChild).toHaveBeenCalledExactlyOnceWith("opencode-live");
  expect(processConstructions.operations.filter((operation) => operation.kind === "kill")).toEqual(
    retired,
  );
});

it("cache limit preserves the active delta and subagent approval route", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  sessionCreated("child-live", "session_1");
  onSseEvent?.({
    type: "message.updated",
    properties: {
      info: { sessionID: "session_1", id: "active", role: "assistant" },
    },
  });
  onSseEvent?.({
    type: "message.part.updated",
    properties: {
      part: {
        sessionID: "session_1",
        id: "active-part",
        messageID: "active",
        type: "text",
        text: "Hello",
      },
    },
  });
  for (let i = 0; i < 4100; i++) {
    sessionCreated(`unrelated-${i}`);
    onSseEvent?.({
      type: "message.updated",
      properties: {
        info: {
          sessionID: "session_1",
          id: `old-${i}`,
          role: "assistant",
          time: { completed: 1 },
        },
      },
    });
  }
  onSseEvent?.({
    type: "message.part.delta",
    properties: {
      sessionID: "session_1",
      partID: "active-part",
      field: "text",
      delta: " world",
    },
  });
  expect(events.filter((event) => event.type === "message.delta")).toEqual([
    { type: "message.delta", text: "Hello" },
    { type: "message.delta", text: " world" },
  ]);
  askPermission("child-live");
  await waitFor(
    () => events.some((event) => event.type === "approval.requested"),
    "child approval after cache pressure",
  );
  const approval = events.find((event) => event.type === "approval.requested")!;
  respondOpenCodeApproval("opencode-live", approval.requestId, "deny", approval.occurrenceId);
  idle();
  await done;
});

it("OpenCode process exit resolves pending approvals and questions", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  const outcome = done.catch((error: Error) => error.message);
  askPermission("session_1");
  onSseEvent?.({
    type: "question.asked",
    properties: {
      id: "question-exit",
      sessionID: "session_1",
      questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }],
    },
  });
  await waitFor(() => events.some((event) => event.type === "question.asked"), "question");
  onChildExit?.(1);
  expect(await outcome).toContain("OpenCode server exited");
  await waitFor(
    () =>
      events.some((event) => event.type === "approval.resolved") &&
      events.some((event) => event.type === "question.resolved"),
    "interaction cleanup",
  );
});

it("idle subagent history is capped even with incomplete metadata and the active chain is preserved", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  sessionCreated("protected-child", "session_1");
  sessionCreated("protected-grandchild", "protected-child");
  askPermission("protected-grandchild", "held");
  await waitFor(
    () => events.some((event) => event.type === "approval.requested"),
    "held permission",
  );
  const approval = events.find((event) => event.type === "approval.requested")!;
  onSseEvent?.({
    type: "message.updated",
    properties: {
      info: { sessionID: "session_1", id: "active-message", role: "assistant" },
    },
  });
  onSseEvent?.({
    type: "message.part.updated",
    properties: {
      part: {
        sessionID: "session_1",
        id: "active-text",
        messageID: "active-message",
        type: "text",
        text: "Active",
      },
    },
  });
  for (let i = 0; i < 4100; i++) {
    const sessionID = `finished-child-${i}`;
    sessionCreated(sessionID, "session_1");
    onSseEvent?.({
      type: "message.updated",
      properties: { info: { sessionID, id: `msg-${i}`, role: "assistant" } },
    });
    onSseEvent?.({
      type: "message.part.updated",
      properties: {
        part: {
          sessionID,
          id: `part-${i}`,
          messageID: `msg-${i}`,
          type: "text",
          text: "Done",
        },
      },
    });
    idle(sessionID);
  }
  const sizes = __openCodeTestCacheSizes("opencode-live")!;
  expect(sizes.ancestry).toBeLessThanOrEqual(4096);
  expect(sizes.parts).toBeLessThanOrEqual(4097);
  expect(sizes.owners).toBeLessThanOrEqual(4097);
  onSseEvent?.({
    type: "message.part.delta",
    properties: {
      sessionID: "session_1",
      partID: "active-text",
      field: "text",
      delta: " still alive",
    },
  });
  expect(events).toContainEqual({
    type: "message.delta",
    text: " still alive",
  });
  respondOpenCodeApproval("opencode-live", approval.requestId, "deny", approval.occurrenceId);
  await waitFor(
    () => events.some((event) => event.type === "approval.resolved"),
    "held permission resolved",
  );
  // An evicted idle child's later request rehydrates its ancestry from getSession.
  harnessHttp.mockResolvedValueOnce({
    status: 200,
    body: JSON.stringify({ id: "finished-child-0", parentID: "session_1" }),
  });
  askPermission("finished-child-0", "rehydrated");
  await waitFor(
    () => events.filter((event) => event.type === "approval.requested").length === 2,
    "rehydrated permission",
  );
  const revived = events.filter((event) => event.type === "approval.requested")[1];
  respondOpenCodeApproval("opencode-live", revived.requestId, "deny", revived.occurrenceId);
  idle();
  await done;
});

it("removed part/message and deleted subtree clear related cache entries", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  sessionCreated("child-remove", "session_1");
  sessionCreated("nested-remove", "child-remove");
  onSseEvent?.({
    type: "message.updated",
    properties: {
      info: {
        sessionID: "nested-remove",
        id: "gone-message",
        role: "assistant",
      },
    },
  });
  onSseEvent?.({
    type: "message.part.updated",
    properties: {
      part: {
        sessionID: "nested-remove",
        id: "gone-part",
        messageID: "gone-message",
        type: "text",
        text: "Done",
      },
    },
  });
  expect(__openCodeTestCacheSizes("opencode-live")?.parts).toBe(1);
  onSseEvent?.({
    type: "message.part.removed",
    properties: { sessionID: "unrelated", partID: "gone-part" },
  });
  onSseEvent?.({
    type: "message.removed",
    properties: { sessionID: "unrelated", messageID: "gone-message" },
  });
  expect(__openCodeTestCacheSizes("opencode-live")?.parts).toBe(1);
  expect(__openCodeTestCacheSizes("opencode-live")?.owners).toBe(1);
  onSseEvent?.({
    type: "message.part.removed",
    properties: { sessionID: "nested-remove", partID: "gone-part" },
  });
  expect(__openCodeTestCacheSizes("opencode-live")?.parts).toBe(0);
  onSseEvent?.({
    type: "message.removed",
    properties: { sessionID: "nested-remove", messageID: "gone-message" },
  });
  expect(__openCodeTestCacheSizes("opencode-live")?.owners).toBe(0);
  onSseEvent?.({
    type: "session.deleted",
    properties: { info: { id: "child-remove" } },
  });
  expect(__openCodeTestCacheSizes("opencode-live")?.ancestry).toBe(0);
  idle();
  await done;
});

it("deleted child resolves the pending interaction and does not break another active child route", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  sessionCreated("deleted-child", "session_1");
  sessionCreated("other-child", "session_1");
  askPermission("deleted-child", "deleted-permission");
  onSseEvent?.({
    type: "question.asked",
    properties: {
      sessionID: "deleted-child",
      id: "deleted-question",
      questions: [{ question: "Proceed?", options: [{ label: "Yes" }] }],
    },
  });
  await waitFor(
    () => events.some((event) => event.type === "question.asked"),
    "deleted child question",
  );
  onSseEvent?.({ type: "session.deleted", properties: { info: { id: "deleted-child" } } });
  await waitFor(
    () =>
      events.some((event) => event.type === "approval.resolved") &&
      events.some((event) => event.type === "question.resolved"),
    "deleted interaction cleanup",
  );
  expect(
    harnessHttp.mock.calls.some(
      ([input]) =>
        input.url.includes("/permission/deleted-permission/") ||
        input.url.includes("/question/deleted-question/"),
    ),
  ).toBe(false);
  askPermission("other-child", "other-permission");
  await waitFor(
    () => events.filter((event) => event.type === "approval.requested").length === 2,
    "other child permission",
  );
  const approval = events.filter((event) => event.type === "approval.requested")[1];
  respondOpenCodeApproval("opencode-live", approval.requestId, "deny", approval.occurrenceId);
  idle();
  await done;
});

it("holds Native SSE ancestry and permission work through actual HTTP and user settlement", async () => {
  const events: HarnessEvent[] = [];
  const { done } = await startTurn(events);
  const original = harnessHttp.getMockImplementation()!;
  let release!: () => void;
  harnessHttp.mockImplementation(async (input) => {
    if (input.method === "GET" && new URL(input.url).pathname === "/session/causal-child") {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return {
        status: 200,
        body: JSON.stringify({ id: "causal-child", parentID: "session_1", directory: "/repo" }),
      };
    }
    return original(input);
  });
  const event = {
    type: "permission.asked",
    properties: {
      id: "causal-permission",
      sessionID: "causal-child",
      permission: "external_directory",
      patterns: ["/tmp/*"],
      metadata: {},
      tool: { callID: "causal-call" },
    },
  };
  const inspect = nativeOutputFrame("opencode-live", JSON.stringify(event), () =>
    onSseEvent!(event),
  );
  expect(inspect().pendingCausalWork).toBeGreaterThan(0);
  expect(events.some((e) => e.type === "approval.requested")).toBe(false);
  await waitFor(() => !!release, "actual ancestry lookup");
  release();
  await waitFor(
    () => events.some((e) => e.type === "approval.requested"),
    "causal ancestry result",
  );
  const asked = events.find((e) => e.type === "approval.requested")!;
  const origin = getNativeOutputEventOrigin(asked);
  expect(origin).not.toBeNull();
  respondOpenCodeApproval("opencode-live", asked.requestId, "allow", asked.occurrenceId);
  await waitFor(
    () => events.some((e) => e.type === "approval.resolved"),
    "causal permission result",
  );
  expect(getNativeOutputEventOrigin(events.find((e) => e.type === "approval.resolved")!)).toBe(
    origin,
  );
  await vi.waitFor(() => expect(inspect().pendingCausalWork).toBe(0));
  expect(inspect().additionalUnsealedInputs).toBeGreaterThanOrEqual(1);
  expect(inspect()).toMatchObject({
    unavailableReason: "additional-input-unsealed",
    applicationThrough: null,
  });
  idle();
  await done;
});
