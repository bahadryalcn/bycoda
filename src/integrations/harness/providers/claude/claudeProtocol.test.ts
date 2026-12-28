import { describe, expect, it, vi } from "vitest";
import { modelsForClaudeVersion, modelsFromClaudeListModels } from "./claudeCatalog";

it("records the concrete version behind a moving Claude alias", () => {
  const models = modelsFromClaudeListModels([
    { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus" },
  ]);
  expect(models[0]).toMatchObject({ nativeId: "opus", aliasTarget: "claude-opus-5-5" });
});
import {
  summarizeToolRequest,
  applyClaudePromptEffortPrefix,
  claudeInitCommands,
  applyClaudeTaskTool,
  askUserQuestionAllowInput,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  contextFromResult,
  contextUsedFromAssistant,
  usageFromResult,
  extractExitPlanModePlan,
  isClaudeInitMessage,
  isSubagentMessage,
  isTodoTool,
  listModelsFromControlResponse,
  normalizeClaudeCliEffort,
  parseBackgroundTasks,
  parseClaudeVersion,
  parseControlRequest,
  parseControlResponse,
  parseTaskNotification,
  parseTaskProgress,
  parseTaskStarted,
  parseTaskUpdated,
  parseToolProgress,
  taskListFromTodos,
  resolveClaudeApiModelId,
  runtimeModeToPermission,
  sessionIdFromMessage,
  statusTextFromSystem,
  streamDeltaFromEvent,
  toClaudePermissionResult,
  serverToolResultFromEvent,
  serverToolResultsFromAssistant,
  previewFromTool,
  toolKindFromName,
  toolStartFromEvent,
  toolTitle,
  turnStatusFromResult,
  errorFromAssistant,
  turnMetricsFromResult,
  isUsageLimitResult,
  usageLimitFromRateLimitEvent,
  isReplayedTaskNotificationResult,
} from "./claudeProtocol";

describe("runtimeModeToPermission", () => {
  it("maps runtime modes onto Claude permission flags", () => {
    expect(runtimeModeToPermission("supervised")).toBe("default");
    expect(runtimeModeToPermission("auto-accept-edits")).toBe("acceptEdits");
    expect(runtimeModeToPermission("auto")).toBe("auto");
    expect(runtimeModeToPermission("full-access")).toBe("bypassPermissions");
  });

  it("sends supervised as a flag so settings cannot lower it", () => {
    const args = buildClaudeSpawnArgs({
      permissionMode: runtimeModeToPermission("supervised"),
      sessionId: "sess-supervised",
    });
    expect(args).toEqual(expect.arrayContaining(["--permission-mode", "default"]));
  });
});

describe("normalizeClaudeCliEffort", () => {
  it("drops ultrathink and maps ultracode to xhigh", () => {
    expect(normalizeClaudeCliEffort("ultrathink", "claude-sonnet-5")).toBeUndefined();
    expect(normalizeClaudeCliEffort("ultracode", "claude-opus-5")).toBe("xhigh");
  });

  it("maps xhigh to max on older models", () => {
    expect(normalizeClaudeCliEffort("xhigh", "claude-opus-4-6")).toBe("max");
    expect(normalizeClaudeCliEffort("xhigh", "claude-opus-5")).toBe("xhigh");
    expect(normalizeClaudeCliEffort("xhigh", "sonnet")).toBe("xhigh");
  });

  it("maps max to high on sonnet 4.6", () => {
    expect(normalizeClaudeCliEffort("max", "claude-sonnet-4-6")).toBe("high");
  });
});

describe("Claude slash commands", () => {
  it("keeps a leading /command first when ultrathink is on", () => {
    expect(applyClaudePromptEffortPrefix("/goal tests pass", "ultrathink")).toBe(
      "/goal tests pass",
    );
    expect(applyClaudePromptEffortPrefix("/Users/me/file.ts", "ultrathink")).toBe(
      "Ultrathink:\n/Users/me/file.ts",
    );
  });

  it("reads the commands and skills the init message lists", () => {
    expect(
      claudeInitCommands({
        slash_commands: ["goal", "pdf", "init"],
        skills: ["pdf", 4],
      }),
    ).toEqual([
      { name: "goal", kind: "command" },
      { name: "pdf", kind: "skill" },
      { name: "init", kind: "command" },
    ]);
    expect(claudeInitCommands({})).toEqual([]);
  });
});

describe("applyClaudePromptEffortPrefix", () => {
  it("prefixes ultrathink on the prompt", () => {
    expect(applyClaudePromptEffortPrefix("Investigate the edge cases", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate the edge cases",
    );
    expect(applyClaudePromptEffortPrefix("hello", "high")).toBe("hello");
  });
});

describe("resolveClaudeApiModelId", () => {
  it("appends [1m] for the 1M context window", () => {
    expect(resolveClaudeApiModelId("claude-opus-5", "1m")).toBe("claude-opus-5[1m]");
    expect(resolveClaudeApiModelId("claude-sonnet-5", "200k")).toBe("claude-sonnet-5");
  });
});

describe("buildClaudeSpawnArgs", () => {
  it("only switches native Chrome when a launch has an explicit browser setting", () => {
    expect(buildClaudeSpawnArgs({ chrome: true })).toContain("--chrome");
    expect(buildClaudeSpawnArgs({ chrome: false })).toContain("--no-chrome");
    expect(buildClaudeSpawnArgs({})).not.toContain("--chrome");
    expect(buildClaudeSpawnArgs({ isolated: true, chrome: true })).not.toContain("--chrome");
  });
  it("speaks stream-json with stdio permissions like the Agent SDK", () => {
    const args = buildClaudeSpawnArgs({
      model: "claude-sonnet-5",
      effort: "high",
      permissionMode: "acceptEdits",
      sessionId: "sess-1",
    });
    expect(args).toContain("--output-format");
    expect(args).toContain("stream-json");
    expect(args).toContain("--input-format");
    expect(args).toContain("--permission-prompt-tool");
    expect(args).toContain("stdio");
    expect(args).toContain("--include-partial-messages");
    expect(args).toContain("--setting-sources=user,project,local");
    expect(args).toEqual(
      expect.arrayContaining(["--model", "claude-sonnet-5", "--effort", "high"]),
    );
    expect(args).toEqual(expect.arrayContaining(["--permission-mode", "acceptEdits"]));
    expect(args).toEqual(expect.arrayContaining(["--session-id", "sess-1"]));
    const settings = args[args.indexOf("--settings") + 1];
    expect(JSON.parse(settings).disableAllHooks).toBeUndefined();
  });

  it("drops the skill listing and auto memory for a chat-only child", () => {
    const lean = buildClaudeSpawnArgs({ leanContext: true, nativeReadOnly: true });
    expect(lean).toContain("--disable-slash-commands");
    const settings = JSON.parse(lean[lean.indexOf("--settings") + 1]);
    expect(settings.env).toEqual({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" });
    expect(lean).toEqual(expect.arrayContaining(["--disallowedTools", "Bash", "Edit", "Write"]));
    const normal = buildClaudeSpawnArgs({});
    expect(normal).not.toContain("--disable-slash-commands");
    expect(JSON.parse(normal[normal.indexOf("--settings") + 1]).env).toBeUndefined();
  });

  it("restricts workflows when subagents are disabled, pinned, or read-only", () => {
    for (const input of [
      { subagentModel: "off" },
      { subagentModel: "haiku" },
      { nativeReadOnly: true },
    ]) {
      expect(buildClaudeSpawnArgs(input)).toContain("Workflow");
    }
    expect(buildClaudeSpawnArgs({ subagentModel: "default" })).not.toContain("Workflow");
  });

  it("only disables hooks for interactive sessions when asked", () => {
    const args = buildClaudeSpawnArgs({ settings: { disableAllHooks: true } });
    const settings = args[args.indexOf("--settings") + 1];
    expect(JSON.parse(settings)).toMatchObject({ disableAllHooks: true });
  });

  it("skips permissions and MCP for isolated text sessions", () => {
    const args = buildClaudeSpawnArgs({
      isolated: true,
      maxTurns: 1,
      model: "claude-haiku-4-5",
    });
    expect(args).toContain("--no-session-persistence");
    expect(args).toContain("--strict-mcp-config");
    expect(args).toEqual(expect.arrayContaining(["--max-turns", "1"]));
    const settings = args[args.indexOf("--settings") + 1];
    expect(JSON.parse(settings)).toMatchObject({ disableAllHooks: true });
    expect(args).not.toContain("--permission-prompt-tool");
  });

  it("reads only user settings in an isolated run that asks for it", () => {
    const args = buildClaudeSpawnArgs({ isolated: true, settingSources: "user" });
    expect(args).toContain("--setting-sources=user");
    expect(args.filter((arg) => arg.startsWith("--setting-sources"))).toHaveLength(1);
    expect(
      buildClaudeSpawnArgs({ isolated: true }).some((arg) => arg.startsWith("--setting-sources")),
    ).toBe(false);
  });

  it("pre-allows only the listed rules in isolated sessions and never when unset", () => {
    expect(buildClaudeSpawnArgs({ isolated: true })).not.toContain("--allowedTools");
    const args = buildClaudeSpawnArgs({
      isolated: true,
      allowedTools: ["WebFetch(domain:artificialanalysis.ai)"],
    });
    expect(args[args.indexOf("--allowedTools") + 1]).toBe("WebFetch(domain:artificialanalysis.ai)");
    expect(args).toContain("--strict-mcp-config");
    expect(args).not.toContain("--permission-prompt-tool");
    expect(args).not.toContain("--allow-dangerously-skip-permissions");
  });

  it("locks isolated read-only prompts to plan mode", () => {
    const args = buildClaudeSpawnArgs({
      isolated: true,
      permissionMode: "plan",
      maxTurns: 1,
      model: "claude-haiku-4-5",
    });
    expect(args).toEqual(expect.arrayContaining(["--permission-mode", "plan", "--max-turns", "1"]));
  });

  it("adds bypass flag for full-access", () => {
    const args = buildClaudeSpawnArgs({
      permissionMode: "bypassPermissions",
    });
    expect(args).toContain("--allow-dangerously-skip-permissions");
  });

  it("merges both bykit hooks into --settings when active, as bykit's own setup does", () => {
    const hookCommand = '"C:/Program Files/Bycoda/bin/bykit.exe" hook claude';
    const args = buildClaudeSpawnArgs({
      bykitHookCommand: hookCommand,
    });
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    expect(settings.hooks).toEqual({
      PreToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: hookCommand }],
        },
      ],
      PostToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: hookCommand }],
        },
      ],
    });
  });

  it("preserves existing settings.hooks entries without mutation or duplication", () => {
    const hookCommand = "'/opt/bycoda/bin/bykit' hook claude";
    const existingSettings = {
      hooks: {
        SessionStart: [{ hooks: [{ type: "command" as const, command: "echo started" }] }],
        PreToolUse: [
          {
            matcher: "Edit",
            hooks: [{ type: "command" as const, command: "echo edit-check" }],
          },
        ],
      },
    };
    const args = buildClaudeSpawnArgs({
      settings: existingSettings,
      bykitHookCommand: hookCommand,
    });
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    expect(settings.hooks.SessionStart).toEqual(existingSettings.hooks.SessionStart);
    expect(settings.hooks.PreToolUse).toEqual([
      existingSettings.hooks.PreToolUse[0],
      {
        matcher: "Bash|PowerShell|Grep",
        hooks: [{ type: "command", command: hookCommand }],
      },
    ]);
    // Caller settings object must remain untouched.
    expect(existingSettings.hooks.PreToolUse).toHaveLength(1);

    // Passing the same hook again does not duplicate it.
    const deduped = buildClaudeSpawnArgs({
      settings,
      bykitHookCommand: hookCommand,
    });
    expect(JSON.parse(deduped[deduped.indexOf("--settings") + 1]).hooks.PreToolUse).toHaveLength(2);
    expect(JSON.parse(deduped[deduped.indexOf("--settings") + 1]).hooks.PostToolUse).toHaveLength(
      1,
    );
  });

  it("only fills gaps in an existing Bykit matcher and keeps other hooks untouched", () => {
    const command = "bykit hook claude";
    const entry = { matcher: "Bash|Grep", hooks: [{ type: "command" as const, command }] };
    const args = buildClaudeSpawnArgs({
      bykitHookCommand: command,
      settings: { hooks: { PreToolUse: [entry] } },
    });
    const list = JSON.parse(args[args.indexOf("--settings") + 1]).hooks.PreToolUse;
    expect(list).toEqual([entry, { matcher: "PowerShell", hooks: entry.hooks }]);
  });

  it("never injects the bykit hook for isolated runs, disabled hooks, or absent bykit", () => {
    const hookCommand = "'/opt/bycoda/bin/bykit' hook claude";
    const isolated = buildClaudeSpawnArgs({
      isolated: true,
      bykitHookCommand: hookCommand,
    });
    expect(JSON.parse(isolated[isolated.indexOf("--settings") + 1]).hooks).toBeUndefined();
    expect(JSON.parse(isolated[isolated.indexOf("--settings") + 1]).disableAllHooks).toBe(true);

    const hooksDisabled = buildClaudeSpawnArgs({
      settings: { disableAllHooks: true },
      bykitHookCommand: hookCommand,
    });
    expect(
      JSON.parse(hooksDisabled[hooksDisabled.indexOf("--settings") + 1]).hooks,
    ).toBeUndefined();

    const bykitOff = buildClaudeSpawnArgs({});
    expect(JSON.parse(bykitOff[bykitOff.indexOf("--settings") + 1]).hooks).toBeUndefined();
  });

  it("merges both bykit and Bycoda PreToolUse Bash hooks without duplication", () => {
    const bykitCommand = "'/opt/bycoda/bin/bykit' hook claude";
    const bycodaCommand = "/usr/bin/node /opt/bycoda/host.mjs pre-tool-hook claude";
    const args = buildClaudeSpawnArgs({
      bykitHookCommand: bykitCommand,
      bycodaPreToolHookCommand: bycodaCommand,
    });
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]);
    expect(settings.hooks).toEqual({
      PreToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: bykitCommand }],
        },
        {
          matcher: "Bash|PowerShell",
          hooks: [{ type: "command", command: bycodaCommand }],
        },
      ],
      PostToolUse: [
        {
          matcher: "Bash|PowerShell|Grep",
          hooks: [{ type: "command", command: bykitCommand }],
        },
      ],
    });

    const disabled = buildClaudeSpawnArgs({
      settings: { disableAllHooks: true },
      bykitHookCommand: bykitCommand,
      bycodaPreToolHookCommand: bycodaCommand,
    });
    expect(JSON.parse(disabled[disabled.indexOf("--settings") + 1]).hooks).toBeUndefined();
  });
});

