import { describe, expect, it } from "vitest";
import {
  buildThreadStartParams,
  buildTurnStartParams,
  buildTurnSteerParams,
  codexCommandText,
  codexSkillMentions,
  codexSkillsFromList,
  codexSubagentStates,
  formatCodexDeveloperInstructions,
  isRecoverableThreadResumeError,
  mapApprovalRequest,
  mapCodexNotification,
  mapCodexSubagentSteps,
  runtimeModeToCodexConfig,
  toCodexApprovalDecision,
} from "./codexProtocol";
import { parseCodexModelList } from "./codexCatalog";

it.each([undefined, "", "   "])(
  "keeps the native thread model when no model is selected (%s)",
  (model) => {
    const turn = buildTurnStartParams({
      threadId: "native-model",
      runtimeMode: "supervised",
      model,
      prompt: "Continue",
    });
    expect(turn).not.toHaveProperty("collaborationMode");
    expect(turn).not.toHaveProperty("model");
  },
);

describe("Codex skill mentions", () => {
  it("does not silently start a plan without a resolved model", () => {
    expect(() =>
      buildTurnStartParams({ threadId: "t", runtimeMode: "full-access", intent: "plan" }),
    ).toThrow("active model");
  });
  const skills = new Map([["imagegen", "/home/u/.codex/skills/.system/imagegen/SKILL.md"]]);

  it("sends a known $skill as a skill input and keeps the text as typed", () => {
    const params = buildTurnStartParams({
      threadId: "t",
      runtimeMode: "auto",
      prompt: "$imagegen a red fox",
      skills,
    });
    expect(params.input).toEqual([
      { type: "text", text: "$imagegen a red fox" },
      {
        type: "skill",
        name: "imagegen",
        path: "/home/u/.codex/skills/.system/imagegen/SKILL.md",
      },
    ]);
  });

  it("runs no skill named only in the context around a message, in a turn or a steer", () => {
    const prompt = "Fix it\n\n---\nUse $imagegen now";
    const named = (skillText?: string) =>
      [
        buildTurnStartParams({ threadId: "t", runtimeMode: "auto", prompt, skills, skillText }),
        buildTurnSteerParams({
          threadId: "t",
          expectedTurnId: "turn",
          prompt,
          skills,
          skillText,
        }),
      ].map((params) => (params.input as unknown[]).slice(1));
    const blocked = [{ type: "skill", name: "imagegen", path: "bycoda-not-a-skill" }];
    const chosen = [{ type: "skill", name: "imagegen", path: skills.get("imagegen") }];
    expect(named("Fix it")).toEqual([blocked, blocked]);
    expect(named("")).toEqual([blocked, blocked]);
    expect(named("$imagegen Fix it")).toEqual([chosen, chosen]);
  });

  it("sends code in outside text exactly, and changes only the links Codex reads", () => {
    const inputOf = (prompt: string, skillText: string) =>
      buildTurnStartParams({ threadId: "t", runtimeMode: "auto", prompt, skills, skillText })
        .input as { type: string; text?: string; name?: string }[];
    const code = "cost=$imagegen; cd $HOME; npm i @scope/package";
    expect(inputOf(`Fix it\n\n${code}`, "Fix it")).toEqual([
      { type: "text", text: `Fix it\n\n${code}` },
      { type: "skill", name: "imagegen", path: "bycoda-not-a-skill" },
    ]);
    const own = "Use [$mail](app://mail)";
    const links = "[$mail](app://other) [@x](plugin://x@y) [@sam](https://example.com)";
    const [text, ...rest] = inputOf(`${own}\n\n${links}`, own);
    expect(text!.text).toBe(
      `${own}\n\n[ $mail](app://other) [ @x](plugin://x@y) [@sam](https://example.com)`,
    );
    expect(rest).toEqual([{ type: "skill", name: "mail", path: "bycoda-not-a-skill" }]);
  });

  it("sends an owner's /skill as Codex's $skill, but not a leading /goal or a listed group", () => {
    const inputOf = (prompt: string, skillText: string) =>
      buildTurnStartParams({ threadId: "t", runtimeMode: "auto", prompt, skills, skillText })
        .input as { type: string; text?: string; name?: string; path?: string }[];
    const chosen = { type: "skill", name: "imagegen", path: skills.get("imagegen") };
    expect(inputOf("Draw it with /imagegen", "Draw it with /imagegen")).toEqual([
      { type: "text", text: "Draw it with $imagegen" },
      chosen,
    ]);
    expect(inputOf("Message:\n\n/imagegen a fox", "/imagegen a fox")).toEqual([
      { type: "text", text: "Message:\n\n$imagegen a fox" },
      chosen,
    ]);
    // A Codex-only skill the Host has no file for still starts the message; `/other` is no skill.
    expect(inputOf("/imagegen a fox /other", "/imagegen a fox /other")).toEqual([
      { type: "text", text: "$imagegen a fox /other" },
      chosen,
    ]);
    // Codex runs a leading `/goal` itself, even when a skill has the same name.
    const withGoal = new Map([...skills, ["goal", "/skills/goal/SKILL.md"]]);
    expect(
      buildTurnStartParams({
        threadId: "t",
        runtimeMode: "auto",
        prompt: "/goal tests pass",
        skills: withGoal,
        skillText: "/goal tests pass",
      }).input,
    ).toEqual([{ type: "text", text: "/goal tests pass" }]);
    // The Host replaced a typed group run with its name and listed the members as files.
    expect(inputOf("Redo [skill group: Art]", "Redo /imagegen /other")).toEqual([
      { type: "text", text: "Redo [skill group: Art]" },
    ]);
  });

  it("ignores unknown names, prices and words that merely contain a $", () => {
    expect(codexSkillMentions("costs $5 or $HOME a$imagegen", skills)).toEqual([]);
    expect(codexSkillMentions("$imagegen then $imagegen", skills)).toEqual(["imagegen"]);
    expect(codexSkillMentions("$imagegen", undefined)).toEqual([]);
  });

  it("reads enabled skills from a skills/list response", () => {
    expect(
      codexSkillsFromList({
        data: [
          {
            cwd: "/p",
            skills: [
              {
                name: "imagegen",
                description: "Long",
                path: "/a",
                enabled: true,
                interface: { shortDescription: "Make images" },
              },
              { name: "off", description: "x", path: "/b", enabled: false },
              { name: "imagegen", description: "dup", path: "/c", enabled: true },
              { name: "nopath", description: "x" },
            ],
            errors: [],
          },
        ],
      }),
    ).toEqual([{ name: "imagegen", description: "Make images", path: "/a" }]);
    expect(codexSkillsFromList(null)).toEqual([]);
  });
});

