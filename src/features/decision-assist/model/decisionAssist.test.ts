import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DECISION_ASSIST_MAX_CHOICES,
  DECISION_ASSIST_MAX_STATE_BYTES,
  isValidDecisionChoiceId,
  maskPathsAndEmails,
  prepareDecisionAssistState,
  redactSensitiveState,
  sanitizeDecisionAssistChoices,
  sanitizeDecisionAssistChoicesWithMeta,
  utf8ByteLength,
} from "./decisionAssistTypes";
import { parseDecisionAssistResponse, requestDecisionAssist } from "./decisionAssistClient";
import {
  buildCompletionAssistDraft,
  buildContextAssistDraft,
  buildErrorAssistDraft,
  buildGitAssistDraft,
  buildLoopAssistDraft,
  buildMcpAssistDraft,
  buildModelAssistDraft,
  buildNotificationAssistDraft,
  buildSessionAssistDraft,
  buildVisualAssistDraft,
  detectRepeatedAgentActions,
} from "./decisionBuilders";

const rpcMocks = vi.hoisted(() => ({
  localHostRequest: vi.fn(),
  remoteMachineFor: vi.fn(),
  remoteRequest: vi.fn(),
}));

vi.mock("../../connections/public/localHost", () => ({
  localHostRequest: rpcMocks.localHostRequest,
}));

vi.mock("../../connections/public/connections", () => ({
  remoteMachineFor: rpcMocks.remoteMachineFor,
  remoteRequest: rpcMocks.remoteRequest,
}));

vi.mock("../../connections/public/remoteProjects", () => ({
  parseRemotePath: (cwd: string) =>
    cwd.startsWith("remote://")
      ? { environmentId: "env-remote-1", hostPath: cwd.replace("remote://env-remote-1", "") }
      : null,
}));