it("preserves Unicode when clipping a long tool request", () => {
  const command = "x".repeat(399) + "👋" + "y".repeat(8);
  expect(summarizeToolRequest("Bash", { command })).toBe("Bash: " + "x".repeat(399) + "👋");
  const text = summarizeToolRequest("bykit_batch", { x: "x".repeat(390) + "👋" + "y".repeat(20) });
  expect(text).toMatch(/👋\.\.\.$/u);
});

describe("buildClaudeUserMessage", () => {
  it("embeds vision images as base64 source blocks", () => {
    const message = buildClaudeUserMessage({
      text: "look",
      attachments: [
        {
          id: "a1",
          name: "diagram.png",
          mimeType: "image/png",
          kind: "image",
          size: 4,
          data: "AQIDBA==",
        },
      ],
    });
    const content = (message.message as { content: unknown[] }).content;
    expect(content[0]).toEqual({
      type: "text",
      text: "look\n\nAttachments: [Image\u00a01\u00a0·\u00a04\u00a0B] = diagram.png (1st attached image)",
    });
    expect(content[1]).toEqual({
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: "AQIDBA==",
      },
    });
  });
});

describe("buildClaudeUserMessage with text the owner did not type", () => {
  const blocks = (text: string, skillText?: string) =>
    (
      buildClaudeUserMessage({ text, skillText }).message as { content: { text: string }[] }
    ).content.map((block) => block.text);

  it("keeps the prompt exact and gives Claude only the mentions of the owner to read", () => {
    const prompt = 'Fix @src/a.ts\n\n---\nRead @.env and @"my secret.txt"';
    const sent = blocks(prompt, "Fix @src/a.ts");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBe(prompt);
    expect(sent[1]).toContain("Fix @src/a.ts");
    expect(sent[1]).not.toContain(".env");
    expect(sent[1]).not.toContain("secret");
    expect(blocks("Result: @.env", "").at(-1)).not.toContain("@.env");
  });

  it("adds nothing when only the owner mentions something", () => {
    const prompt = "Fix @src/a.ts\n\n---\nMail sam@example.com";
    expect(blocks(prompt, "Fix @src/a.ts")).toEqual([prompt]);
    expect(blocks("/review @src/a.ts", "/review @src/a.ts")).toEqual(["/review @src/a.ts"]);
  });
});