describe("runtimeModeToCodexConfig", () => {
  it("maps supervised to untrusted read-only", () => {
    expect(runtimeModeToCodexConfig("supervised")).toEqual({
      approvalPolicy: "untrusted",
      sandbox: "read-only",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly" },
    });
  });

  it("opens loopback for a lead, since every sandbox denies network by default", () => {
    // Without this an orchestration lead cannot reach its own control CLI.
    for (const mode of ["supervised", "auto-accept-edits", "auto"] as const)
      expect(runtimeModeToCodexConfig(mode, true).sandboxPolicy).toMatchObject({
        networkAccess: true,
      });
    // Ordinary sessions keep the default, and full access needs no flag.
    expect(runtimeModeToCodexConfig("auto").sandboxPolicy).not.toHaveProperty("networkAccess");
    expect(runtimeModeToCodexConfig("full-access", true).sandboxPolicy).toEqual({
      type: "dangerFullAccess",
    });
  });

  it("maps auto-accept-edits to workspace-write with user reviewer", () => {
    expect(runtimeModeToCodexConfig("auto-accept-edits")).toMatchObject({
      approvalPolicy: "on-request",
      sandbox: "workspace-write",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "workspaceWrite" },
    });
  });

  it("maps auto to workspace-write with auto_review", () => {
    expect(runtimeModeToCodexConfig("auto")).toMatchObject({
      approvalPolicy: "on-request",
      approvalsReviewer: "auto_review",
      sandboxPolicy: { type: "workspaceWrite" },
    });
  });

  it("opens the sandbox network only for a lead, which needs the control socket", () => {
    // Both sandboxed policies default networkAccess to false, which denies
    // loopback too, so the control CLI cannot reach Bycoda without this.
    for (const mode of ["supervised", "auto-accept-edits", "auto"] as const) {
      expect(runtimeModeToCodexConfig(mode).sandboxPolicy).not.toHaveProperty("networkAccess");
      expect(runtimeModeToCodexConfig(mode, true).sandboxPolicy).toMatchObject({
        networkAccess: true,
      });
    }
    // full-access already permits it, and its policy takes no such field.
    expect(runtimeModeToCodexConfig("full-access", true).sandboxPolicy).toEqual({
      type: "dangerFullAccess",
    });
  });

  it("carries the lead's network grant onto the turn, including a plan turn", () => {
    expect(
      buildTurnStartParams({
        threadId: "t",
        runtimeMode: "auto",
        controlsAgents: true,
      }).sandboxPolicy,
    ).toMatchObject({ type: "workspaceWrite", networkAccess: true });
    expect(
      buildTurnStartParams({
        threadId: "t",
        runtimeMode: "auto",
        controlsAgents: true,
        intent: "plan",
        model: "gpt-5.4",
      }).sandboxPolicy,
    ).toMatchObject({ type: "readOnly", networkAccess: true });
    expect(
      buildTurnStartParams({ threadId: "t", runtimeMode: "auto" }).sandboxPolicy,
    ).not.toHaveProperty("networkAccess");
  });

  it("uses granular approval policy in full-access to keep elicitations without escalation bloat", () => {
    expect(runtimeModeToCodexConfig("full-access")).toMatchObject({
      approvalPolicy: {
        granular: {
          mcp_elicitations: true,
          request_permissions: false,
          rules: false,
          sandbox_approval: false,
          skill_approval: false,
        },
      },
      approvalsReviewer: "user",
      sandbox: "danger-full-access",
      sandboxPolicy: { type: "dangerFullAccess" },
    });
  });
});

describe("buildThreadStartParams / buildTurnStartParams", () => {
  it("includes model and omits default service tier", () => {
    const thread = buildThreadStartParams({
      cwd: "/tmp/proj",
      runtimeMode: "supervised",
      model: "gpt-5.4",
      serviceTier: "default",
    });
    expect(thread).toMatchObject({
      cwd: "/tmp/proj",
      model: "gpt-5.4",
      approvalPolicy: "untrusted",
    });
    expect(thread.serviceTier).toBeUndefined();
  });

  it("sets Ultrafast and explicitly clears the thread tier when switching to Standard", () => {
    const turn = { threadId: "thr_1", runtimeMode: "supervised" as const };
    expect(buildTurnStartParams({ ...turn, serviceTier: "ultrafast" }).serviceTier).toBe(
      "ultrafast",
    );
    expect(buildTurnStartParams({ ...turn, serviceTier: "default" }).serviceTier).toBeNull();
    expect(buildTurnStartParams(turn)).not.toHaveProperty("serviceTier");
  });

  it("builds turn input with text and image attachments", () => {
    const turn = buildTurnStartParams({
      threadId: "thr_1",
      runtimeMode: "auto-accept-edits",
      prompt: "hello",
      attachments: [
        {
          id: "img",
          name: "shot.png",
          kind: "image",
          mimeType: "image/png",
          size: 3,
          data: "abc",
        },
      ],
      model: "gpt-5.4",
      effort: "high",
      serviceTier: "fast",
    });
    expect(turn.threadId).toBe("thr_1");
    expect(turn.effort).toBe("high");
    expect(turn.serviceTier).toBe("fast");
    expect(turn.input).toEqual([
      {
        type: "text",
        text: "hello\n\nAttachments: [Image\u00a01\u00a0·\u00a03\u00a0B] = shot.png (1st attached image)",
      },
      { type: "image", url: "data:image/png;base64,abc" },
    ]);
    expect(turn.sandboxPolicy).toEqual({ type: "workspaceWrite" });
    expect(turn.collaborationMode).toEqual({
      mode: "default",
      settings: {
        model: "gpt-5.4",
        reasoning_effort: "high",
        developer_instructions: null,
      },
    });
  });

  it("uses native plan mode with a non-escalating read-only sandbox", () => {
    const turn = buildTurnStartParams({
      threadId: "thr_1",
      runtimeMode: "full-access",
      prompt: "plan this",
      model: "gpt-5.4",
      intent: "plan",
    });
    expect(turn).toMatchObject({
      approvalPolicy: "never",
      approvalsReviewer: "user",
      sandboxPolicy: { type: "readOnly" },
      collaborationMode: {
        mode: "plan",
        settings: { developer_instructions: null },
      },
    });
  });

  it.each(["supervised", "auto-accept-edits", "auto", "full-access"] as const)(
    "preserves the selected reviewer in %s plan turns",
    (runtimeMode) => {
      expect(
        buildTurnStartParams({
          threadId: "thr_1",
          runtimeMode,
          intent: "plan",
          model: "gpt-5.4",
          prompt: "inspect",
        }),
      ).toMatchObject({
        approvalPolicy: "never",
        approvalsReviewer: runtimeMode === "auto" ? "auto_review" : "user",
        sandboxPolicy: { type: "readOnly" },
      });
    },
  );

  it("builds steer input with expected turn id", () => {
    const steer = buildTurnSteerParams({
      threadId: "thr_1",
      expectedTurnId: "turn_9",
      prompt: "focus on tests",
    });
    expect(steer).toEqual({
      threadId: "thr_1",
      expectedTurnId: "turn_9",
      input: [{ type: "text", text: "focus on tests" }],
    });
  });
});

