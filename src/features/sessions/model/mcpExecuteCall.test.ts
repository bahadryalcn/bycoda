import { describe, expect, it } from "vitest";
import { extractToolPreview, titleFromToolInput } from "../../../integrations/harness/core/preview";
import { formatNumber, t } from "../../../shared/i18n/core";
import { formatBytes, formatDuration } from "../../../shared/i18n/format";
import { BYWIRE_LABEL } from "../../../shared/model/bycoda-tool-guidance";
import type { Block } from "./session";
import {
  formatMcpExecuteDuration,
  mcpExecuteCall,
  mcpExecuteLabel,
  mcpExecuteMetricItems,
  mcpProgressStage,
} from "./mcpExecuteCall";

function hubExecuteBlock(
  input: Record<string, unknown>,
  result?: unknown,
  status = "completed",
  action = "mcp.execute",
): Block {
  const name = "mcp__bycoda-conversation__conversation_tools_call";
  const rawInput = { id: "conversation:" + action, input };
  const preview = extractToolPreview(
    { title: name, name, kind: "other", rawInput },
    { title: name, name, kind: "other", rawInput },
  );
  if (!preview) throw new Error("Expected a tool preview");
  return {
    id: "mcp-exec",
    role: "tool",
    text: titleFromToolInput(name, "other", rawInput),
    tool: {
      kind: "other",
      status,
      preview: {
        ...preview,
        inspection: { kind: "command", text: `${name}: ${JSON.stringify(rawInput)}` },
      },
      ...(result === undefined
        ? {}
        : { detail: typeof result === "string" ? result : JSON.stringify(result) }),
    },
  };
}

const format = { formatNumber, formatBytes, formatDuration };