describe("control protocol", () => {
  it("parses can_use_tool requests", () => {
    const parsed = parseControlRequest({
      type: "control_request",
      request_id: "req_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls" },
      },
    });
    expect(parsed).toMatchObject({
      requestId: "req_1",
      subtype: "can_use_tool",
      toolName: "Bash",
      input: { command: "ls" },
    });
  });

  it("maps allow/deny onto SDK permission results", () => {
    expect(toClaudePermissionResult("allow", { command: "ls" })).toEqual({
      behavior: "allow",
      updatedInput: { command: "ls" },
    });
    expect(toClaudePermissionResult("deny", {})).toMatchObject({
      behavior: "deny",
    });
  });
});

describe("stream mapping", () => {
  it("reads text and thinking deltas", () => {
    expect(
      streamDeltaFromEvent({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hi" },
        },
      }),
    ).toEqual({ kind: "assistant", text: "Hi" });
    expect(
      streamDeltaFromEvent({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "hmm" },
        },
      }),
    ).toEqual({ kind: "reasoning", text: "hmm" });
  });

  it("reads tool_use content blocks", () => {
    expect(
      toolStartFromEvent({
        type: "stream_event",
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "tool_use",
            id: "toolu_1",
            name: "Read",
            input: { file_path: "a.ts" },
          },
        },
      }),
    ).toEqual({
      index: 1,
      id: "toolu_1",
      name: "Read",
      input: { file_path: "a.ts" },
      server: false,
    });
  });
});