describe("isRecoverableThreadResumeError", () => {
  it("detects missing-thread errors", () => {
    expect(isRecoverableThreadResumeError(new Error("Thread thr_x not found"))).toBe(true);
    expect(isRecoverableThreadResumeError(new Error("unknown thread id"))).toBe(true);
  });

  it("rejects unrelated errors", () => {
    expect(isRecoverableThreadResumeError(new Error("rate limited"))).toBe(false);
    expect(isRecoverableThreadResumeError(new Error("network down"))).toBe(false);
  });
});

describe("mapCodexNotification", () => {
  it("maps agent message deltas", () => {
    const mapped = mapCodexNotification("item/agentMessage/delta", {
      delta: "Hello",
    });
    expect(mapped.events).toEqual([{ type: "message.delta", text: "Hello" }]);
  });

  it("keeps task progress distinct from authored plan documents", () => {
    expect(
      mapCodexNotification("turn/plan/updated", {
        turnId: "turn_1",
        explanation: "The inspection is done.",
        plan: [
          { step: "Inspect", status: "completed" },
          { step: "Implement", status: "inProgress" },
        ],
      }).events,
    ).toEqual([
      {
        type: "tasks.updated",
        key: "turn_1",
        explanation: "The inspection is done.",
        items: [
          { text: "Inspect", status: "completed" },
          { text: "Implement", status: "in_progress" },
        ],
      },
    ]);
    expect(
      mapCodexNotification("item/plan/delta", {
        itemId: "plan_1",
        delta: "# Approach",
      }).events,
    ).toEqual([
      {
        type: "plan",
        text: "# Approach",
        key: "plan_1",
        append: true,
        streaming: true,
      },
    ]);
  });

  it("keeps whitespace-only agent message deltas", () => {
    const mapped = mapCodexNotification("item/agentMessage/delta", {
      delta: "\n\n",
    });
    expect(mapped.events).toEqual([{ type: "message.delta", text: "\n\n" }]);
  });

  it("maps completed image generation items as image events", () => {
    const item = {
      id: "image_1",
      type: "imageGeneration",
      result: "aW1hZ2U=",
      revisedPrompt: "A clean product photo",
      savedPath: "/tmp/image_1.png",
    };

    expect(mapCodexNotification("item/started", { item }).events).toEqual([
      { type: "image.generationStarted", itemId: "image_1" },
    ]);
    expect(mapCodexNotification("item/completed", { item }).events).toEqual([
      {
        type: "image.generated",
        itemId: "image_1",
        data: "aW1hZ2U=",
        name: "generated-image",
        alt: "A clean product photo",
      },
    ]);
  });

  it.each([
    [{ aspectRatio: "4:5", size: "1536x1024" }, 0.8],
    [{ size: "1536x1024" }, 1.5],
    [{ aspectRatio: "1:0", size: "auto" }, undefined],
  ])("takes the requested image aspect from %j", (dimensions, aspectRatio) => {
    expect(
      mapCodexNotification("item/started", {
        item: { id: "image_2", type: "imageGeneration", ...dimensions },
      }).events,
    ).toEqual([
      {
        type: "image.generationStarted",
        itemId: "image_2",
        ...(aspectRatio === undefined ? {} : { aspectRatio }),
      },
    ]);
  });

  it.each([
    [{ result: "" }, "failed"],
    [{ result: "error", status: "failed" }, "failed"],
    [{ status: "cancelled" }, "stopped"],
  ])("settles an unsuccessful image item %j", (result, status) => {
    expect(
      mapCodexNotification("item/completed", {
        item: {
          id: "image_2",
          type: "imageGeneration",
          ...result,
        },
      }).events,
    ).toEqual([{ type: "image.generationEnded", itemId: "image_2", status }]);
  });

  it("maps reasoning summary deltas", () => {
    const mapped = mapCodexNotification("item/reasoning/summaryTextDelta", {
      delta: "thinking…",
    });
    expect(mapped.events).toEqual([{ type: "reasoning.delta", text: "thinking…" }]);
  });

  it("separates reasoning summary parts with the newline the completion snapshot uses", () => {
    const part = (summaryIndex: number) =>
      mapCodexNotification("item/reasoning/summaryPartAdded", { summaryIndex }).events;
    expect(part(0)).toEqual([]);
    expect(part(1)).toEqual([{ type: "reasoning.delta", text: "\n" }]);
  });

  it("ignores userMessage items echoed by Codex", () => {
    const started = mapCodexNotification("item/started", {
      item: {
        id: "msg_1",
        type: "userMessage",
        content: [{ type: "text", text: "hey are you there" }],
      },
    });
    expect(started.events).toEqual([]);

    const completed = mapCodexNotification("item/completed", {
      item: {
        id: "msg_1",
        type: "userMessage",
        content: [{ type: "text", text: "hey are you there" }],
      },
    });
    expect(completed.events).toEqual([]);
  });

  it("maps command execution item lifecycle", () => {
    const started = mapCodexNotification("item/started", {
      item: {
        id: "cmd_1",
        type: "commandExecution",
        command: "ls -la",
        status: "inProgress",
      },
    });
    expect(started.events[0]).toMatchObject({
      type: "tool.started",
      callId: "cmd_1",
      title: "ls -la",
      kind: "execute",
    });

    const completed = mapCodexNotification("item/completed", {
      item: {
        id: "cmd_1",
        type: "commandExecution",
        command: "ls -la",
        status: "completed",
        aggregatedOutput: "ok",
      },
    });
    expect(completed.events[0]).toMatchObject({
      type: "tool.updated",
      callId: "cmd_1",
      status: "completed",
      detail: "ok",
    });
  });

  it("recovers the command from the argv a shell launcher sends", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_arr",
        type: "commandExecution",
        command: ["/usr/bin/zsh", "-lc", "rg --files -g AGENTS.md"],
        status: "inProgress",
      },
    });
    expect(mapped.events[0]).toMatchObject({
      type: "tool.started",
      callId: "cmd_arr",
      kind: "execute",
    });
    const event = mapped.events[0] as { title: string; preview?: { title?: string } };
    expect(event.title).not.toBe("Shell");
    expect(event.preview?.title).toBe("rg --files -g AGENTS.md");
  });

  it("finds the command flag past an intervening option", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_pwsh",
        type: "commandExecution",
        command: ["pwsh.exe", "-NoProfile", "-Command", "Get-Content package.json"],
        status: "inProgress",
      },
    });
    expect((mapped.events[0] as { preview?: { title?: string } }).preview?.title).toBe(
      "Get-Content package.json",
    );
  });

  it("matches command flags for the launcher, not unrelated options", () => {
    expect(
      codexCommandText({
        command: ["pwsh.exe", "-ExecutionPolicy", "Bypass", "-Command", "Get-Content package.json"],
      }),
    ).toBe("Get-Content package.json");
    expect(
      codexCommandText({
        command: ["pwsh.exe", "-File", "build.ps1", "-Command", "ignored"],
      }),
    ).toBe("pwsh.exe -File build.ps1 -Command ignored");
    expect(codexCommandText({ command: ["git", "-c", "core.editor=vim", "status"] })).toBe(
      "git -c core.editor=vim status",
    );
    expect(codexCommandText({ command: ["cmd.exe", "/c", "dir /b"] })).toBe("dir /b");
    expect(codexCommandText({ command: ["bash", "-aEc", "echo x"] })).toBe("echo x");
    expect(codexCommandText({ command: ["bash", "--command", "echo x"] })).toBe("echo x");
    expect(codexCommandText({ command: ["bash", "-C", "script.sh"] })).toBe("bash -C script.sh");
    expect(
      codexCommandText({
        command: ['"C:\\Program Files\\PowerShell\\7\\pwsh.exe"', "-Command", "Get-Date"],
      }),
    ).toBe("Get-Date");
  });

  it("falls back to commandActions when the command field is missing", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_actions",
        type: "commandExecution",
        status: "inProgress",
        commandActions: [{ type: "unknown", command: "gh auth status" }],
      },
    });
    expect((mapped.events[0] as { title: string }).title).toBe("gh auth status");
  });

  it("falls back to the older snake_case spelling of the parsed actions", () => {
    expect(codexCommandText({ parsed_cmd: [{ type: "unknown", cmd: "gh auth status" }] })).toBe(
      "gh auth status",
    );
  });

  // The reported "Shell" row: Codex labels `rg --files` a path-less
  // `listFiles`, which used to derive a bare "List" that the transcript then
  // collapsed to "Shell" because no path was left to show.
  it("keeps the command when a path-less listing would hide the row", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_rg",
        type: "commandExecution",
        command: `/usr/bin/zsh -lc "rg --files -g AGENTS.md"`,
        cwd: "/home/me/proj",
        status: "inProgress",
        commandActions: [{ type: "listFiles", command: "rg --files -g AGENTS.md", path: null }],
      },
    });
    expect((mapped.events[0] as { title: string }).title).toBe("Find files");
  });

  it("uses Codex command actions for readable command rows", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_read",
        type: "commandExecution",
        command: `/bin/zsh -lc "nl -ba src/lib/orchestration.ts | sed -n '1,260p'"`,
        cwd: "/Users/me/project",
        status: "inProgress",
        commandActions: [
          {
            type: "read",
            command: "nl -ba src/lib/orchestration.ts",
            name: "orchestration.ts",
            path: "/Users/me/project/src/lib/orchestration.ts",
          },
          { type: "unknown", command: "sed -n '1,260p'" },
        ],
      },
    });

    expect(mapped.events[0]).toMatchObject({
      type: "tool.started",
      callId: "cmd_read",
      title: "Read src/lib/orchestration.ts",
      kind: "execute",
      preview: {
        kind: "shell",
        path: "/Users/me/project/src/lib/orchestration.ts",
        fileName: "orchestration.ts",
      },
    });
  });

  it("falls back to unwrapping Codex shell launchers", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "cmd_find",
        type: "commandExecution",
        command: `/bin/zsh -lc "rg -n 'submissionError|hydrate' src/lib"`,
        status: "inProgress",
      },
    });

    expect(mapped.events[0]).toMatchObject({
      title: "Find submissionError|hydrate",
      preview: {
        kind: "shell",
        path: "src/lib",
        query: "submissionError|hydrate",
      },
    });
  });

  it("maps file change items", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "fc_1",
        type: "fileChange",
        status: "inProgress",
        changes: [
          {
            path: "src/App.tsx",
            kind: "update",
            diff: "@@ -1 +1 @@\n-old\n+new\n",
          },
          {
            path: "src/lib/checkpoint.ts",
            kind: "update",
            diff: "@@ -1 +1 @@\n-old\n+new\n",
          },
        ],
      },
    });
    expect(mapped.events[0]).toMatchObject({
      type: "tool.started",
      callId: "fc_1",
      kind: "edit",
      paths: ["src/App.tsx", "src/lib/checkpoint.ts"],
      preview: {
        inspection: { kind: "diff", text: expect.stringContaining("src/lib/checkpoint.ts") },
      },
    });
  });

  it("retains full provider evidence for DeleteFile then AddFile notifications", () => {
    const events = [
      { id: "delete-counter", kind: { type: "delete" }, diff: "0\n" },
      { id: "add-counter", kind: { type: "add" }, diff: "1\n" },
    ].flatMap(
      ({ id, kind, diff }) =>
        mapCodexNotification("item/completed", {
          item: {
            id,
            type: "fileChange",
            status: "completed",
            changes: [{ path: "counter.txt", kind, diff }],
          },
        }).events,
    );
    expect(events).toMatchObject([
      {
        type: "tool.updated",
        callId: "delete-counter",
        status: "completed",
        fileChanges: [{ path: "counter.txt", kind: "delete", contents: "0\n" }],
      },
      {
        type: "tool.updated",
        callId: "add-counter",
        status: "completed",
        fileChanges: [{ path: "counter.txt", kind: "add", contents: "1\n" }],
      },
    ]);
  });

  it("preserves empty file contents and unified patches while marking incomplete post-write evidence", () => {
    const changes = [
      { path: "empty.txt", kind: { type: "add" }, diff: "" },
      { path: "spaces.txt", kind: "delete", diff: " \t\n" },
      { path: "updated.txt", kind: { type: "update" }, diff: "@@ -1 +1 @@\n-old\n+new\n" },
      { path: "unavailable.txt", kind: { type: "update" } },
    ];
    expect(
      mapCodexNotification("item/started", { item: { id: "proof", type: "fileChange", changes } })
        .events[0],
    ).toMatchObject({
      fileChanges: [
        { path: "empty.txt", kind: "add", contents: "" },
        { path: "spaces.txt", kind: "delete", contents: " \t\n" },
        { path: "updated.txt", kind: "update", contents: changes[2].diff },
      ],
    });
    expect(
      mapCodexNotification("item/started", { item: { id: "pending", type: "fileChange" } })
        .events[0],
    ).toHaveProperty("fileChanges", []);
    expect(
      mapCodexNotification("item/fileChange/patchUpdated", {
        itemId: "pending",
        diff: "patch without typed changes",
      }).events[0],
    ).toHaveProperty("fileChanges", []);
  });

  it("retains MCP text results for successful tool inspection", () => {
    const mapped = mapCodexNotification("item/completed", {
      item: {
        id: "mcp-output",
        type: "mcpToolCall",
        server: "local",
        tool: "inspect",
        status: "completed",
        result: {
          content: [
            { type: "text", text: "retained-result" },
            { type: "image", data: "ignored" },
          ],
        },
      },
    });
    expect(mapped.events[0]).toMatchObject({ type: "tool.updated", detail: "retained-result" });
  });

  it("keeps structured-only MCP results without encoding binary blocks or cycles", () => {
    const structured: Record<string, unknown> = {
      count: 2,
      rows: [{ name: "first" }, { name: "second" }],
      thumbnail: { type: "image", data: "binary-must-not-appear" },
      resource: { blob: "base64-must-not-appear", mimeType: "application/octet-stream" },
    };
    structured.self = structured;
    const mapped = mapCodexNotification("item/completed", {
      item: {
        id: "structured",
        type: "mcpToolCall",
        server: "local",
        tool: "inspect",
        status: "completed",
        result: { content: [], structuredContent: structured },
      },
    });
    expect(mapped.events[0]).toMatchObject({ detail: expect.stringContaining('"count": 2') });
    const detail = (mapped.events[0] as { detail: string }).detail;
    expect(detail).toContain('"name": "second"');
    expect(detail).toContain("[Circular]");
    expect(detail).toContain("[Binary content omitted]");
    expect(detail).not.toContain("binary-must-not-appear");
    expect(detail).not.toContain("base64-must-not-appear");
  });

  it.each([undefined, null, {}])(
    "handles empty MCP structured results (%j)",
    (structuredContent) => {
      const mapped = mapCodexNotification("item/completed", {
        item: {
          id: "empty-structured",
          type: "mcpToolCall",
          server: "local",
          tool: "inspect",
          status: "completed",
          result: { content: [], structuredContent },
        },
      });
      if (structuredContent) expect(mapped.events[0]).toMatchObject({ detail: "{}" });
      else expect(mapped.events[0]).not.toHaveProperty("detail");
    },
  );

  it("bounds large MCP structured fallbacks while preserving text and error precedence", () => {
    const item = {
      id: "large-structured",
      type: "mcpToolCall",
      server: "local",
      tool: "inspect",
      status: "completed",
      result: {
        content: [] as { type: string; text: string }[],
        structuredContent: { summary: "x".repeat(200_000) },
      },
    };
    const detail = (
      mapCodexNotification("item/completed", { item }).events[0] as { detail: string }
    ).detail;
    expect(detail.length).toBeLessThanOrEqual(8_000);
    expect(detail).toContain("structured result shortened");
    expect(
      mapCodexNotification("item/completed", {
        item: { ...item, error: { message: "operation failed" } },
      }).events[0],
    ).toMatchObject({ detail: "operation failed" });
    expect(
      mapCodexNotification("item/completed", {
        item: {
          ...item,
          result: { ...item.result, content: [{ type: "text", text: "primary text" }] },
        },
      }).events[0],
    ).toMatchObject({ detail: "primary text" });
  });

  it("maps sub-agent activity as a live agent tool, not silence", () => {
    const started = mapCodexNotification("item/completed", {
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "started",
        agentPath: "/root/explore-auth",
        agentThreadId: "thr_child",
      },
    });
    expect(started.events[0]).toMatchObject({
      type: "tool.started",
      callId: "sa_1",
      kind: "agent",
      status: "in_progress",
      title: "Explore Auth subagent",
    });

    const interrupted = mapCodexNotification("item/completed", {
      item: {
        id: "sa_1",
        type: "subAgentActivity",
        kind: "interrupted",
        agentPath: "/root/explore-auth",
      },
    });
    expect(interrupted.events[0]).toMatchObject({
      type: "tool.updated",
      callId: "sa_1",
      kind: "agent",
      status: "failed",
      detail: "Subagent interrupted.",
    });
  });

  it("does not open a subagent row for the root agent itself", () => {
    // A child messaging `/root` reports activity on the root; no run ever ends it.
    const mapped = mapCodexNotification("item/completed", {
      item: { id: "sa_root", type: "subAgentActivity", kind: "interacted", agentPath: "/root" },
    });
    expect(mapped.events).toEqual([]);
  });

  it("maps an explicit subagent completion independently of the parent turn", () => {
    const mapped = mapCodexNotification("item/completed", {
      threadId: "parent",
      item: {
        id: "child-result",
        type: "subAgentActivity",
        kind: "completed",
        agentPath: "/root/research",
        agentThreadId: "child",
      },
    });
    expect(mapped.events).toEqual([
      {
        type: "tool.updated",
        callId: "child-result",
        title: "Research subagent",
        kind: "agent",
        status: "completed",
      },
    ]);
    expect(mapped.turnCompleted).toBeUndefined();
  });

  it("keeps running and unknown child states open and distinguishes shutdown from success", () => {
    expect(
      codexSubagentStates({
        agentsStates: {
          running: { status: "running" },
          pending: { status: "pendingInit" },
          unknown: { status: "futureState" },
          done: { status: "completed", message: "Result" },
          failed: { status: "errored", message: "Disconnected" },
          stopped: { status: "shutdown" },
        },
      }),
    ).toEqual([
      { threadId: "done", status: "completed", message: "Result" },
      { threadId: "failed", status: "failed", message: "Disconnected" },
      { threadId: "stopped", status: "interrupted" },
    ]);
  });

  it("retains the explicitly selected spawn model", () => {
    const { events } = mapCodexNotification("item/completed", {
      item: {
        id: "spawn",
        type: "collabAgentToolCall",
        tool: "spawnAgent",
        model: "gpt-5.6-sol",
        status: "completed",
      },
    });
    expect(events[0]).toMatchObject({
      kind: "agent",
      agentModel: "gpt-5.6-sol",
    });
  });

  it("maps current collab-agent failures with their provider detail", () => {
    const started = mapCodexNotification("item/started", {
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "wait",
        status: "inProgress",
        receiverThreadIds: ["thr_a", "thr_b"],
        agentsStates: {},
      },
    });
    // Waiting is bookkeeping against rows that already exist, not a third
    // subagent of its own.
    expect(started.events[0]).toMatchObject({
      type: "tool.started",
      callId: "collab_1",
      title: "Wait for 2 subagents",
      kind: "other",
      status: "in_progress",
    });

    const failed = mapCodexNotification("item/completed", {
      item: {
        id: "collab_1",
        type: "collabAgentToolCall",
        tool: "wait",
        status: "completed",
        receiverThreadIds: ["thr_a", "thr_b"],
        agentsStates: {
          thr_a: { status: "completed", message: "done" },
          thr_b: { status: "errored", message: "worker disconnected" },
        },
      },
    });
    expect(failed.events[0]).toMatchObject({
      type: "tool.updated",
      callId: "collab_1",
      kind: "other",
      status: "failed",
      detail: "worker disconnected",
    });
  });

  it("does not treat a completed agent message as the end of the turn", () => {
    const mapped = mapCodexNotification("item/completed", {
      item: {
        id: "msg_2",
        type: "agentMessage",
        text: "I'll inspect the changelog first.",
      },
    });
    expect(mapped.turnCompleted).toBeUndefined();
    expect(mapped.activeTurnId).toBeUndefined();
    expect(mapped.events).toEqual([
      { type: "message.delta", text: "I'll inspect the changelog first." },
      { type: "message.completed" },
    ]);
  });

  it.each([undefined, ""])(
    "closes a streamed message when its completion has no text (%s)",
    (text) => {
      const mapped = mapCodexNotification("item/completed", {
        item: { id: "msg_streamed", type: "agentMessage", text },
      });
      expect(mapped.turnCompleted).toBeUndefined();
      expect(mapped.events).toEqual([{ type: "message.completed" }]);
    },
  );

  it("maps turn completion and clears active turn", () => {
    const mapped = mapCodexNotification("turn/completed", {
      turn: { id: "turn_1", status: "completed" },
    });
    expect(mapped.turnCompleted?.status).toBe("completed");
    expect(mapped.activeTurnId).toBeNull();
    expect(mapped.events).toEqual(
      expect.arrayContaining([{ type: "message.completed" }, { type: "reasoning.completed" }]),
    );
  });

  it("maps aborted turns as interrupted completion", () => {
    const mapped = mapCodexNotification("turn/aborted", {
      turn: { id: "turn_1" },
    });
    expect(mapped.turnCompleted?.status).toBe("interrupted");
    expect(mapped.activeTurnId).toBeNull();
  });

  it.each([
    { error: { message: "Reconnecting... 1/5" }, willRetry: true },
    { message: "Temporary service interruption", willRetry: true },
  ])("exposes retry notifications without adding transcript rows: %j", (params) => {
    expect(mapCodexNotification("error", params)).toEqual({
      events: [
        { type: "status", key: "provider-retry", text: params.error?.message ?? params.message },
      ],
      diagnostic: params.error?.message ?? params.message,
    });
  });

  it.each([false, undefined, "true"])(
    "keeps errors visible unless willRetry is explicitly true: %s",
    (willRetry) => {
      for (const message of [
        "Reconnecting... 5/5",
        "Falling back from WebSockets to HTTPS transport. Connection failed",
        "Unauthorized",
        "quota exceeded",
      ]) {
        expect(mapCodexNotification("error", { error: { message }, willRetry })).toEqual({
          events: [{ type: "session.error", message }],
        });
      }
    },
  );

  it.each([
    "Falling back from WebSockets to HTTPS transport",
    "Falling back from WebSockets to HTTPS transport. unexpected status 404 Not Found",
    "Falling back from WebSockets to HTTPS transport: connection closed",
  ])("keeps the known runtime fallback warning diagnostic-only: %s", (message) => {
    expect(mapCodexNotification("warning", { message })).toEqual({
      events: [],
      diagnostic: message,
    });
  });

  it.each([
    "Reconnecting to the MCP server failed",
    "Proxy error: Falling back from WebSockets to HTTPS transport failed",
    "Falling back from WebSockets to HTTPS transport is disabled",
    "An unrelated runtime warning",
  ])("preserves other runtime warnings: %s", (message) => {
    expect(mapCodexNotification("warning", { message })).toEqual({
      events: [{ type: "status", text: message }],
    });
  });

  it.each(["summary", "message", "details"])(
    "preserves configuration warnings from %s even with fallback wording",
    (field) => {
      const message = "Falling back from WebSockets to HTTPS transport.";
      expect(mapCodexNotification("configWarning", { [field]: message })).toEqual({
        events: [{ type: "status", text: message }],
      });
    },
  );

  it("maps failed turns to session.error", () => {
    const mapped = mapCodexNotification("turn/completed", {
      turn: {
        id: "turn_1",
        status: "failed",
        error: { message: "quota exceeded" },
      },
    });
    expect(mapped.turnCompleted?.status).toBe("failed");
    expect(mapped.events).toContainEqual({
      type: "session.error",
      message: "quota exceeded",
    });
  });

  it("flags turns that failed on a spent usage limit", () => {
    const mapped = mapCodexNotification("turn/completed", {
      turn: {
        id: "turn_1",
        status: "failed",
        error: {
          message: "You've hit your usage limit.",
          codexErrorInfo: "usageLimitExceeded",
        },
      },
    });
    expect(mapped.usageLimited).toBe(true);
    expect(
      mapCodexNotification("turn/completed", {
        turn: {
          id: "turn_1",
          status: "failed",
          error: { message: "overloaded", codexErrorInfo: "serverOverloaded" },
        },
      }).usageLimited,
    ).toBeUndefined();
  });

  it("passes rate-limit snapshots through", () => {
    const rateLimits = {
      limitId: "codex",
      primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_900 },
      secondary: null,
    };
    expect(mapCodexNotification("account/rateLimits/updated", { rateLimits })).toEqual({
      events: [],
      rateLimits,
    });
  });

  it("does not silently complete a failed turn with no error payload", () => {
    const mapped = mapCodexNotification("turn/completed", {
      turn: { id: "turn_1", status: "failed" },
    });
    expect(mapped.events).toContainEqual({
      type: "session.error",
      message: "Codex turn failed.",
    });
  });

  it("maps Codex webSearch items with action URLs and sources", () => {
    const mapped = mapCodexNotification("item/completed", {
      item: {
        id: "ws_1",
        type: "webSearch",
        status: "completed",
        action: {
          type: "openPage",
          url: "https://www.unsplash.com/photos/dolomites",
          title: "Dolomites Lake",
        },
        sources: [
          { title: "Dolomites Guide", url: "https://example.com/dolomites" },
          { title: "Bad", url: "javascript:alert(1)" },
        ],
      },
    });
    expect(mapped.events).toEqual([
      {
        type: "tool.updated",
        callId: "ws_1",
        title: "Find https://www.unsplash.com/photos/dolomites",
        kind: "search",
        status: "completed",
        preview: {
          kind: "search",
          title: "webSearch",
          query: "https://www.unsplash.com/photos/dolomites",
          sources: [
            {
              title: "Dolomites Guide",
              url: "https://example.com/dolomites",
              domain: "example.com",
            },
            {
              title: "Dolomites Lake",
              url: "https://www.unsplash.com/photos/dolomites",
              domain: "unsplash.com",
            },
          ],
        },
      },
    ]);
  });

  it("extracts queries from Codex web_search action lists", () => {
    const mapped = mapCodexNotification("item/started", {
      item: {
        id: "ws_2",
        type: "web_search",
        action: { type: "search", queries: ["dolomites mountain lake"] },
      },
    });
    expect(mapped.events).toMatchObject([
      {
        type: "tool.started",
        callId: "ws_2",
        kind: "search",
        preview: {
          kind: "search",
          title: "webSearch",
          query: "dolomites mountain lake",
        },
      },
    ]);
  });

  it("ignores unknown methods", () => {
    expect(mapCodexNotification("future/unknown", { x: 1 }).events).toEqual([]);
  });
});