describe("decisionAssistTypes", () => {
  it("redacts auth tokens, bearer headers, JWTs, URL credentials, and secret key-value fields", () => {
    const raw = [
      "Authorization: Bearer super_secret_bearer_token_12345",
      "token=sk-proj-abcdefghijklmnopqrstuvwxyz123456",
      "ghp_1234567890abcdef1234567890abcdef1234",
      "https://alice:hunter2@api.example.com/v1/test",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
      "cookie: session_id=abc123def456",
    ].join("\n");

    const { text, redactedCount } = redactSensitiveState(raw);
    expect(redactedCount).toBeGreaterThanOrEqual(5);
    expect(text).not.toContain("super_secret_bearer_token_12345");
    expect(text).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz");
    expect(text).not.toContain("ghp_1234567890");
    expect(text).not.toContain("hunter2");
    expect(text).not.toContain("dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U");
    expect(text).not.toContain("session_id=abc123def456");
  });

  it("redacts URL query tokens and AWS keys without double-redacting Bearer headers", () => {
    const raw = [
      "Authorization: Bearer super_secret_bearer_token_12345",
      "https://app.local/cb?token=secret_query_tok&page=2",
      "key=AKIAIOSFODNN7EXAMPLE",
    ].join("\n");
    const { text, redactedCount } = redactSensitiveState(raw);
    expect(redactedCount).toBe(3);
    expect(text).toContain("Authorization: Bearer [REDACTED_TOKEN]");
    expect(text).toContain("https://app.local/cb?token=[REDACTED]&page=2");
    expect(text).not.toContain("secret_query_tok");
    expect(text).not.toContain("AKIAIOSFODNN7EXAMPLE");
  });

  it("masks user home paths (both slash styles) and email addresses on demand", () => {
    const masked = maskPathsAndEmails(
      "See /Users/alice/work/app.ts, C:\\Users\\alice\\repo\\a.ts, and C:/Users/alice/repo/b.ts; contact alice@example.com",
    );
    expect(masked).not.toContain("alice");
    expect(masked.match(/\[USER_HOME\]/g)).toHaveLength(3);
    expect(masked).toContain("[REDACTED_EMAIL]");
  });

  it("tracks choice redactions and preserves builder redaction counts for preview parity", () => {
    const sanitized = sanitizeDecisionAssistChoicesWithMeta({
      opt_a: "Use Bearer secret_choice_token_9999",
      opt_b: "Safe option",
    });
    expect(sanitized.redactedCount).toBe(1);
    expect(sanitized.choices.opt_a).not.toContain("secret_choice_token_9999");

    const errorDraft = buildErrorAssistDraft({
      errorText: "HTTP 401 Authorization: Bearer secret_leak_abc12345",
      canRetry: false,
      labels: {
        transientRetry: "Retry",
        authOrQuota: "Auth",
        contextOverflow: "Compact",
        toolOrWorkspace: "Tool",
        promptOrModel: "Model",
      },
    });
    expect(errorDraft.redactedCount).toBeGreaterThanOrEqual(1);
    expect(errorDraft.state).not.toContain("secret_leak_abc12345");
  });

  it("does not flag normal multi-file tool calls as repeated agent loops", () => {
    const normalBlocks = [
      {
        role: "tool",
        text: "Read",
        tool: { title: "read_file", status: "ok", preview: { path: "a.ts" } },
      },
      {
        role: "tool",
        text: "Read",
        tool: { title: "read_file", status: "ok", preview: { path: "b.ts" } },
      },
      {
        role: "tool",
        text: "Read",
        tool: { title: "read_file", status: "ok", preview: { path: "c.ts" } },
      },
    ];
    expect(detectRepeatedAgentActions(normalBlocks).hasLoop).toBe(false);

    const sameTargetBlocks = [
      {
        role: "tool",
        text: "Read",
        tool: { title: "read_file", status: "ok", preview: { path: "a.ts" } },
      },
      {
        role: "tool",
        text: "Read",
        tool: { title: "read_file", status: "ok", preview: { path: "a.ts" } },
      },
    ];
    expect(detectRepeatedAgentActions(sameTargetBlocks).hasLoop).toBe(true);

    const twoUntargetedOk = [
      { role: "tool", text: "Run", tool: { title: "bash", status: "ok" } },
      { role: "tool", text: "Run", tool: { title: "bash", status: "ok" } },
    ];
    expect(detectRepeatedAgentActions(twoUntargetedOk).hasLoop).toBe(false);

    const threeUntargetedOk = [
      ...twoUntargetedOk,
      { role: "tool", text: "Run", tool: { title: "bash", status: "ok" } },
    ];
    expect(detectRepeatedAgentActions(threeUntargetedOk).hasLoop).toBe(true);
  });

  it("reads only the tail of a long transcript for repeated actions", () => {
    let reads = 0;
    const blocks = Array.from({ length: 2000 }, (_, index) => ({
      get role() {
        reads++;
        return index % 2 ? "assistant" : "tool";
      },
      text: "Run",
      tool: { title: "bash", status: "ok", preview: { path: String(index) } },
    }));
    expect(detectRepeatedAgentActions(blocks).recentTools).toHaveLength(8);
    expect(reads).toBeLessThanOrEqual(40);
  });

  it("bounds state to 16 KiB UTF-8 bytes without breaking multi-byte characters", () => {
    const long = "ğüşöçı👩🏽‍💻 ".repeat(4000);
    const prepared = prepareDecisionAssistState(long);
    expect(prepared.truncated).toBe(true);
    expect(prepared.bytes).toBeLessThanOrEqual(DECISION_ASSIST_MAX_STATE_BYTES);
    expect(utf8ByteLength(prepared.state)).toBe(prepared.bytes);
  });

  it("validates 2..32 ASCII choice IDs", () => {
    expect(isValidDecisionChoiceId("continue_existing")).toBe(true);
    expect(isValidDecisionChoiceId("bad id with spaces")).toBe(false);
    expect(isValidDecisionChoiceId("türkçe")).toBe(false);
    expect(() => sanitizeDecisionAssistChoices({ only_one: "One" })).toThrow();

    const many: Record<string, string> = {};
    for (let i = 0; i < 40; i += 1) many[`choice_${i}`] = `Option ${i}`;
    const sanitized = sanitizeDecisionAssistChoices(many);
    expect(Object.keys(sanitized)).toHaveLength(DECISION_ASSIST_MAX_CHOICES);
  });
});