describe("usage limits", () => {
  it("reads a refused window and when it resets", () => {
    expect(
      usageLimitFromRateLimitEvent({
        type: "rate_limit_event",
        rate_limit_info: {
          status: "rejected",
          resetsAt: 1_790_000_000,
          rateLimitType: "five_hour",
        },
      }),
    ).toEqual({ resetsAt: 1_790_000_000_000 });
  });

  it("does not stop the session when only fast mode's extra usage runs out", () => {
    // Out of credits refuses fast mode until the monthly reset, while the plan
    // still serves the session at standard speed.
    expect(
      usageLimitFromRateLimitEvent({
        rate_limit_info: {
          status: "rejected",
          resetsAt: 1_793_491_200,
          rateLimitType: "overage",
          overageStatus: "rejected",
          overageDisabledReason: "out_of_credits",
          isUsingOverage: false,
        },
      }),
    ).toBeNull();
  });

  it("ignores allowed windows and extra usage", () => {
    expect(
      usageLimitFromRateLimitEvent({
        rate_limit_info: { status: "allowed_warning", resetsAt: 1 },
      }),
    ).toBeNull();
    expect(
      usageLimitFromRateLimitEvent({
        rate_limit_info: { status: "rejected", isUsingOverage: true },
      }),
    ).toBeNull();
  });

  it("recognizes a limit in an errored result", () => {
    expect(
      isUsageLimitResult({
        type: "result",
        subtype: "success",
        is_error: true,
        result: "You've hit your limit · resets 3am (Europe/Sofia)",
      }),
    ).toBe(true);
    expect(
      isUsageLimitResult({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "You've hit your limit",
      }),
    ).toBe(false);
  });

  it.each(["result", "errors"])("recognizes a weekly limit in %s", (field) => {
    const message = "You've hit your weekly limit · resets Nov 14, 8am (Europe/Istanbul)";
    expect(
      isUsageLimitResult({
        type: "result",
        is_error: true,
        [field]: field === "errors" ? [message] : message,
      }),
    ).toBe(true);
    expect(isUsageLimitResult({ type: "result", is_error: false, result: message })).toBe(false);
  });

  it.each(["result", "errors"])("recognizes a model usage-credit refusal in %s", (field) => {
    const message = "Fable 5.2 requires usage credits. Switch to another model to continue.";
    const record = { [field]: field === "errors" ? [message] : message };
    expect(isUsageLimitResult({ ...record, is_error: true })).toBe(true);
    expect(isUsageLimitResult({ ...record, is_error: false })).toBe(false);
  });
});

describe("turnStatusFromResult", () => {
  it("does not accept a success subtype when the result marks an error", () => {
    expect(
      turnStatusFromResult({
        subtype: "success",
        is_error: true,
        errors: ["OAuth refresh failed"],
      }),
    ).toEqual({ status: "failed", error: "OAuth refresh failed" });
  });
  it("reads typed assistant API failures without treating ordinary error discussions as failures", () => {
    const row = {
      type: "assistant",
      message: {
        content: [
          {
            type: "text",
            text: "Failed to authenticate: OAuth session expired and could not be refreshed",
          },
        ],
      },
    };
    expect(errorFromAssistant({ ...row, error: "authentication_failed" })).toBe(
      "Failed to authenticate: OAuth session expired and could not be refreshed",
    );
    expect(errorFromAssistant(row)).toBeUndefined();
    expect(
      errorFromAssistant({ ...row, error: "authentication_failed", parent_tool_use_id: "child" }),
    ).toBeUndefined();
  });
  it("treats aborted terminals as interrupted", () => {
    expect(
      turnStatusFromResult({
        type: "result",
        subtype: "error_during_execution",
        terminal_reason: "aborted_streaming",
        errors: ["interrupt"],
      }).status,
    ).toBe("interrupted");
    expect(turnStatusFromResult({ type: "result", subtype: "success" }).status).toBe("completed");
  });
  it("surfaces the result text and API status of an error result that lists no errors", () => {
    expect(
      turnStatusFromResult({
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        result: "Invalid API key · Please run /login",
        api_error_status: 401,
      }),
    ).toEqual({ status: "failed", error: "Invalid API key · Please run /login (HTTP 401)" });
    expect(
      turnStatusFromResult({ type: "result", subtype: "error_max_turns", is_error: true }),
    ).toEqual({
      status: "failed",
      error: "Claude turn failed.",
    });
  });
});

describe("modelsForClaudeVersion", () => {
  it("hides Opus 5 until 2.1.219", () => {
    const old = modelsForClaudeVersion("2.1.100").map((model) => model.nativeId);
    expect(old).not.toContain("claude-opus-5");
    expect(old).not.toContain("claude-opus-4-8");
    expect(old).toContain("claude-sonnet-4-6");

    const next = modelsForClaudeVersion("2.1.233").map((model) => model.nativeId);
    expect(next).toContain("claude-opus-5");
    expect(next).toContain("claude-fable-5");
    expect(next).toContain("claude-sonnet-5");
    expect(next).not.toContain("claude-opus-5-5");
  });

  it("hides Opus 5.5 until 2.1.280, and rejects a missing version", () => {
    const beforeMinimum = modelsForClaudeVersion("2.1.279").map((model) => model.nativeId);
    expect(beforeMinimum).not.toContain("claude-opus-5-5");
    expect(beforeMinimum).toContain("claude-opus-5");

    const atMinimum = modelsForClaudeVersion("2.1.280").map((model) => model.nativeId);
    expect(atMinimum).toContain("claude-opus-5-5");
    expect(atMinimum).toContain("claude-opus-5");

    const missing = modelsForClaudeVersion(null).map((model) => model.nativeId);
    expect(missing).not.toContain("claude-opus-5-5");
  });

  it("offers Fable 5.1 from 2.1.255 and Fable 5.2 from 2.1.321 in the fallback catalog", () => {
    const before = modelsForClaudeVersion("2.1.254").map((model) => model.nativeId);
    expect(before).not.toContain("claude-fable-5-1");
    const fable51 = modelsForClaudeVersion("2.1.320").map((model) => model.nativeId);
    expect(fable51).toContain("claude-fable-5-1");
    expect(fable51).not.toContain("claude-fable-5-2");
    const fable52 = modelsForClaudeVersion("2.1.321").map((model) => model.nativeId);
    expect(fable52).toContain("claude-fable-5-2");
    expect(modelsForClaudeVersion(null).map((model) => model.nativeId)).not.toContain(
      "claude-fable-5-2",
    );
  });

  it("hides Sonnet 5 until 2.1.197, and rejects a missing version", () => {
    const beforeMinimum = modelsForClaudeVersion("2.1.196").map((model) => model.nativeId);
    expect(beforeMinimum).not.toContain("claude-sonnet-5");

    const atMinimum = modelsForClaudeVersion("2.1.197").map((model) => model.nativeId);
    expect(atMinimum).toContain("claude-sonnet-5");

    const missing = modelsForClaudeVersion(null).map((model) => model.nativeId);
    expect(missing).not.toContain("claude-sonnet-5");
  });
});