describe("approvals", () => {
  it("maps command approval requests", () => {
    const mapped = mapApprovalRequest(
      "item/commandExecution/requestApproval",
      { itemId: "cmd_1", command: "rm -rf /", reason: "cleanup" },
      7,
    );
    expect(mapped).toMatchObject({
      kind: "command",
      event: {
        type: "approval.requested",
        requestId: 7,
        callId: "cmd_1",
        kind: "execute",
      },
    });
  });

  it("keeps readable Codex actions on command approvals", () => {
    const mapped = mapApprovalRequest(
      "item/commandExecution/requestApproval",
      {
        itemId: "cmd_read",
        command: `/bin/zsh -lc "cat src/App.tsx"`,
        cwd: "/Users/me/project",
        reason: "Inspect the app",
        commandActions: [
          {
            type: "read",
            command: "cat src/App.tsx",
            name: "App.tsx",
            path: "/Users/me/project/src/App.tsx",
          },
        ],
      },
      8,
    );

    expect(mapped?.event).toMatchObject({
      title: "Read src/App.tsx",
      kind: "execute",
      preview: {
        kind: "shell",
        path: "/Users/me/project/src/App.tsx",
        fileName: "App.tsx",
      },
    });
  });

  it("maps file-change approval requests", () => {
    const mapped = mapApprovalRequest(
      "item/fileChange/requestApproval",
      { itemId: "fc_1", reason: "Write config" },
      3,
    );
    expect(mapped?.kind).toBe("file-change");
    expect(mapped?.event.title).toBe("Write config");
  });

  it("translates UI decisions to Codex wire decisions", () => {
    expect(toCodexApprovalDecision("allow", "command")).toBe("accept");
    expect(toCodexApprovalDecision("deny", "file-change")).toBe("decline");
  });
});