describe("decisionAssistClient", () => {
  beforeEach(() => {
    rpcMocks.localHostRequest.mockReset();
    rpcMocks.remoteMachineFor.mockReset();
    rpcMocks.remoteRequest.mockReset();
  });

  it("calls decision.assist via localHostRequest for local workspaces with redacted state", async () => {
    rpcMocks.localHostRequest.mockResolvedValueOnce({
      choice: "start_new",
      confidence: 0.91,
      status: "ok",
    });

    const result = await requestDecisionAssist({
      cwd: "G:/Projects/demo",
      request: {
        kind: "session",
        state: "Authorization: Bearer secret_token_123456\nTurns: 20",
        choices: {
          continue_existing: "Continue here",
          start_new: "Start a new session",
        },
      },
    });

    expect(result).toEqual({ choice: "start_new", confidence: 0.91, status: "ok" });
    expect(rpcMocks.localHostRequest).toHaveBeenCalledTimes(1);
    const [method, payload, userInitiated] = rpcMocks.localHostRequest.mock.calls[0];
    expect(method).toBe("decision.assist");
    expect(userInitiated).toBe(true);
    expect(payload.state).not.toContain("secret_token_123456");
  });

  it("keeps dynamic identifiers local and scrubs secrets from candidate labels", async () => {
    rpcMocks.localHostRequest.mockResolvedValueOnce({
      choice: "option_0",
      confidence: 0.93,
      status: "ok",
    });
    const result = await requestDecisionAssist({
      request: {
        kind: "context",
        state: "Add relevant context",
        choices: { file_private_path: "Bearer fake_secret_123456", keep: "ü".repeat(500) },
      },
    });
    const payload = rpcMocks.localHostRequest.mock.calls[0][1];
    expect(JSON.stringify(payload)).not.toContain("private_path");
    expect(JSON.stringify(payload)).not.toContain("fake_secret");
    expect(new TextEncoder().encode(payload.choices.keep).length).toBeLessThanOrEqual(440);
    expect(result.choice).toBe("file_private_path");
  });

  it("calls decision.assist via remoteRequest when machineId or remote cwd is provided", async () => {
    rpcMocks.remoteRequest.mockResolvedValueOnce({
      choice: "create_fix_task",
      confidence: 0.86,
      status: "ok",
    });

    const direct = await requestDecisionAssist({
      machineId: "m-1",
      request: {
        kind: "git",
        state: "Branch: feat/fix",
        choices: { create_fix_task: "Fix task", commit_directly: "Commit" },
      },
    });
    expect(direct.choice).toBe("create_fix_task");
    expect(rpcMocks.remoteRequest).toHaveBeenCalledWith(
      "m-1",
      "decision.assist",
      expect.objectContaining({ kind: "git" }),
      false,
      true,
    );

    rpcMocks.remoteMachineFor.mockResolvedValueOnce({
      id: "m-remote",
      environmentId: "env-remote-1",
    });
    rpcMocks.remoteRequest.mockResolvedValueOnce({
      choice: null,
      confidence: 0.4,
      status: "below_threshold",
    });

    const remote = await requestDecisionAssist({
      cwd: "remote://env-remote-1/srv/repo",
      request: {
        kind: "git",
        state: "Branch: main",
        choices: { create_fix_task: "Fix task", commit_directly: "Commit" },
      },
    });
    expect(remote).toEqual({ choice: null, confidence: 0.4, status: "below_threshold" });
    expect(rpcMocks.remoteRequest).toHaveBeenLastCalledWith(
      "m-remote",
      "decision.assist",
      expect.objectContaining({ kind: "git" }),
      false,
      true,
      "env-remote-1",
    );
  });

  it("rejects unknown choice IDs returned by the host as below_threshold", () => {
    const parsed = parseDecisionAssistResponse(
      { choice: "invented_choice", confidence: 0.99, status: "ok" },
      { a: "Alpha", b: "Beta" },
    );
    expect(parsed).toEqual({ choice: null, confidence: 0.99, status: "below_threshold" });
  });
});