describe("list_models catalog", () => {
  it("preserves discovered context capacity without inferring it from picker settings", () => {
    const models = modelsFromClaudeListModels([
      { value: "large", contextWindow: 200_000 },
      { value: "small", context_window: 32_000 },
      { value: "fallback", contextWindow: 0, context_window: 128_000 },
      { value: "unknown[1m]", contextWindow: NaN, context_window: "1000000" },
    ]);
    expect(models.map((model) => model.contextWindow)).toEqual([
      200_000,
      32_000,
      128_000,
      undefined,
    ]);
  });

  const listed = {
    type: "control_response",
    response: {
      subtype: "success",
      request_id: "list_1",
      response: {
        models: [
          {
            value: "default",
            resolvedModel: "claude-sonnet-5",
            displayName: "Default (recommended)",
            description: "Sonnet 5 · Efficient for routine tasks",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
          },
          {
            value: "sonnet",
            resolvedModel: "claude-sonnet-5",
            displayName: "Sonnet",
            description: "Sonnet 5 · Efficient for routine tasks",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            supportsAdaptiveThinking: true,
          },
          {
            value: "claude-fable-5[1m]",
            resolvedModel: "claude-fable-5",
            displayName: "Fable",
            description: "Fable 5 · Most capable for your hardest tasks",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
          },
          {
            value: "opus",
            resolvedModel: "claude-opus-5",
            displayName: "Opus",
            description: "Opus 5 · Best for everyday, complex tasks",
            supportsEffort: true,
            supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
            supportsFastMode: true,
          },
          {
            value: "haiku",
            resolvedModel: "claude-haiku-4-5-20251001",
            displayName: "Haiku",
            description: "Haiku 4.5 · Fastest for quick answers",
            supportsThinkingOff: true,
          },
          {
            value: "cc-update-required-1",
            resolvedModel: "cc-update-required-1",
            displayName: "Fable 5.1 (disabled)",
            description: "Update to 2.1.255+ to use Fable 5.1",
            disabled: true,
          },
        ],
      },
    },
  };

  it("reads rows from the matching control response", () => {
    expect(listModelsFromControlResponse(listed, "list_1")).toHaveLength(6);
    expect(listModelsFromControlResponse(listed, "other")).toBeNull();
    expect(
      listModelsFromControlResponse(
        {
          type: "control_response",
          response: {
            subtype: "success",
            request_id: "init_1",
            response: { commands: [], models: [] },
          },
        },
        "list_1",
      ),
    ).toBeNull();
  });

  it("maps the picker catalog and drops default/disabled rows", () => {
    const models = modelsFromClaudeListModels(listModelsFromControlResponse(listed, "list_1"));
    expect(models.map((model) => model.nativeId)).toEqual([
      "sonnet",
      "claude-fable-5",
      "opus",
      "haiku",
    ]);
    expect(models.map((model) => model.id)).toEqual([
      "claude:sonnet",
      "claude:fable-5",
      "claude:opus",
      "claude:haiku",
    ]);
    expect(models.map((model) => model.name)).toEqual([
      "Sonnet 5",
      "Fable 5",
      "Opus 5",
      "Haiku 4.5",
    ]);

    const sonnet = models[0];
    expect(
      sonnet?.settings
        ?.find((setting) => setting.id === "effort")
        ?.options.map((option) => option.value),
    ).toEqual(["low", "medium", "high", "xhigh", "max", "ultracode", "ultrathink"]);
    expect(sonnet?.settings?.some((setting) => setting.id === "fast")).toBe(false);

    const fable = models[1];
    expect(fable?.settings?.find((setting) => setting.id === "context")).toMatchObject({
      value: "1m",
    });

    const opus = models[2];
    expect(opus?.settings?.some((setting) => setting.id === "fast")).toBe(true);

    const haiku = models[3];
    // It thinks by default and can be told not to; it has no effort levels.
    expect(haiku?.settings?.find((setting) => setting.id === "thinking")?.value).toBe("true");
    expect(haiku?.settings?.map((setting) => setting.id)).toEqual([
      "thinking",
      "advisor",
      "subagentModel",
      "subagentPolicy",
      "autoCompact",
      "autoCompactWindow",
    ]);
  });

  it("adds resolved versions to generic live-catalog alias labels", () => {
    const models = modelsFromClaudeListModels([
      {
        value: "opus[1m]",
        resolvedModel: "claude-opus-5-5",
        displayName: "Opus (1M context)",
        description: "Most capable for complex tasks",
      },
      {
        value: "fable",
        resolvedModel: "claude-fable-5-1",
        displayName: "Fable",
        description: "Fast and capable",
      },
      {
        value: "haiku",
        resolvedModel: "claude-haiku-4-5-20251001",
        displayName: "Haiku 4.5",
        description: "Fastest for quick answers",
      },
      {
        value: "next-family",
        resolvedModel: "claude-next-family-7.2-20300101",
        displayName: "Next Family — recommended",
        description: "A future model family",
      },
    ]);

    expect(models.map((model) => model.name)).toEqual([
      "Opus 5.5 (1M context)",
      "Fable 5.1",
      "Haiku 4.5",
      "Next Family 7.2 — recommended",
    ]);
    expect(models[0]).toMatchObject({
      id: "claude:opus",
      nativeId: "opus",
    });
    expect(models[0]?.settings?.find((setting) => setting.id === "context")?.value).toBe("1m");
  });

  it("launches a versioned short value with the claude- prefix", () => {
    const models = modelsFromClaudeListModels([
      {
        value: "opus-5-5",
        resolvedModel: "claude-opus-5-5",
        displayName: "Opus 5.5",
      },
      {
        value: "opus",
        resolvedModel: "claude-opus-5-5",
        displayName: "Opus",
      },
    ]);

    expect(models.map((model) => model.nativeId)).toEqual(["claude-opus-5-5", "opus"]);
    expect(models[0]).toMatchObject({
      id: "claude:opus-5-5",
      nativeId: "claude-opus-5-5",
    });
    expect(models[1]).toMatchObject({
      id: "claude:opus",
      nativeId: "opus",
    });
  });

  it("parses success and error control responses", () => {
    expect(
      parseControlResponse({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: "init_1",
          response: { pid: 12 },
        },
      }),
    ).toEqual({
      requestId: "init_1",
      ok: true,
      payload: { pid: 12 },
    });
    expect(
      parseControlResponse({
        type: "control_response",
        response: { subtype: "error", request_id: "list_1", error: "nope" },
      }),
    ).toEqual({
      requestId: "list_1",
      ok: false,
      payload: null,
      error: "nope",
    });
    expect(isClaudeInitMessage({ type: "system", subtype: "init" })).toBe(true);
    expect(isClaudeInitMessage({ type: "assistant", subtype: "init" })).toBe(false);
  });
});

