import { describe, expect, it } from "vitest";
import {
  harnessSupportsAttachments,
  RUNTIME_MODES,
} from "../../../../features/sessions/model/session";
import { ATTACHMENT_ONLY_PROMPT } from "../../../../features/sessions/model/attachments";
import * as antigravity from "./antigravityProtocol";

const providers = [
  {
    id: "antigravity",
    protocol: antigravity,
    mode: antigravity.antigravityModeId,
    blocks: antigravity.antigravityPromptBlocks,
    modes: ["default", "auto_edit", "default", "yolo"],
    plan: "default",
  },
] as const;

describe.each(providers)("$id ACP protocol", ({ id, protocol, mode, blocks, modes, plan }) => {
  it("maps every runtime mode and overrides full access for planning", () => {
    expect(RUNTIME_MODES.map((runtimeMode) => mode(runtimeMode))).toEqual(modes);
    for (const runtimeMode of RUNTIME_MODES) expect(mode(runtimeMode, true)).toBe(plan);
  });

  it("uses the modes `agy acp` offers instead of the standalone server's", () => {
    const offered = protocol.offeredModeIds({
      modes: {
        currentModeId: "default",
        availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }, { id: "plan" }],
      },
    });
    expect(offered).toEqual(["default", "accept-edits", "auto", "plan"]);
    expect(RUNTIME_MODES.map((runtimeMode) => mode(runtimeMode, false, offered))).toEqual(
      modes.map((id) => (id === "yolo" ? "auto" : id === "auto_edit" ? "accept-edits" : id)),
    );
    expect(mode("full-access", true, offered)).toBe(plan);
    expect(protocol.offeredModeIds({})).toEqual([]);
  });

  it("delivers image-only prompts and leaves attachments enabled", () => {
    const image = {
      id: "image",
      name: "image.png",
      kind: "image",
      mimeType: "image/png",
      size: 4,
      data: "aGV5",
    } as const;
    expect(harnessSupportsAttachments(id)).toBe(true);
    expect(blocks("", [image])).toEqual([
      {
        type: "text",
        text: `${ATTACHMENT_ONLY_PROMPT}\n\nAttachments: [Image\u00a01\u00a0·\u00a04\u00a0B] = image.png (1st attached image)`,
      },
      { type: "image", mimeType: "image/png", data: "aGV5" },
    ]);
    expect(blocks(" hi ")).toEqual([{ type: "text", text: "hi" }]);
    expect(blocks("  ")).toEqual([]);
  });

  it("extracts session IDs and rejects malformed IDs", () => {
    for (const key of ["sessionId", "session_id", "id"]) {
      expect(protocol.sessionIdFromResult({ [key]: " S1 " })).toBe("S1");
    }
    for (const raw of [null, {}, { sessionId: " " }, { sessionId: 42 }]) {
      expect(protocol.sessionIdFromResult(raw)).toBeUndefined();
    }
  });

  it("resolves config IDs by category without selecting the provider", () => {
    const options = protocol.readConfigOptions([
      null,
      {},
      { id: "provider", category: "model" },
      { id: "model_picker", category: "model", currentValue: "m1" },
      { id: "thinking", category: "thought_level", currentValue: "high" },
    ]);
    expect(options).toHaveLength(3);
    expect(protocol.extractModelConfigId(options)).toBe("model_picker");
    expect(protocol.extractModelConfigId([])).toBe("model");
    expect(protocol.resolveSettingConfigId(options, "effort")).toBe("thinking");
    expect(protocol.resolveSettingConfigId(options, "reasoning")).toBe("thinking");
    expect(protocol.resolveSettingConfigId(options, "THINKING")).toBe("thinking");
    expect(protocol.resolveSettingConfigId(options, "missing")).toBeUndefined();
  });

  it("discovers live models and thinking levels, including grouped choices", () => {
    const models = protocol.modelsFromSessionNew({
      configOptions: [
        {
          id: "model",
          category: "model",
          options: [
            {
              group: "provider",
              options: [
                { value: "m1", name: "Model One" },
                { value: "m2", name: "Model Two" },
              ],
            },
          ],
        },
        {
          id: "thinking",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
            { value: "max", name: "Max" },
          ],
        },
      ],
    });
    expect(models.map((model) => model.id)).toEqual([`${id}:m1`, `${id}:m2`]);
    expect(models[0]).toMatchObject({
      harness: id,
      name: "Model One",
      nativeId: "m1",
      settings: [
        {
          id: "effort",
          value: "high",
          options: [
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
            { value: "max", label: "Max" },
          ],
        },
      ],
    });
    expect(protocol.modelsFromSessionNew(null)).toEqual([]);
  });

  it("falls back to top-level ACP models without inventing reasoning controls", () => {
    expect(
      protocol.modelsFromSessionNew({
        models: {
          availableModels: [{ modelId: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)" }],
        },
      }),
    ).toEqual([
      {
        id: `${id}:gemini-pro-agent`,
        harness: id,
        nativeId: "gemini-pro-agent",
        name: "Gemini 3.1 Pro (High)",
      },
    ]);
  });

  it.each(["carbon", "argon", "neon", "hydrogen"])(
    "preserves Gemini 4 %s identities and provider-advertised thinking levels over ACP",
    (family) => {
      const nativeId = `gemini-4-${family}`;
      const levels = [
        "low",
        "medium",
        "high",
        ...(["neon", "hydrogen"].includes(family) ? ["xhigh"] : []),
      ];
      const models = protocol.modelsFromSessionNew({
        configOptions: [
          {
            id: "model",
            category: "model",
            options: [{ value: nativeId, name: `Gemini 4 ${family}` }],
          },
          {
            id: "thinking",
            category: "thought_level",
            currentValue: "high",
            options: levels.map((value) => ({ value, name: value })),
          },
        ],
      });
      expect(models).toEqual([
        {
          id: `${id}:${nativeId}`,
          harness: id,
          nativeId,
          name: `Gemini 4 ${family}`,
          settings: [
            {
              id: "effort",
              label: "Reasoning",
              kind: "select",
              value: "high",
              options: levels.map((value) => ({ value, label: value })),
            },
          ],
        },
      ]);
    },
  );

  it("maps per-model thought_level options and orders Gemini 4 before Orchestrators and Claude", () => {
    const raw = {
      sessionId: "s1",
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "gemini-pro-orchestrator-neon",
          options: [
            { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
            { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
            { value: "gemini-pro-orchestrator-argon", name: "Orchestrator (Argon)" },
            { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
            { value: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-4-carbon", name: "Gemini 4 Carbon" },
            { value: "gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
          ],
        },
      ],
    };
    const perModel = new Map<string, unknown>([
      ["gemini-pro-orchestrator-neon", raw.configOptions],
      ["gemini-pro-orchestrator", raw.configOptions],
      ["gemini-pro-orchestrator-argon", raw.configOptions],
      [
        "gemini-4-neon",
        [
          ...raw.configOptions,
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "Extra High" },
            ],
          },
        ],
      ],
      [
        "gemini-4-carbon",
        [
          ...raw.configOptions,
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      ],
      [
        "gemini-4-hydrogen",
        [
          ...raw.configOptions,
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "high",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
              { value: "xhigh", name: "Extra High" },
            ],
          },
        ],
      ],
      [
        "claude-opus-5-5",
        [
          ...raw.configOptions,
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      ],
      [
        "claude-sonnet-5-5",
        [
          ...raw.configOptions,
          {
            id: "thought_level",
            category: "thought_level",
            currentValue: "medium",
            options: [
              { value: "low", name: "Low" },
              { value: "medium", name: "Medium" },
              { value: "high", name: "High" },
            ],
          },
        ],
      ],
    ]);

    const models = protocol.modelsFromSessionNew(raw, perModel);
    expect(models.map((model) => model.nativeId)).toEqual([
      "gemini-4-neon",
      "gemini-4-carbon",
      "gemini-4-hydrogen",
      "gemini-pro-orchestrator-neon",
      "gemini-pro-orchestrator",
      "gemini-pro-orchestrator-argon",
      "claude-opus-5-5",
      "claude-sonnet-5-5",
    ]);
    expect(
      models
        .find((m) => m.nativeId === "gemini-4-neon")
        ?.settings?.[0]?.options.map((o) => o.value),
    ).toEqual(["low", "medium", "high", "xhigh"]);
    expect(
      models
        .find((m) => m.nativeId === "gemini-4-carbon")
        ?.settings?.[0]?.options.map((o) => o.value),
    ).toEqual(["low", "medium", "high"]);
    expect(models.find((m) => m.nativeId === "claude-opus-5-5")?.settings?.[0]?.value).toBe(
      "medium",
    );
    expect(
      models.find((m) => m.nativeId === "gemini-pro-orchestrator-neon")?.settings,
    ).toBeUndefined();
    expect(models.find((m) => m.nativeId === "gemini-pro-orchestrator")?.settings).toBeUndefined();
    expect(
      models.find((m) => m.nativeId === "gemini-pro-orchestrator-argon")?.settings,
    ).toBeUndefined();
  });

  it("does not copy the initial model's thought_level onto other models when currentValue is known", () => {
    const models = protocol.modelsFromSessionNew({
      configOptions: [
        {
          id: "model",
          category: "model",
          currentValue: "gemini-4-neon",
          options: [
            { value: "gemini-4-neon", name: "Gemini 4 Neon" },
            { value: "gemini-pro-orchestrator-neon", name: "Orchestrator (Neon)" },
          ],
        },
        {
          id: "thought_level",
          category: "thought_level",
          currentValue: "high",
          options: [
            { value: "low", name: "Low" },
            { value: "high", name: "High" },
          ],
        },
      ],
    });
    expect(models.find((m) => m.nativeId === "gemini-4-neon")?.settings).toHaveLength(1);
    expect(
      models.find((m) => m.nativeId === "gemini-pro-orchestrator-neon")?.settings,
    ).toBeUndefined();
  });

  it("records allowed option values in readConfigOptions", () => {
    const options = protocol.readConfigOptions([
      {
        id: "thought_level",
        category: "thought_level",
        currentValue: "high",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ]);
    expect(options[0]?.values).toEqual(["low", "medium", "high"]);
  });

  it("uses opaque permission IDs by semantic kind and never fabricates an ID", () => {
    const request = protocol.permissionRequestFromAcp({
      toolCall: { toolCallId: "t1", title: "Write file", kind: "edit" },
      options: [
        { optionId: "yes-7", kind: "allow_once" },
        { optionId: "no-9", kind: "reject_once" },
      ],
    });
    expect(request).toMatchObject({ callId: "t1", kind: "edit" });
    expect(protocol.permissionOptionId("allow", request.optionIds, request.optionKinds)).toBe(
      "yes-7",
    );
    expect(protocol.permissionOptionId("deny", request.optionIds, request.optionKinds)).toBe(
      "no-9",
    );
    expect(protocol.permissionOptionId("deny", ["allow_once"])).toBeNull();
    expect(protocol.permissionOptionId("allow", [])).toBeNull();
    expect(
      protocol.autoPermissionOption("supervised", "edit", request.optionIds, request.optionKinds),
    ).toBeNull();
    expect(
      protocol.autoPermissionOption("auto", "execute", request.optionIds, request.optionKinds),
    ).toBeNull();
    expect(
      protocol.autoPermissionOption(
        "auto-accept-edits",
        "execute",
        request.optionIds,
        request.optionKinds,
      ),
    ).toBeNull();
    expect(
      protocol.autoPermissionOption(
        "auto-accept-edits",
        "edit",
        request.optionIds,
        request.optionKinds,
      ),
    ).toBe("yes-7");
    expect(
      protocol.autoPermissionOption(
        "full-access",
        "execute",
        request.optionIds,
        request.optionKinds,
      ),
    ).toBe("yes-7");
  });

  it("maps text, reasoning, tools and plans without fx-specific result decoding", () => {
    const parse = (update: unknown) => protocol.eventsFromAcpUpdate({ update });
    expect(
      parse({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "hi" } }),
    ).toEqual([{ type: "message.delta", text: "hi" }]);
    expect(parse({ sessionUpdate: "agent_thought_chunk", content: { text: "think" } })).toEqual([
      { type: "reasoning.delta", text: "think" },
    ]);
    expect(
      parse({
        sessionUpdate: "tool_call",
        toolCallId: "t",
        title: "Read file",
        kind: "read",
        status: "completed",
      }),
    ).toMatchObject([{ type: "tool.updated", callId: "t", kind: "read", status: "completed" }]);
    expect(
      parse({ sessionUpdate: "plan", entries: [{ content: "Check code", status: "pending" }] }),
    ).toMatchObject([{ type: "tasks.updated", items: [{ text: "Check code" }] }]);
    expect(parse({ sessionUpdate: "available_commands_update", availableCommands: [] })).toEqual(
      [],
    );
  });

  it("classifies tools that outlive session/prompt and version-gated steering", () => {
    expect(protocol.antigravityToolOutlivesPrompt({ kind: "execute", title: "Run command" })).toBe(
      true,
    );
    expect(
      protocol.antigravityToolOutlivesPrompt({
        kind: "execute",
        title: "Dev server",
        isDaemon: true,
      }),
    ).toBe(false);
    expect(protocol.antigravityToolOutlivesPrompt({ kind: "other", title: "Run schedule" })).toBe(
      true,
    );
    expect(protocol.antigravityToolOutlivesPrompt({ kind: "read", title: "Read file" })).toBe(
      false,
    );
    expect(protocol.antigravitySteersWithPrompt({ agentInfo: { version: "1.5.8" } })).toBe(true);
    expect(protocol.antigravitySteersWithPrompt({ agentInfo: { version: "1.4.2" } })).toBe(false);
  });

  it("parses native interaction_* questions and elicitation/create forms", () => {
    const interactionParams = {
      toolCall: { toolCallId: "interaction_42", title: "Pick target?" },
      options: [
        { optionId: "opt-a", name: "Option A" },
        { optionId: "opt-b", name: "Option B" },
      ],
    };
    expect(protocol.isAntigravityUserInputRequest(interactionParams)).toBe(true);
    const parsed = protocol.antigravityUserInputQuestion(interactionParams)!;
    expect(parsed.questions[0].options).toEqual([
      { id: "opt-a", label: "Option A", literal: true },
      { id: "opt-b", label: "Option B", literal: true },
    ]);
    expect(
      protocol.antigravityUserInputResponse(parsed, {
        kind: "answered",
        answers: { interaction_42: ["opt-b"] },
        custom: {},
      }),
    ).toEqual({ outcome: { outcome: "selected", optionId: "opt-b" } });

    const form = protocol.antigravityElicitationForm({
      mode: "form",
      message: "1 question",
      requestedSchema: {
        type: "object",
        properties: {
          q1: {
            type: "string",
            title: "Which approach?",
            enum: ["fast", "safe"],
          },
        },
      },
    })!;
    expect(form.questions[0].prompt).toBe("Which approach?");
    expect(
      protocol.antigravityElicitationResponse(form, {
        kind: "answered",
        answers: { q1: ["safe"] },
        custom: {},
      }),
    ).toEqual({ action: "accept", content: { q1: "safe" } });
  });
});

it("reads only a bounded token count as the Antigravity auto-compact window", () => {
  expect(antigravity.antigravityAutoCompactWindow({ autoCompactWindow: "300000" })).toBe(300_000);
  for (const autoCompactWindow of ["default", "", "10000", "2000000", "3e5"])
    expect(antigravity.antigravityAutoCompactWindow({ autoCompactWindow })).toBeUndefined();
  expect(antigravity.antigravityAutoCompactWindow(undefined)).toBeUndefined();
});
