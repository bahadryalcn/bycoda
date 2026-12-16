import { afterEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import { mcpExecuteCall } from "../../src/features/sessions/model/mcpExecuteCall";
import {
  extractToolPreview,
  titleFromToolInput,
} from "../../src/integrations/harness/core/preview";
import {
  createThrottledMcpProgress,
  extractMcpExecuteProgressTarget,
  findRunningMcpExecuteBlock,
  sanitizeMcpExecuteProgress,
} from "./mcp-execute-progress";

function makeHubToolBlock(
  callId: string,
  input: Record<string, unknown>,
  options: {
    action?: "mcp.execute" | "mcp.workflow" | "mcp.templates";
    status?: string;
    streaming?: boolean;
    includeInspection?: boolean;
    detail?: string;
    approval?: Block["approval"];
  } = {},
): Block {
  const action = options.action ?? "mcp.execute";
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const rawInput = { id: `conversation:${action}`, input };
  const preview = extractToolPreview(
    { title: name, name, kind: "other", rawInput },
    { title: name, name, kind: "other", rawInput },
  );
  return {
    id: `block-${callId}`,
    role: "tool",
    text: titleFromToolInput(name, "other", rawInput),
    streaming: options.streaming ?? true,
    ...(options.approval ? { approval: options.approval } : {}),
    tool: {
      callId,
      kind: "other",
      title: titleFromToolInput(name, "other", rawInput),
      status: options.status ?? "in_progress",
      ...(options.detail !== undefined ? { detail: options.detail } : {}),
      preview:
        options.includeInspection === false
          ? { ...preview!, inspection: undefined }
          : {
              ...preview!,
              inspection: { kind: "command", text: `${name}: ${JSON.stringify(rawInput)}` },
            },
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

it("matches concurrent programs with the same tools by base ID without exposing code", () => {
  const input = (requestId: string) => ({
    program: {
      requestId,
      reads: { issues: { server: "tracker", tool: "list" } },
      code: "mcp => mcp.issues({})",
    },
  });
  const first = makeHubToolBlock("a", input("one"));
  const second = makeHubToolBlock("b", input("two"));
  const target = extractMcpExecuteProgressTarget(input("two"));
  expect(target.sources).toEqual([{ server: "tracker", tool: "list", requestId: "two" }]);
  expect(mcpExecuteCall(second)?.sources).toEqual([{ server: "tracker", tool: "list" }]);
  expect(findRunningMcpExecuteBlock([first, second], target)).toBe(second);
  const workflow = (id: string) => ({ steps: [{ name: "issues", plan: input(id) }] });
  const a = makeHubToolBlock("a", workflow("one"), { action: "mcp.workflow" });
  const b = makeHubToolBlock("b", workflow("two"), { action: "mcp.workflow" });
  expect(
    findRunningMcpExecuteBlock([a, b], extractMcpExecuteProgressTarget(workflow("two"), true)),
  ).toBe(b);
});

describe("sanitizeMcpExecuteProgress", () => {
  it("projects only allowlisted progress fields and scrubs credentials and control characters", () => {
    const sanitized = sanitizeMcpExecuteProgress({
      stage: "reading\nBearer sk-live-secret-1234567890",
      completed: 2,
      total: 5,
      stats: {
        processedRows: 120,
        sourcePages: 2,
        cacheHits: 1,
        elapsedMs: 310,
        inputBytes: 4096,
        secretRows: [{ token: "do-not-leak" }],
      },
      rows: [{ email: "private@example.com" }],
      arguments: { apiKey: "secret-key" },
    } as never);

    expect(sanitized).toBeDefined();
    const json = JSON.stringify(sanitized);
    expect(json).not.toContain("sk-live-secret-1234567890");
    expect(json).not.toContain("do-not-leak");
    expect(json).not.toContain("private@example.com");
    expect(json).not.toContain("secret-key");
    expect(sanitized?.progress.stage).not.toContain("\n");
    expect(sanitized?.progress.completed).toBe(2);
    expect(sanitized?.progress.total).toBe(5);
    expect(sanitized?.progress.stats).toEqual({
      processedRows: 120,
      sourcePages: 2,
      cacheHits: 1,
      elapsedMs: 310,
      inputBytes: 4096,
    });

    // Frontend parser reads the sanitized payload directly from block.tool.detail.
    const block = makeHubToolBlock(
      "c1",
      { sources: [{ server: "github", tool: "list", arguments: {}, requestId: "r1" }] },
      { detail: json },
    );
    expect(mcpExecuteCall(block)?.progress).toEqual({
      stage: sanitized?.progress.stage,
      completed: 2,
      total: 5,
      stats: sanitized?.progress.stats,
    });
  });

  it("drops invalid numbers, omits non-positive total, and returns undefined for empty input", () => {
    expect(
      sanitizeMcpExecuteProgress({
        stage: "reading",
        completed: 1,
        total: 0,
        stats: {
          processedRows: 10,
          sourcePages: -1,
          cacheHits: Number.NaN,
          elapsedMs: Number.POSITIVE_INFINITY,
          inputBytes: 512,
        },
      }),
    ).toEqual({
      progress: {
        stage: "reading",
        completed: 1,
        stats: { processedRows: 10, inputBytes: 512 },
      },
    });
    expect(sanitizeMcpExecuteProgress({})).toBeUndefined();
    expect(sanitizeMcpExecuteProgress(null)).toBeUndefined();
  });
});

describe("extractMcpExecuteProgressTarget", () => {
  it("extracts only server, tool and requestId without leaking arguments or expressions", () => {
    const planTarget = extractMcpExecuteProgressTarget({
      sources: [
        {
          server: "github",
          tool: "list_issues",
          requestId: "req-1",
          arguments: { token: "super-secret-token" },
        },
      ],
      where: "row => row.secret === 'nope'",
    });
    expect(planTarget).toEqual({
      sources: [{ server: "github", tool: "list_issues", requestId: "req-1" }],
    });
    expect(JSON.stringify(planTarget)).not.toContain("super-secret-token");
    expect(JSON.stringify(planTarget)).not.toContain("nope");

    const workflowTarget = extractMcpExecuteProgressTarget(
      {
        steps: [
          {
            name: "read",
            plan: {
              sources: [
                { server: "jira", tool: "search", requestId: "w-1", arguments: { secret: "x" } },
              ],
            },
          },
          {
            name: "write",
            write: { server: "jira", tool: "update", requestId: "w-2", arguments: { body: "y" } },
          },
        ],
      },
      true,
    );
    expect(workflowTarget).toEqual({
      workflow: true,
      sources: [
        { server: "jira", tool: "search", requestId: "w-1" },
        { server: "jira", tool: "update", requestId: "w-2" },
      ],
    });
  });
});

describe("findRunningMcpExecuteBlock", () => {
  it("matches concurrent calls by requestId and respects claimed callIds", () => {
    const user: Block = { id: "u1", role: "user", text: "Run queries" };
    const first = makeHubToolBlock("c1", {
      sources: [{ server: "github", tool: "list", arguments: {}, requestId: "req-a" }],
    });
    const second = makeHubToolBlock("c2", {
      sources: [{ server: "github", tool: "list", arguments: {}, requestId: "req-b" }],
    });
    const blocks = [user, first, second];

    expect(
      findRunningMcpExecuteBlock(blocks, {
        sources: [{ server: "github", tool: "list", requestId: "req-b" }],
      })?.tool?.callId,
    ).toBe("c2");

    expect(
      findRunningMcpExecuteBlock(
        blocks,
        { sources: [{ server: "github", tool: "list", requestId: "req-a" }] },
        new Set(["c1"]),
      ),
    ).toBeUndefined();
  });

  it("matches parallel provider previews by request ID without retaining arguments", () => {
    const blocks = ["a", "b"].map((requestId) => {
      const input = {
        sources: [{ server: "github", tool: "list", requestId, arguments: { secret: "private" } }],
        transform: "sensitive code",
      };
      const block = makeHubToolBlock(requestId, input);
      const tool = {
        title: "bycoda-conversation:conversation_tools_call",
        rawInput: { id: "conversation:mcp.execute", input },
      };
      block.tool!.preview = extractToolPreview(tool, tool);
      expect(JSON.stringify(block.tool!.preview)).not.toMatch(/private|sensitive code/);
      return block;
    });
    expect(
      findRunningMcpExecuteBlock(blocks, {
        sources: [{ server: "github", tool: "list", requestId: "b" }],
      })?.tool?.callId,
    ).toBe("b");
  });

  it("recognizes an external transform without recording its input or code", () => {
    const rawInput = {
      id: "external:github:list",
      requestId: "inline",
      input: { token: "private" },
      transform: "rows => rows.length",
    };
    const tool = { title: "bycoda-conversation:conversation_tools_call", rawInput };
    const block = makeHubToolBlock("transformed", {});
    block.tool!.preview = extractToolPreview(tool, tool);
    block.tool!.title = block.text = "github:list";
    expect(JSON.stringify(block.tool!.preview)).not.toMatch(/private|rows.length/);
    expect(
      findRunningMcpExecuteBlock([block], {
        sources: [{ server: "github", tool: "list", requestId: "inline" }],
      }),
    ).toBe(block);
    expect(
      findRunningMcpExecuteBlock([block], {
        sources: [{ server: "github", tool: "list", requestId: "different" }],
      }),
    ).toBeUndefined();
  });
  it("keeps template runs separate from direct plans", () => {
    const blocks = ["first", "second"].map((name) =>
      makeHubToolBlock(name, { name, operation: "run" }, { action: "mcp.templates" }),
    );
    expect(
      findRunningMcpExecuteBlock(blocks, { template: "second", sources: [] })?.tool?.callId,
    ).toBe("second");
    expect(findRunningMcpExecuteBlock(blocks, { sources: [] })).toBeUndefined();
  });
  it("matches an unambiguous provider block without inspection text and refuses ambiguous pairs", () => {
    const codexOne = makeHubToolBlock(
      "c1",
      { sources: [{ server: "github", tool: "list", arguments: {}, requestId: "r1" }] },
      { includeInspection: false },
    );
    const codexTwo = makeHubToolBlock(
      "c2",
      { sources: [{ server: "jira", tool: "search", arguments: {}, requestId: "r2" }] },
      { includeInspection: false },
    );

    expect(
      findRunningMcpExecuteBlock([codexOne], {
        sources: [{ server: "github", tool: "list", requestId: "r1" }],
      })?.tool?.callId,
    ).toBe("c1");

    // Two indistinguishable running blocks with no inspection text: do not guess.
    expect(
      findRunningMcpExecuteBlock([codexOne, codexTwo], {
        sources: [{ server: "github", tool: "list", requestId: "r1" }],
      }),
    ).toBeUndefined();

    // Once one is claimed, the remaining block is unambiguous.
    expect(
      findRunningMcpExecuteBlock(
        [codexOne, codexTwo],
        { sources: [{ server: "jira", tool: "search", requestId: "r2" }] },
        new Set(["c1"]),
      )?.tool?.callId,
    ).toBe("c2");
  });

  it("ignores settled blocks, undecided approvals and mismatched workflow kinds", () => {
    const completed = makeHubToolBlock(
      "c-done",
      { sources: [{ server: "github", tool: "list", arguments: {}, requestId: "r1" }] },
      { status: "completed", streaming: false },
    );
    const approval = makeHubToolBlock(
      "c-ask",
      { sources: [{ server: "github", tool: "list", arguments: {}, requestId: "r1" }] },
      { approval: { requestId: 1 } },
    );
    const workflow = makeHubToolBlock(
      "c-wf",
      {
        steps: [
          {
            name: "s1",
            plan: { sources: [{ server: "github", tool: "list", arguments: {}, requestId: "r1" }] },
          },
        ],
      },
      { action: "mcp.workflow" },
    );

    expect(
      findRunningMcpExecuteBlock([completed, approval, workflow], {
        sources: [{ server: "github", tool: "list", requestId: "r1" }],
      }),
    ).toBeUndefined();

    expect(
      findRunningMcpExecuteBlock([completed, approval, workflow], {
        workflow: true,
        sources: [{ server: "github", tool: "list", requestId: "r1" }],
      })?.tool?.callId,
    ).toBe("c-wf");
  });
});

describe("createThrottledMcpProgress", () => {
  it("throttles rapid bursts with leading + trailing delivery and cancels pending timers on finish", () => {
    vi.useFakeTimers();
    let clock = 0;
    const emitted: string[] = [];
    const finishes: unknown[] = [];

    const throttled = createThrottledMcpProgress({
      throttleMs: 150,
      now: () => clock,
      emit: (detail) => emitted.push(detail),
      finish: (outcome) => finishes.push(outcome),
    });

    const page = (n: number) => ({
      stage: "reading" as const,
      completed: n,
      total: 10,
      stats: {
        processedRows: n * 10,
        sourcePages: n,
        cacheHits: 0,
        elapsedMs: n * 5,
        inputBytes: n * 100,
      },
    });

    // Leading edge fires immediately.
    throttled.push(page(0));
    expect(emitted).toHaveLength(1);
    expect(JSON.parse(emitted[0]).progress.completed).toBe(0);

    // Rapid updates coalesce into one trailing emit.
    clock = 20;
    throttled.push(page(1));
    clock = 40;
    throttled.push(page(2));
    clock = 60;
    throttled.push(page(3));
    expect(emitted).toHaveLength(1);

    clock = 150;
    vi.advanceTimersByTime(150);
    expect(emitted).toHaveLength(2);
    expect(JSON.parse(emitted[1]).progress.completed).toBe(3);

    // Queue another update, then settle before timer fires -> cancelled cleanly.
    clock = 170;
    throttled.push(page(4));
    throttled.finish({ kind: "completed" });
    throttled.finish({ kind: "cancelled" }); // idempotent
    clock = 500;
    vi.advanceTimersByTime(500);
    expect(emitted).toHaveLength(2);
    expect(finishes).toEqual([{ kind: "completed" }]);
  });

  it("flushes stage completed synchronously and stops immediately on abort", () => {
    vi.useFakeTimers();
    let clock = 0;
    const emitted: string[] = [];
    const finishes: unknown[] = [];
    const controller = new AbortController();

    const throttled = createThrottledMcpProgress({
      throttleMs: 150,
      now: () => clock,
      signal: controller.signal,
      emit: (detail) => emitted.push(detail),
      finish: (outcome) => finishes.push(outcome),
    });

    throttled.push({
      stage: "reading",
      completed: 0,
      total: 1,
      stats: { processedRows: 0, sourcePages: 0, cacheHits: 0, elapsedMs: 1, inputBytes: 0 },
    });
    clock = 10;
    throttled.push({
      stage: "completed",
      completed: 1,
      total: 1,
      stats: { processedRows: 5, sourcePages: 1, cacheHits: 0, elapsedMs: 10, inputBytes: 120 },
    });
    expect(emitted).toHaveLength(2);
    expect(JSON.parse(emitted[1]).progress.stage).toBe("completed");

    // A second controller tests abort cancellation.
    const abortEmitted: string[] = [];
    const abortFinishes: unknown[] = [];
    const abortThrottle = createThrottledMcpProgress({
      throttleMs: 150,
      now: () => clock,
      signal: controller.signal,
      emit: (detail) => abortEmitted.push(detail),
      finish: (outcome) => abortFinishes.push(outcome),
    });
    abortThrottle.push({
      stage: "reading",
      completed: 0,
      stats: { processedRows: 0, sourcePages: 0, cacheHits: 0, elapsedMs: 1, inputBytes: 0 },
    });
    clock = 20;
    abortThrottle.push({
      stage: "reading",
      completed: 1,
      stats: { processedRows: 10, sourcePages: 1, cacheHits: 0, elapsedMs: 20, inputBytes: 50 },
    });
    controller.abort();
    clock = 500;
    vi.advanceTimersByTime(500);
    expect(abortEmitted).toHaveLength(1);
    expect(abortFinishes).toEqual([{ kind: "cancelled" }]);
  });
});