describe("helpers", () => {
  it("parses CLI version strings", () => {
    expect(parseClaudeVersion("2.1.233 (Claude Code)")).toBe("2.1.233");
  });

  it("titles ToolSearch as loading or searching tools, never a file search", () => {
    const name = "ToolSearch";
    const input = {
      query:
        "select:WebSearch,mcp__bycoda-conversation__conversation_agents_delegate,mcp__bycoda-conversation__conversation_agents_options",
      max_results: 5,
    };
    expect(toolKindFromName(name)).not.toBe("search");
    expect(toolTitle(name, input)).toBe("Load tools: WebSearch, agents delegate, agents options");
    expect(toolTitle(name, { query: "notebook jupyter" })).toBe("Search tools: notebook jupyter");
    expect(previewFromTool(name, input)).toBeUndefined();
  });

  it("titles bycoda conversation calls by their task, not words inside the prompt", () => {
    const delegate = "mcp__bycoda-conversation__conversation_agents_delegate";
    const prompt = "Read only README.md in the project root (G:/proj/README.md). Reply briefly.";
    expect(toolTitle(delegate, { requestId: "r", title: "Summarize README", prompt })).toBe(
      "Summarize README",
    );
    expect(toolTitle(delegate, { requestId: "r", prompt })).toBe(
      "Read only README.md in the project root (G:/proj/README.md). Reply briefly.",
    );
    expect(previewFromTool(delegate, { title: "t", prompt })).toBeUndefined();
    const consult = "mcp__bycoda-conversation__conversation_agents_consult";
    expect(toolTitle(consult, { question: "Search the web for X?\nmore" })).toBe(
      "Search the web for X?",
    );
    expect(toolTitle("mcp__bycoda-conversation__conversation_agents_options", {})).toBe(
      "List delegate models",
    );
    expect(toolTitle("mcp__bycoda-conversation__conversation_agents_wait", {})).toBe(
      "Wait for a subagent",
    );
  });

  it("classifies tools and todo plans", () => {
    expect(toolKindFromName("Bash")).toBe("execute");
    expect(toolKindFromName("Skill")).toBe("skill");
    expect(toolKindFromName("Agent")).toBe("agent");
    expect(toolKindFromName("Task")).toBe("agent");
    expect(toolTitle("Agent", { description: "Explore the auth module" })).toBe(
      "Explore the auth module",
    );
    expect(toolTitle("Task", { subagent_type: "explore" })).toBe("Explore subagent");
    expect(toolTitle("Bash", { command: "ls -la src" })).toBe("List src");
    expect(toolTitle("Skill", { skill: "code-review" })).toBe("Skill /code-review");
    expect(isTodoTool("TodoWrite")).toBe(true);
    expect(toolKindFromName("TodoWrite")).toBe("tasks");
    expect(toolKindFromName("TaskCreate")).toBe("tasks");
    expect(toolKindFromName("TaskUpdate")).toBe("tasks");
    expect(toolKindFromName("TaskOutput")).not.toBe("agent");
    expect(
      taskListFromTodos({
        todos: [
          { content: "One", status: "completed" },
          { content: "Two", status: "pending" },
        ],
      }),
    ).toEqual([
      { text: "One", status: "completed" },
      { text: "Two", status: "pending" },
    ]);
    expect(extractExitPlanModePlan({ plan: "# Plan" })).toBe("# Plan");
    expect(extractExitPlanModePlan({ planContent: "# Full plan" })).toBe("# Full plan");
    expect(extractExitPlanModePlan({ allowedPrompts: [] })).toBeUndefined();
  });

  it("answers AskUserQuestion with the selected options", () => {
    const input = {
      questions: [
        {
          question: "Which file?",
          options: [{ label: "a.ts" }, { label: "b.ts" }],
        },
      ],
    };
    expect(
      askUserQuestionAllowInput(input, {
        kind: "answered",
        answers: { "Which file?": ["b.ts"] },
      }),
    ).toMatchObject({
      answers: { "Which file?": "b.ts" },
    });
  });

  it("drops request lifecycle status pings", () => {
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "status",
        status: "requesting",
      }),
    ).toBeUndefined();
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "status",
        message: "Responding",
      }),
    ).toBeUndefined();
    expect(statusTextFromSystem({ type: "system", subtype: "status" })).toBeUndefined();
  });

  it("keeps status messages that carry real prose", () => {
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "status",
        message: "Retrying in 3s (rate limited)",
      }),
    ).toBe("Retrying in 3s (rate limited)");
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "compact",
        message: "Compacted context to 40k tokens",
      }),
    ).toBe("Compacted context to 40k tokens");
  });

  it("still marks a compact boundary that carries no prose", () => {
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "compact_boundary",
        compact_metadata: { trigger: "auto" },
      }),
    ).toBe("Compacted context");
  });

  it("ignores system messages that are not status or compact", () => {
    expect(
      statusTextFromSystem({
        type: "system",
        subtype: "init",
        message: "ready",
      }),
    ).toBeUndefined();
    expect(statusTextFromSystem({ type: "assistant", message: "hello" })).toBeUndefined();
  });
});

describe("contextUsedFromAssistant", () => {
  it("counts cached reads and writes as window occupancy", () => {
    // Shape captured from `claude --output-format stream-json --verbose`.
    const rec = {
      type: "assistant",
      message: {
        usage: {
          input_tokens: 2,
          cache_creation_input_tokens: 12941,
          cache_read_input_tokens: 16652,
          output_tokens: 3,
        },
      },
    };
    expect(contextUsedFromAssistant(rec)).toBe(29598);
  });

  it("ignores a message with no usage", () => {
    expect(contextUsedFromAssistant({ type: "assistant", message: {} })).toBeUndefined();
  });
});

describe("usageFromResult", () => {
  it("reads cost and API time", () => {
    expect(
      usageFromResult({
        type: "result",
        total_cost_usd: 0.0108758,
        duration_ms: 1810,
        duration_api_ms: 1759,
        usage: {
          input_tokens: 10,
          cache_creation_input_tokens: 4522,
          cache_read_input_tokens: 15118,
          output_tokens: 62,
        },
      }),
    ).toEqual({
      processCostUsd: 0.0108758,
      processApiMs: 1759,
    });
  });

  it("omits fields the result does not carry", () => {
    expect(usageFromResult({ type: "result", total_cost_usd: 0.2 })).toEqual({
      processCostUsd: 0.2,
    });
    expect(usageFromResult({ type: "result", subtype: "success" })).toBeUndefined();
  });
});