describe("mcpExecuteCall", () => {
  it("recognizes only a qualified ByWire shortcut and extracts its sources", () => {
    const block = hubExecuteBlock({}, undefined, "running");
    const tool = block.tool!;
    const title = "mcp__bycoda-conversation__bywire";
    const rawInput = {
      reads: {
        issues: { server: "bycoda:jira", tool: "list" },
        alerts: "ops/events#items",
        other: "bycoda:github/list",
      },
      code: "private-code",
    };
    const preview = extractToolPreview(
      { name: title, title, kind: "other", rawInput },
      { name: title, title, kind: "other", rawInput },
    );
    expect(preview?.inspection?.text).not.toContain("private-code");
    const direct = { ...block, text: title, tool: { ...tool, title, preview, detail: undefined } };
    expect(mcpExecuteCall(direct, true)?.sources).toEqual([
      { server: "bycoda:jira", tool: "list" },
      { server: "ops", tool: "events" },
      { server: "bycoda:github", tool: "list" },
    ]);
    expect(
      mcpExecuteCall(
        { ...direct, text: "bywire", tool: { ...tool, title: "bywire", preview: undefined } },
        true,
      ),
    ).toBeUndefined();

    const fusedCallInput = {
      call: "ops/events#items",
      groupBy: "kind",
      code: "private-code",
    };
    const fusedPreview = extractToolPreview(
      { name: "mcp__bywire__bywire", title: "mcp__bywire__bywire", rawInput: fusedCallInput },
      { name: "mcp__bywire__bywire", title: "mcp__bywire__bywire", rawInput: fusedCallInput },
    );
    expect(fusedPreview?.inspection?.text).not.toContain("private-code");
    const fusedBlock = {
      ...block,
      text: "mcp__bywire__bywire",
      tool: { ...tool, title: "mcp__bywire__bywire", preview: fusedPreview, detail: undefined },
    };
    expect(mcpExecuteCall(fusedBlock, true)).toMatchObject({
      sources: [{ server: "ops", tool: "events" }],
    });

    for (const nonPlanInput of [
      { search: "stripe" },
      { describe: "stripe/stripe_api_read" },
      { call: "stripe/stripe_api_write", arguments: { amount: 10 }, requestId: "w1" },
    ]) {
      const nonPlanPreview = extractToolPreview(
        { name: title, title, rawInput: nonPlanInput },
        { name: title, title, rawInput: nonPlanInput },
      );
      expect(
        mcpExecuteCall(
          {
            ...block,
            text: title,
            tool: { ...tool, title, preview: nonPlanPreview, detail: undefined },
          },
          true,
        ),
      ).toBeUndefined();
    }
  });
  it("localizes Host progress stages and preserves provider-specific labels", () => {
    expect(mcpProgressStage("reading", t)).toBe(t("Reading…"));
    expect(mcpProgressStage("processing", t)).toBe(t("Working…"));
    expect(mcpProgressStage("completed", t)).toBe(t("Completed"));
    expect(mcpProgressStage("Page 2", t)).toBe("Page 2");
  });
  it("labels a running ByWire template by name", () => {
    const input = { operation: "run", name: "daily" };
    const call = mcpExecuteCall(hubExecuteBlock(input, undefined, "running", "mcp.templates"));
    expect(mcpExecuteLabel(call!)).toBe(`${BYWIRE_LABEL} · mcp.templates · daily`);
  });
  it("recognizes workflow read and write steps without showing their arguments", () => {
    const input = {
      steps: [
        { name: "lookup", plan: { sources: [{ server: "github", tool: "list" }] } },
        {
          name: "edit",
          write: { server: "jira", tool: "update", arguments: { secret: "private" } },
        },
      ],
    };
    const call = mcpExecuteCall(hubExecuteBlock(input, undefined, "running", "mcp.workflow"));
    expect(mcpExecuteLabel(call!)).toBe(`${BYWIRE_LABEL} · mcp.workflow`);
    expect(call).toMatchObject({
      workflow: true,
      sources: [
        { server: "github", tool: "list" },
        { server: "jira", tool: "update" },
      ],
    });
    expect(JSON.stringify(call)).not.toContain("private");
  });
  it("extracts actual stats and result metrics from an untrusted mcp.execute envelope without inventing missing fields", () => {
    const block = hubExecuteBlock(
      {
        includeStats: true,
        sources: [
          { server: "github", tool: "list_issues", arguments: {}, requestId: "r1", stream: true },
        ],
      },
      {
        untrusted: true,
        source: "mcp-server",
        data: {
          stats: {
            processedRows: 240,
            sourcePages: 3,
            cacheHits: 1,
            elapsedMs: 420,
            inputBytes: 8192,
            outputBytes: 1024,
          },
          matched: 12,
          total: 12,
          rows: [{ id: 1 }, { id: 2 }],
          hasMore: true,
          transformApplied: true,
        },
      },
    );

    const parsed = mcpExecuteCall(block);
    expect(parsed).toEqual({
      phase: "completed",
      sources: [{ server: "github", tool: "list_issues" }],
      streaming: true,
      returnedRows: 2,
      matched: 12,
      total: 12,
      hasMore: true,
      transformApplied: true,
      stats: {
        processedRows: 240,
        sourcePages: 3,
        cacheHits: 1,
        elapsedMs: 420,
        inputBytes: 8192,
        outputBytes: 1024,
      },
    });
    expect(mcpExecuteLabel(parsed!)).toBe(`${BYWIRE_LABEL} · github/list_issues`);

    const metrics = mcpExecuteMetricItems(parsed!, t, format);
    expect(metrics.map((item) => [item.key, item.value])).toEqual([
      ["processedRows", "240"],
      ["total", "12"],
      ["sourcePages", "3"],
      ["cacheHits", "1"],
      ["elapsedMs", formatMcpExecuteDuration(420, format)],
      ["inputBytes", "8 KB"],
      ["outputBytes", "1 KB"],
      ["hasMore", ""],
    ]);
  });

  it("omits absent stats instead of inventing zero or estimated values", () => {
    const block = hubExecuteBlock(
      { sources: [{ server: "jira", tool: "search", arguments: {}, requestId: "r1" }] },
      {
        untrusted: true,
        source: "mcp-server",
        data: {
          matched: 5,
          total: 5,
          rows: [{ key: "PROJ-1" }, { key: "PROJ-2" }],
          hasMore: false,
        },
      },
    );
    const parsed = mcpExecuteCall(block)!;
    expect(parsed.stats).toBeUndefined();
    expect(mcpExecuteMetricItems(parsed, t, format).map((item) => [item.key, item.value])).toEqual([
      ["rows", "2 of 5"],
    ]);

    const partialStats = hubExecuteBlock(
      { sources: [{ server: "jira", tool: "search", arguments: {}, requestId: "r2" }] },
      {
        untrusted: true,
        source: "mcp-server",
        data: {
          stats: { processedRows: 0, elapsedMs: 1500, sourcePages: -1, inputBytes: Number.NaN },
          rows: [],
          total: 0,
          hasMore: false,
        },
      },
    );
    const partial = mcpExecuteCall(partialStats)!;
    expect(partial.stats).toEqual({ processedRows: 0, elapsedMs: 1500 });
    expect(mcpExecuteMetricItems(partial, t, format).map((item) => [item.key, item.value])).toEqual(
      [
        ["processedRows", "0"],
        ["elapsedMs", "1s"],
      ],
    );
  });

  it("tracks running state without reading request arguments as output stats, and surfaces actual live progress when present", () => {
    const runningNoProgress = hubExecuteBlock(
      {
        includeStats: true,
        sources: [{ server: "github", tool: "list_prs", arguments: {}, requestId: "r1" }],
      },
      '{"id":"conversation:mcp.execute","input":{"includeStats":true}}',
      "in_progress",
    );
    expect(mcpExecuteCall(runningNoProgress)).toEqual({
      phase: "running",
      sources: [{ server: "github", tool: "list_prs" }],
    });

    const runningWithProgress = hubExecuteBlock(
      { sources: [{ server: "github", tool: "list_prs", arguments: {}, requestId: "r1" }] },
      {
        progress: {
          stage: "Streaming pages",
          completed: 2,
          total: 5,
          stats: { processedRows: 120, sourcePages: 2 },
        },
      },
      "running",
    );
    expect(mcpExecuteCall(runningWithProgress)).toEqual({
      phase: "running",
      sources: [{ server: "github", tool: "list_prs" }],
      stats: { processedRows: 120, sourcePages: 2 },
      progress: {
        stage: "Streaming pages",
        completed: 2,
        total: 5,
        stats: { processedRows: 120, sourcePages: 2 },
      },
    });
  });

  it("distinguishes stopped, cancelled, interrupted and failed outcomes", () => {
    expect(mcpExecuteCall(hubExecuteBlock({}, undefined, "stopped"))?.phase).toBe("stopped");
    expect(mcpExecuteCall(hubExecuteBlock({}, undefined, "cancelled"))?.phase).toBe("cancelled");
    expect(mcpExecuteCall(hubExecuteBlock({}, undefined, "canceled"))?.phase).toBe("cancelled");
    expect(mcpExecuteCall(hubExecuteBlock({}, undefined, "interrupted"))?.phase).toBe(
      "interrupted",
    );

    const failed = mcpExecuteCall(
      hubExecuteBlock({}, "MCP plan deadline exceeded.\nstack line", "failed"),
    );
    expect(failed?.phase).toBe("failed");
    expect(failed?.error).toBe("MCP plan deadline exceeded.\nstack line");

    const payloadError = mcpExecuteCall(
      hubExecuteBlock(
        {},
        {
          untrusted: true,
          source: "mcp-server",
          data: { isError: true, error: "MCP read failed." },
        },
        "completed",
      ),
    );
    expect(payloadError?.phase).toBe("failed");
    expect(payloadError?.error).toBe("MCP read failed.");
  });

  it("recognizes transform-routed external Hub calls that return mcp.execute output and ignores unrelated tools", () => {
    const transformed: Block = {
      id: "ext",
      role: "tool",
      text: "MCP Tool conversation_tools_call",
      tool: {
        kind: "other",
        status: "completed",
        detail: JSON.stringify({
          untrusted: true,
          source: "mcp-server",
          data: {
            transformApplied: true,
            matched: 3,
            total: 3,
            rows: [{ name: "a" }],
            hasMore: false,
            stats: { processedRows: 10, elapsedMs: 18 },
          },
        }),
      },
    };
    expect(mcpExecuteCall(transformed)).toMatchObject({
      phase: "completed",
      transformApplied: true,
      returnedRows: 1,
      stats: { processedRows: 10, elapsedMs: 18 },
    });

    expect(
      mcpExecuteCall({
        id: "shell",
        role: "tool",
        text: "git status",
        tool: {
          kind: "shell",
          status: "completed",
          detail: '{"rows":[],"stats":{"processedRows":1}}',
        },
      }),
    ).toBeUndefined();

    expect(
      mcpExecuteCall({
        ...hubExecuteBlock({}, undefined, "pending"),
        approval: { requestId: 7 },
      }),
    ).toBeUndefined();
  });
});