describe("decisionBuilders", () => {
  it("builds valid 2..32 ASCII choice drafts for all 10 contextual kinds", () => {
    const models = [
      { id: "claude:haiku-4.5", harness: "claude" as const, name: "Haiku 4.5", free: false },
      {
        id: "claude:opus-4.6",
        harness: "claude" as const,
        name: "Opus 4.6",
        contextWindow: 200000,
      },
    ];
    const modelResult = buildModelAssistDraft({
      currentHarness: "claude",
      currentModelId: "claude:opus-4.6",
      models,
      draftText: "Rename one variable",
      contextUsage: { used: 1200, window: 200000 },
      sessionUsage: { costUsd: 0.12 },
    });
    expect(modelResult.draft.kind).toBe("model");
    expect(Object.keys(modelResult.draft.choices)).toHaveLength(2);

    const sessionDraft = buildSessionAssistDraft({
      sessionTitle: "Auth cleanup",
      harness: "claude",
      model: "claude:sonnet-4.6",
      blocks: [
        { role: "user", text: "Fix login" },
        { role: "assistant", text: "Done" },
      ],
      draftText: "Now refactor billing",
      contextUsage: { used: 160000, window: 200000 },
      canCompact: true,
      labels: { continueExisting: "Continue", startNew: "New session", compactFirst: "Compact" },
    });
    expect(sessionDraft.kind).toBe("session");
    expect(Object.keys(sessionDraft.choices)).toEqual([
      "continue_existing",
      "start_new",
      "compact_first",
    ]);

    const errorDraft = buildErrorAssistDraft({
      errorText: "HTTP 429 Bearer secret_abc_12345678",
      harness: "claude",
      model: "claude:sonnet-4.6",
      canRetry: true,
      labels: {
        transientRetry: "Retry",
        authOrQuota: "Account",
        contextOverflow: "Compact",
        toolOrWorkspace: "Workspace",
        promptOrModel: "Prompt",
      },
    });
    expect(errorDraft.state).not.toContain("secret_abc_12345678");
    expect(Object.keys(errorDraft.choices).length).toBe(5);

    const loopBlocks = [
      {
        role: "tool",
        text: "Read file",
        tool: { title: "read_file", status: "error", preview: { path: "a.ts" } },
      },
      {
        role: "tool",
        text: "Read file",
        tool: { title: "read_file", status: "error", preview: { path: "a.ts" } },
      },
    ];
    expect(detectRepeatedAgentActions(loopBlocks).hasLoop).toBe(true);
    const loopDraft = buildLoopAssistDraft({
      blocks: loopBlocks,
      busy: true,
      harness: "codex",
      labels: {
        stopAndRedirect: "Stop",
        switchModel: "Switch",
        inspectToolOutput: "Inspect",
        continueWaiting: "Wait",
      },
    });
    expect(loopDraft.kind).toBe("loop");
    expect(Object.keys(loopDraft.choices)).toHaveLength(4);

    const completionDraft = buildCompletionAssistDraft({
      task: { id: "t1", title: "Ship patch", status: "review" },
      criteria: [{ criterion: "Tests pass", verdict: "verified", evidence: ["vitest ok"] }],
      canFinishWithFindings: false,
      labels: {
        evidenceSufficient: "Done",
        needsRecheck: "Recheck",
        needsWorkerFollowup: "To do",
      },
    });
    expect(completionDraft.kind).toBe("completion");

    const contextResult = buildContextAssistDraft({
      draftText: "Update button styles",
      attachments: [],
      projectFiles: ["src/Button.tsx", "src/theme.css"],
      blocks: [],
      labels: { keepCurrent: "Keep", compactContext: "Compact" },
    });
    expect(contextResult.draft.kind).toBe("context");
    expect(Object.values(contextResult.filePaths)).toEqual(["src/Button.tsx", "src/theme.css"]);

    const mcpResult = buildMcpAssistDraft({
      draftText: "Query postgres rows",
      harness: "claude",
      servers: [{ provider: "claude", name: "postgres", scope: "project" }],
      noneLabel: "None",
    });
    expect(mcpResult.draft.kind).toBe("mcp");
    expect(Object.keys(mcpResult.draft.choices).length).toBe(2);

    const notifResult = buildNotificationAssistDraft({
      pendingNotices: [{ sessionId: "s1", kind: "approval", label: "Run tests" }],
      historyEntries: [],
      labels: { markAllRead: "Mark read", openSettings: "Settings" },
    });
    expect(notifResult.draft.kind).toBe("notification");
    expect(Object.keys(notifResult.draft.choices).length).toBe(3);

    const gitDraft = buildGitAssistDraft({
      branch: "feat/assist",
      files: [
        { relative: "src/app.ts", status: "modified", staged: false, additions: 10, deletions: 2 },
      ],
      conflicts: [],
      labels: {
        createFixTask: "Fix",
        createReviewTask: "Review",
        createFollowupTask: "Follow up",
        commitDirectly: "Commit",
      },
    });
    expect(gitDraft.kind).toBe("git");

    const visualDraft = buildVisualAssistDraft({
      surface: "browser",
      targetLabel: "http://localhost:5173",
      dimensions: { width: 1280, height: 800 },
      colorScheme: "dark",
      labels: {
        passNoRegression: "Pass",
        investigateLayout: "Layout",
        investigateThemeContrast: "Theme",
        captureFollowupTask: "Follow up",
      },
    });
    expect(visualDraft.kind).toBe("visual");

    for (const draft of [
      modelResult.draft,
      sessionDraft,
      errorDraft,
      loopDraft,
      completionDraft,
      contextResult.draft,
      mcpResult.draft,
      notifResult.draft,
      gitDraft,
      visualDraft,
    ]) {
      expect(utf8ByteLength(draft.state)).toBeLessThanOrEqual(DECISION_ASSIST_MAX_STATE_BYTES);
      expect(Object.keys(draft.choices).length).toBeGreaterThanOrEqual(2);
      expect(Object.keys(draft.choices).length).toBeLessThanOrEqual(DECISION_ASSIST_MAX_CHOICES);
      for (const id of Object.keys(draft.choices)) {
        expect(isValidDecisionChoiceId(id)).toBe(true);
      }
    }
  });
});