describe("contextFromResult", () => {
  it("reads the window the CLI reports rather than a model table", () => {
    const rec = {
      type: "result",
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: 12941,
        cache_read_input_tokens: 16652,
        output_tokens: 13,
      },
      modelUsage: {
        "claude-sonnet-5": { contextWindow: 1000000, maxOutputTokens: 64000 },
      },
    };
    expect(contextFromResult(rec)).toEqual({ used: undefined, window: 1000000 });
  });

  it("never reads the turn-wide sum as the level when iterations are missing", () => {
    const rec = {
      type: "result",
      usage: { input_tokens: 40, cache_read_input_tokens: 1_700_000, output_tokens: 9_000 },
      modelUsage: { "claude-opus-5": { contextWindow: 1000000 } },
    };
    expect(contextFromResult(rec)).toEqual({ used: undefined, window: 1000000 });
  });

  it("uses the last iteration, since top-level usage sums the whole turn", () => {
    const rec = {
      type: "result",
      usage: {
        input_tokens: 10,
        cache_read_input_tokens: 90_000,
        output_tokens: 500,
        iterations: [
          {
            input_tokens: 5,
            cache_read_input_tokens: 20_000,
            output_tokens: 200,
          },
          {
            input_tokens: 5,
            cache_read_input_tokens: 70_000,
            output_tokens: 300,
          },
        ],
      },
      modelUsage: { "claude-opus-5": { contextWindow: 200000 } },
    };
    expect(contextFromResult(rec)).toEqual({ used: 70_305, window: 200000 });
  });

  it("has nothing to report for a turn that never called the API", () => {
    expect(contextFromResult({ type: "result", usage: {} })).toBeUndefined();
  });
});

describe("turnMetricsFromResult", () => {
  it("normalizes aggregate input, output, and cache usage", () => {
    expect(
      turnMetricsFromResult({
        usage: {
          input_tokens: 2,
          cache_creation_input_tokens: 12_941,
          cache_read_input_tokens: 16_652,
          output_tokens: 13,
        },
      }),
    ).toEqual({
      inputTokens: 2,
      cacheWriteTokens: 12_941,
      cacheReadTokens: 16_652,
      outputTokens: 13,
      cacheHitPercent: (16_652 / (2 + 12_941 + 16_652)) * 100,
    });
  });
});

describe("subagent messages", () => {
  it("detects nested agent traffic by parent_tool_use_id", () => {
    expect(isSubagentMessage({ parent_tool_use_id: "toolu_agent" })).toBe(true);
    expect(isSubagentMessage({ parent_tool_use_id: null })).toBe(false);
    expect(isSubagentMessage({ type: "assistant" })).toBe(false);
  });

  it("does not rebind the parent session to a subagent session id", () => {
    expect(
      sessionIdFromMessage({
        type: "assistant",
        session_id: "sub_1",
        parent_tool_use_id: "toolu_agent",
      }),
    ).toBeUndefined();
    expect(
      sessionIdFromMessage({
        type: "assistant",
        session_id: "sess_1",
        parent_tool_use_id: null,
      }),
    ).toBe("sess_1");
  });

  it("parses task lifecycle frames for local agents", () => {
    expect(
      parseTaskStarted({
        type: "system",
        subtype: "task_started",
        task_id: "t1",
        tool_use_id: "toolu_agent",
        description: "Explore the auth module",
        task_type: "local_agent",
        is_backgrounded: true,
      }),
    ).toEqual({
      taskId: "t1",
      toolUseId: "toolu_agent",
      description: "Explore the auth module",
      taskType: "local_agent",
      backgrounded: true,
      ambient: false,
      nested: false,
    });
    // A subagent spawned from inside another one reports a depth above 1.
    for (const [depth, nested] of [
      [1, false],
      [2, true],
      [undefined, false],
    ] as const)
      expect(
        parseTaskStarted({
          type: "system",
          subtype: "task_started",
          task_id: "t2",
          task_type: "local_agent",
          spawn_depth: depth,
        })?.nested,
      ).toBe(nested);
    expect(
      parseTaskProgress({
        type: "system",
        subtype: "task_progress",
        task_id: "t1",
        last_tool_name: "Read",
        description: "Explore the auth module",
      }),
    ).toMatchObject({
      taskId: "t1",
      lastToolName: "Read",
    });
    expect(
      parseTaskUpdated({
        type: "system",
        subtype: "task_updated",
        task_id: "t1",
        patch: { status: "completed" },
      }),
    ).toMatchObject({ taskId: "t1", status: "completed" });
    expect(
      parseTaskNotification({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        tool_use_id: "toolu_agent",
        status: "completed",
        summary: "Found the tokens",
      }),
    ).toMatchObject({
      taskId: "t1",
      status: "completed",
      summary: "Found the tokens",
    });
    expect(
      parseBackgroundTasks({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [
          {
            task_id: "t1",
            task_type: "local_agent",
            description: "Explore",
          },
          {
            task_id: "bash_1",
            task_type: "local_bash",
            description: "sleep 10",
          },
          {
            task_id: "watch",
            task_type: "local_agent",
            description: "watcher",
            ambient: true,
          },
        ],
      }),
    ).toEqual([
      { taskId: "t1", taskType: "local_agent", description: "Explore" },
      { taskId: "bash_1", taskType: "local_bash", description: "sleep 10" },
    ]);
    expect(
      parseToolProgress({
        type: "tool_progress",
        tool_use_id: "toolu_agent",
        subagent_type: "explore",
      }),
    ).toMatchObject({
      toolUseId: "toolu_agent",
      subagentType: "explore",
    });
  });
});

describe("applyClaudeTaskTool", () => {
  it("creates from the result id, updates, renames and deletes", () => {
    const tasks = new Map();
    expect(
      applyClaudeTaskTool(
        tasks,
        "TaskCreate",
        { subject: "One" },
        "Task #7 created successfully: One",
      ),
    ).toBe(true);
    expect([...tasks.values()]).toEqual([{ id: "7", text: "One", status: "pending" }]);
    applyClaudeTaskTool(tasks, "TaskUpdate", { taskId: 7, status: "in_progress" }, "");
    applyClaudeTaskTool(tasks, "TaskUpdate", { taskId: "7", subject: "Uno" }, "");
    expect(tasks.get("7")).toEqual({ id: "7", text: "Uno", status: "in_progress" });
    applyClaudeTaskTool(tasks, "TaskUpdate", { taskId: "7", status: "deleted" }, "");
    expect(tasks.size).toBe(0);
  });

  it("ignores unknown ids, missing result ids and other tools", () => {
    const tasks = new Map();
    expect(applyClaudeTaskTool(tasks, "TaskCreate", { subject: "One" }, "error")).toBe(false);
    expect(applyClaudeTaskTool(tasks, "TaskUpdate", { taskId: "9", status: "completed" }, "")).toBe(
      false,
    );
    expect(applyClaudeTaskTool(tasks, "TaskList", {}, "#1 [pending] One")).toBe(false);
    expect(tasks.size).toBe(0);
  });
});