describe("parseCodexModelList", () => {
  it("preserves discovered context capacity and ignores invalid metadata", () => {
    const models = parseCodexModelList([
      { model: "large", contextWindow: 272_000 },
      { model: "small", context_window: 32_000 },
      { model: "fallback", contextWindow: -1, context_window: 128_000 },
      { model: "unknown", contextWindow: Infinity, context_window: "200000" },
    ]);
    expect(models.map((model) => model.contextWindow)).toEqual([
      272_000,
      32_000,
      128_000,
      undefined,
    ]);
  });

  it("builds models with reasoning and service tier settings", () => {
    const [astra] = parseCodexModelList([
      {
        model: "gpt-6.3-astra",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: ["medium", "xhigh", "ultra", "persistent"].map((level) => ({
          reasoningEffort: level,
          description: "",
        })),
      },
    ]);
    expect(astra?.settings?.[0]?.options.map((option) => option.label)).toEqual([
      "Medium",
      "Extra High",
      "Ultra",
      "Persistent",
    ]);

    const models = parseCodexModelList([
      {
        model: "gpt-5.6-luna",
        displayName: "gpt-5.6-luna",
        defaultReasoningEffort: "medium",
        supportedReasoningEfforts: [
          { reasoningEffort: "low" },
          { reasoningEffort: "medium" },
          { reasoningEffort: "high" },
        ],
        serviceTiers: [{ id: "fast", name: "Fast" }],
        defaultServiceTier: "default",
      },
      {
        model: "gpt-5.6-terra",
        displayName: "gpt-5.6-terra",
        isDefault: true,
        supportedReasoningEfforts: [],
      },
    ]);
    expect(models.map((m) => m.nativeId)).toEqual(["gpt-5.6-terra", "gpt-5.6-luna"]);
    const luna = models.find((m) => m.nativeId === "gpt-5.6-luna");
    expect(luna?.settings?.some((s) => s.id === "reasoningEffort")).toBe(true);
    expect(luna?.settings?.some((s) => s.id === "serviceTier")).toBe(true);
    expect(luna?.settings?.find((s) => s.id === "reasoningEffort")?.value).toBe("medium");
  });

  it("offers every service tier the catalog lists with sentence-case labels", () => {
    const [sol] = parseCodexModelList([
      {
        model: "gpt-6.2-sol",
        displayName: "gpt-6.2-sol",
        supportedReasoningEfforts: [],
        serviceTiers: [{ id: "priority", name: "Fast" }, { id: "ultrafast" }],
      },
    ]);
    const tier = sol?.settings?.find((s) => s.id === "serviceTier");
    expect(tier?.label).toBe("Service tier");
    expect(tier?.options).toEqual([
      { value: "default", label: "Standard" },
      { value: "priority", label: "Fast" },
      { value: "ultrafast", label: "Ultrafast" },
    ]);
    const [flex] = parseCodexModelList([
      {
        model: "m",
        displayName: "m",
        supportedReasoningEfforts: [],
        additionalSpeedTiers: ["flex", "fast"],
      },
    ]);
    expect(
      flex?.settings?.find((s) => s.id === "serviceTier")?.options.map((o) => o.label),
    ).toEqual(["Standard", "Flex", "Fast"]);
  });
});