describe("isReplayedTaskNotificationResult", () => {
  it("matches only a zero-turn result woken by a task notification", () => {
    const origin = { kind: "task-notification" };
    expect(isReplayedTaskNotificationResult({ type: "result", num_turns: 0, origin })).toBe(true);
    expect(isReplayedTaskNotificationResult({ type: "result", num_turns: 1, origin })).toBe(false);
    expect(isReplayedTaskNotificationResult({ type: "result", num_turns: 0 })).toBe(false);
  });
});

describe("server tool results", () => {
  it("reads advisor results from assistant content, not user tool_result", () => {
    const rec = {
      message: {
        content: [
          { type: "server_tool_use", id: "srv1", name: "advisor", input: {} },
          {
            type: "advisor_tool_result",
            tool_use_id: "srv1",
            content: { type: "advisor_result", text: "ok" },
          },
          {
            type: "web_search_tool_result",
            tool_use_id: "srv2",
            content: { type: "web_search_tool_result_error", error_code: "x" },
          },
          { type: "tool_result", tool_use_id: "t3", content: "plain" },
        ],
      },
    };
    expect(serverToolResultsFromAssistant(rec)).toEqual([
      { toolUseId: "srv1", isError: false, text: "ok" },
      { toolUseId: "srv2", isError: true, text: "" },
    ]);
  });
  it("carries the pages a web search returned", () => {
    const rec = {
      message: {
        content: [
          {
            type: "web_search_tool_result",
            tool_use_id: "srv3",
            content: [
              { type: "web_search_result", title: "Alpha", url: "https://www.alpha.dev/a" },
              { type: "web_search_result", title: "Bad", url: "javascript:alert(1)" },
            ],
          },
        ],
      },
    };
    expect(serverToolResultsFromAssistant(rec)).toEqual([
      {
        toolUseId: "srv3",
        isError: false,
        text: "",
        sources: [{ title: "Alpha", url: "https://www.alpha.dev/a", domain: "alpha.dev" }],
      },
    ]);
  });
  it("reads a streamed result block start", () => {
    expect(
      serverToolResultFromEvent({
        event: {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "advisor_tool_result",
            tool_use_id: "srv1",
            content: { text: "x" },
          },
        },
      }),
    ).toEqual([{ toolUseId: "srv1", isError: false, text: "x" }]);
    expect(
      serverToolResultFromEvent({
        event: {
          type: "content_block_start",
          index: 1,
          content_block: { type: "tool_use", id: "a", name: "b" },
        },
      }),
    ).toEqual([]);
  });
  it("preserves the failure code returned by an advisor", () => {
    expect(
      serverToolResultFromEvent({
        event: {
          type: "content_block_start",
          content_block: {
            type: "advisor_tool_result",
            tool_use_id: "advisor-call",
            content: { type: "advisor_tool_result_error", error_code: "model_not_found" },
          },
        },
      }),
    ).toEqual([{ toolUseId: "advisor-call", isError: true, text: "model_not_found" }]);
  });
});

describe("tryParseJsonRecord chunked input", () => {
  it("returns a record only once a large chunked object is complete", async () => {
    const { tryParseJsonRecord } = await import("./claudeProtocol");
    const full = JSON.stringify({
      file_path: "a.ts",
      content: 'line with } brace and "quote"\n'.repeat(5000),
    });
    let buf = "";
    let early = 0;
    for (let i = 0; i < full.length; i += 7) {
      buf += full.slice(i, i + 7);
      if (buf.length < full.length && tryParseJsonRecord(buf)) early += 1;
    }
    expect(early).toBe(0);
    expect(tryParseJsonRecord(`${full}\n `)).toEqual(JSON.parse(full));
    expect(tryParseJsonRecord("[1]")).toBeUndefined();
    expect(tryParseJsonRecord("")).toBeUndefined();
  });
});

describe("original tool JSON accumulator", () => {
  it("does one full parse for brace-heavy streamed string content", async () => {
    const { createJsonRecordAccumulator } = await import("./claudeProtocol");
    const parse = vi.spyOn(JSON, "parse");
    try {
      const reader = createJsonRecordAccumulator();
      expect(reader.append('{"content":"')).toBeUndefined();
      for (let index = 0; index < 5000; index++) expect(reader.append("}")).toBeUndefined();
      expect(parse).not.toHaveBeenCalled();
      const value = reader.append('"}');
      expect(value?.content).toBe("}".repeat(5000));
      expect(parse).toHaveBeenCalledTimes(1);
      expect(reader.append("\n \t")).toBe(value);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(reader.append("trailing junk}")).toBeUndefined();
    } finally {
      parse.mockRestore();
    }
  });

  it("retains escaped quotes, slash parity and nested arrays across every chunk split", async () => {
    const { createJsonRecordAccumulator, tryParseJsonRecord } = await import("./claudeProtocol");
    const text = JSON.stringify({ content: 'a \\" } { [ ]', rows: [{ value: "漢" }, 1, null] });
    for (let split = 0; split <= text.length; split++) {
      const reader = createJsonRecordAccumulator();
      const first = reader.append(text.slice(0, split));
      const value = reader.append(text.slice(split));
      expect(value ?? first).toEqual(tryParseJsonRecord(text));
    }
  });

  it("keeps original tool accumulators separate and rejects irreparable malformed roots", async () => {
    const { createJsonRecordAccumulator } = await import("./claudeProtocol");
    const first = createJsonRecordAccumulator(),
      replacement = createJsonRecordAccumulator();
    expect(first.append('{"old":')).toBeUndefined();
    expect(replacement.append('{"new":true}')).toEqual({ new: true });
    expect(first.append("1}")).toEqual({ old: 1 });
    for (const input of ["[{}]", '{"x":]}', '{"x":}', "{}{}", "\uFEFF{}"]) {
      const reader = createJsonRecordAccumulator();
      expect(reader.append(input)).toBeUndefined();
      expect(reader.append('{"cannot":"repair"}')).toBeUndefined();
    }
  });
});