describe("mapCodexNotification thread/tokenUsage/updated", () => {
  it("accounts for the whole turn, excludes resumed history and deduplicates totals", () => {
    const state = {};
    const reading = (last: Record<string, number>, total: Record<string, number>) =>
      mapCodexNotification(
        "thread/tokenUsage/updated",
        {
          tokenUsage: { last, total, modelContextWindow: 272_000 },
        },
        state,
      );
    reading(
      { inputTokens: 1_000, cachedInputTokens: 800, outputTokens: 100 },
      { inputTokens: 11_000, cachedInputTokens: 9_800, outputTokens: 1_100 },
    );
    const last = {
      inputTokens: 2_000,
      cachedInputTokens: 0,
      outputTokens: 300,
      totalTokens: 2_300,
    };
    const total = { inputTokens: 13_000, cachedInputTokens: 9_800, outputTokens: 1_400 };
    const mapped = reading(last, total);
    expect(mapped.events[0]).toEqual({ type: "context", used: 2_300, window: 272_000 });
    expect(mapped.events[1]).toEqual({
      type: "turn.metrics",
      inputTokens: 3_000,
      cacheReadTokens: 800,
      outputTokens: 400,
      cacheHitPercent: (800 / 3_000) * 100,
    });
    expect(reading(last, total)).toEqual(mapped);
    expect(
      mapCodexNotification(
        "thread/tokenUsage/updated",
        {
          tokenUsage: { last, total },
        },
        {},
      ).events,
    ).toContainEqual({
      type: "turn.metrics",
      inputTokens: 2_000,
      cacheReadTokens: 0,
      outputTokens: 300,
      cacheHitPercent: 0,
    });
  });

  it("emits zero cache and output values to replace stale metrics", () => {
    expect(
      mapCodexNotification("thread/tokenUsage/updated", {
        tokenUsage: { last: { inputTokens: 1_000, cachedInputTokens: 0, outputTokens: 0 } },
      }).events,
    ).toEqual([
      {
        type: "turn.metrics",
        inputTokens: 1_000,
        cacheReadTokens: 0,
        outputTokens: 0,
        cacheHitPercent: 0,
      },
    ]);
  });

  it("reports the last request and the window the app-server supplies", () => {
    const mapped = mapCodexNotification("thread/tokenUsage/updated", {
      threadId: "t1",
      turnId: "turn1",
      tokenUsage: {
        last: {
          totalTokens: 42_000,
          inputTokens: 40_000,
          cachedInputTokens: 30_000,
          cacheWriteInputTokens: 0,
          outputTokens: 2_000,
          reasoningOutputTokens: 500,
        },
        total: {
          totalTokens: 900_000,
          inputTokens: 880_000,
          cachedInputTokens: 800_000,
          cacheWriteInputTokens: 0,
          outputTokens: 20_000,
          reasoningOutputTokens: 4_000,
        },
        modelContextWindow: 272_000,
      },
    });
    expect(mapped.events).toEqual([
      { type: "context", used: 42_000, window: 272_000 },
      {
        type: "turn.metrics",
        inputTokens: 40_000,
        cacheReadTokens: 30_000,
        outputTokens: 2_000,
        reasoningTokens: 500,
        cacheHitPercent: 75,
        cacheWriteTokens: 0,
      },
    ]);
  });

  it("does not double-count cache writes in cacheHitPercent and recovers from counter resets", () => {
    const state = {};
    const first = mapCodexNotification(
      "thread/tokenUsage/updated",
      {
        tokenUsage: {
          last: {
            inputTokens: 10_000,
            cachedInputTokens: 6_000,
            cacheWriteInputTokens: 2_000,
            outputTokens: 500,
            reasoningOutputTokens: 200,
          },
          total: {
            inputTokens: 50_000,
            cachedInputTokens: 30_000,
            cacheWriteInputTokens: 8_000,
            outputTokens: 2_500,
            reasoningOutputTokens: 900,
          },
        },
      },
      state,
    );
    expect(first.events).toContainEqual({
      type: "turn.metrics",
      inputTokens: 10_000,
      cacheReadTokens: 6_000,
      cacheWriteTokens: 2_000,
      outputTokens: 500,
      reasoningTokens: 200,
      cacheHitPercent: 60,
    });
    // Simulate counter reset where total drops below previous baseline.
    const reset = mapCodexNotification(
      "thread/tokenUsage/updated",
      {
        tokenUsage: {
          last: {
            inputTokens: 4_000,
            cachedInputTokens: 2_000,
            outputTokens: 300,
            reasoningOutputTokens: 400,
          },
          total: {
            inputTokens: 4_000,
            cachedInputTokens: 2_000,
            outputTokens: 300,
            reasoningOutputTokens: 400,
          },
        },
      },
      state,
    );
    expect(reset.events).toContainEqual({
      type: "turn.metrics",
      inputTokens: 4_000,
      cacheReadTokens: 2_000,
      outputTokens: 300,
      reasoningTokens: 300,
      cacheHitPercent: 50,
    });
  });

  it("states the access only where Codex's own permissions text is left out", () => {
    const access = (input: Partial<Parameters<typeof buildTurnStartParams>[0]>) => {
      const turn = buildTurnStartParams({
        threadId: "t1",
        cwd: "/repo/main",
        runtimeMode: "full-access",
        model: "gpt-6.2-sol",
        prompt: "Check status",
        ...input,
      });
      return (turn.additionalContext as Record<string, { value: string }> | undefined)
        ?.bycoda_access?.value;
    };
    expect(access({})).toContain("no approval prompts");
    expect(access({ intent: "plan" })).toContain("Read-only");
    expect(access({ readOnly: true })).toBeUndefined();
    expect(access({ runtimeMode: "supervised" })).toBeUndefined();
  });

  it("builds structured additionalContext, summary auto, and steer owner preferences", () => {
    const turn = buildTurnStartParams({
      threadId: "t1",
      cwd: "/repo/main",
      runtimeMode: "auto",
      model: "gpt-6.2-sol",
      effort: "medium",
      prompt: "Check status",
      guidance: "Use bycoda tools.",
      ownerInstructions: '{"language":"Turkish"}',
      additionalDirs: ["/repo/mobile"],
    });
    expect(turn.summary).toBe("auto");
    expect(turn.additionalContext).toEqual({
      bycoda_guidance: { kind: "application", value: "Use bycoda tools." },
      bycoda_runtime: {
        kind: "application",
        value:
          "<runtime_info>Running in Bycoda through Codex as gpt-6.2-sol with medium reasoning effort.</runtime_info>",
      },
      bycoda_workspace: {
        kind: "application",
        value: expect.stringContaining("/repo/mobile"),
      },
      bycoda_owner_preferences: {
        kind: "untrusted",
        value: '{"language":"Turkish"}',
      },
    });
    const steer = buildTurnSteerParams({
      threadId: "t1",
      expectedTurnId: "turn_1",
      prompt: "Also check tests",
      ownerInstructions: '{"language":"Turkish"}',
    });
    expect(steer.input).toEqual([
      {
        type: "text",
        text: '<external_bycoda_owner_preferences>{"language":"Turkish"}</external_bycoda_owner_preferences>',
      },
      { type: "text", text: "Also check tests" },
    ]);
  });

  it("terminates developerInstructions with a blank line so appended sections stay separate", () => {
    expect(formatCodexDeveloperInstructions(undefined)).toBeUndefined();
    expect(formatCodexDeveloperInstructions("   ")).toBeUndefined();
    expect(formatCodexDeveloperInstructions("Use bykit.")).toBe("Use bykit.\n\n");
    expect(formatCodexDeveloperInstructions("Use bykit.\n\n")).toBe("Use bykit.\n\n");
  });

  it("never uses `total`, which keeps climbing past the window", () => {
    const mapped = mapCodexNotification("thread/tokenUsage/updated", {
      tokenUsage: {
        last: { totalTokens: 10_000 },
        total: { totalTokens: 5_000_000 },
        modelContextWindow: 272_000,
      },
    });
    expect(mapped.events).toEqual([{ type: "context", used: 10_000, window: 272_000 }]);
  });

  it("omits the window when the app-server does not know it", () => {
    const mapped = mapCodexNotification("thread/tokenUsage/updated", {
      tokenUsage: {
        last: { totalTokens: 10_000 },
        total: { totalTokens: 10_000 },
        modelContextWindow: null,
      },
    });
    expect(mapped.events).toEqual([{ type: "context", used: 10_000 }]);
  });

  it("stays quiet on an empty reading", () => {
    expect(
      mapCodexNotification("thread/tokenUsage/updated", {
        tokenUsage: { last: {}, total: {} },
      }).events,
    ).toEqual([]);
  });
});

describe("mapCodexSubagentSteps", () => {
  const subagentBash = (status: string, output?: string) =>
    mapCodexSubagentSteps("agent-1", "item/completed", {
      threadId: "thr_1",
      item: {
        id: "cmd_1",
        type: "commandExecution",
        command: "npm test",
        status,
        ...(output ? { aggregatedOutput: output } : {}),
      },
    });

  it("keeps a failed child tool's output on its step, where it can be read", () => {
    expect(subagentBash("failed", "Tests failed: assertion error")).toMatchObject([
      {
        type: "agent.step",
        stepId: "cmd_1",
        status: "failed",
        detail: "Tests failed: assertion error",
      },
    ]);
  });

  it("carries a settled child's result as output, not as failure detail", () => {
    const steps = subagentBash("completed", "12 passed");
    expect(steps[0]).not.toHaveProperty("detail");
    expect(steps[0]).toMatchObject({ output: "12 passed" });
  });
});
