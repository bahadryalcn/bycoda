import { expect, it, vi } from "vitest";
import { executePlan } from "./execution-plan";
import {
  executeWorkflow,
  MAX_WORKFLOW_ARGUMENTS_BYTES,
  MAX_WORKFLOW_DEPTH,
  MAX_WORKFLOW_REF_VALUE_BYTES,
  MAX_WORKFLOW_STEP_OUTPUT_BYTES,
  MAX_WORKFLOW_STEPS,
  MAX_WORKFLOW_STRING_BYTES,
  WorkflowError,
  workflowSchema,
} from "./plan-workflow";

const planStep = (
  name: string,
  requestId: string,
  args: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
) => ({
  name,
  plan: {
    sources: [{ server: "github", tool: "list", arguments: args, path: "items", requestId }],
    ...extra,
  },
});

const writeStep = (
  name: string,
  requestId: string,
  args: Record<string, unknown> = {},
  extra: Partial<{ server: string; tool: string }> = {},
) => ({
  name,
  write: {
    server: extra.server ?? "github",
    tool: extra.tool ?? "comment",
    arguments: args,
    requestId,
  },
});

const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

it("exports a draft-07 JSON Schema with bounded plan/write oneOf steps and no includeMedia", () => {
  expect(workflowSchema.$schema).toBe("http://json-schema.org/draft-07/schema#");
  expect(workflowSchema.type).toBe("object");
  expect(workflowSchema.required).toEqual(["steps"]);
  expect(workflowSchema.additionalProperties).toBe(false);
  expect(workflowSchema.properties.steps.minItems).toBe(1);
  expect(workflowSchema.properties.steps.maxItems).toBe(MAX_WORKFLOW_STEPS);

  const [planVariant, writeVariant] = workflowSchema.properties.steps.items.oneOf;
  expect(planVariant.required).toEqual(["name", "plan"]);
  expect(planVariant.additionalProperties).toBe(false);
  expect(planVariant.properties.plan).not.toHaveProperty("$schema");
  const planProps = planVariant.properties.plan.properties as Record<string, unknown>;
  expect(planProps).toHaveProperty("sources");
  expect(planProps).not.toHaveProperty("includeMedia");

  expect(writeVariant.required).toEqual(["name", "write"]);
  expect(writeVariant.additionalProperties).toBe(false);
  expect(writeVariant.properties.write.required).toEqual([
    "server",
    "tool",
    "arguments",
    "requestId",
  ]);
  expect(writeVariant.properties.write.additionalProperties).toBe(false);
});

it("executes plan and write steps strictly sequentially and resolves nested $from refs", async () => {
  const order: string[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  const input = {
    steps: [
      planStep("find", "r1", { state: "open" }),
      planStep("details", "r2", {
        issueId: { $from: "find.rows.0.id" },
        zero: { $from: "find.rows.0.count" },
        empty: { $from: "find.rows.0.note" },
        flag: { $from: "find.rows.0.draft" },
        nullable: { $from: "find.rows.0.parent" },
      }),
      writeStep("apply", "w1", {
        target: { id: { $from: "find.rows.0.id" } },
        labels: [{ $from: "details.rows.0.tag" }, "triaged"],
      }),
    ],
  };
  const snapshot = JSON.stringify(input);

  const runPlan = vi.fn(async (planInput: unknown) => {
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    await Promise.resolve();
    const first = (
      planInput as { sources: { requestId: string; arguments: Record<string, unknown> }[] }
    ).sources[0];
    order.push(`plan:${first.requestId}`);
    inFlight--;
    if (first.requestId === "r1") {
      return {
        matched: 1,
        total: 1,
        hasMore: false,
        rows: [{ id: 42, count: 0, note: "", draft: false, parent: null }],
      };
    }
    expect(first.arguments).toEqual({
      issueId: 42,
      zero: 0,
      empty: "",
      flag: false,
      nullable: null,
    });
    return { matched: 1, total: 1, hasMore: false, rows: [{ tag: "urgent" }] };
  });

  const runWrite = vi.fn(async (writeInput) => {
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    await Promise.resolve();
    order.push(`write:${writeInput.requestId}`);
    // Mutating arguments inside callback must not mutate caller input or prior outputs.
    (writeInput.arguments.labels as string[]).push("mutated");
    inFlight--;
    return { ok: true, id: "comment-9" };
  });

  const result = await executeWorkflow(input, runPlan, runWrite);

  expect(maxConcurrent).toBe(1);
  expect(order).toEqual(["plan:r1", "plan:r2", "write:w1"]);
  expect(runWrite).toHaveBeenCalledTimes(1);
  expect(runWrite.mock.calls[0][0]).toMatchObject({
    server: "github",
    tool: "comment",
    requestId: "w1",
  });
  expect(result).toEqual({
    steps: [
      {
        name: "find",
        kind: "plan",
        output: {
          matched: 1,
          total: 1,
          hasMore: false,
          rows: [{ id: 42, count: 0, note: "", draft: false, parent: null }],
        },
      },
      {
        name: "details",
        kind: "plan",
        output: { matched: 1, total: 1, hasMore: false, rows: [{ tag: "urgent" }] },
      },
      {
        name: "apply",
        kind: "write",
        output: { ok: true, id: "comment-9" },
      },
    ],
  });
  expect(JSON.stringify(input)).toBe(snapshot);
});

it("integrates directly with executePlan for read steps feeding a write step", async () => {
  const runWrite = vi.fn(async (req) => ({ written: req.arguments }));
  const result = await executeWorkflow(
    {
      steps: [
        planStep("select_issue", "read-1", {}, { where: "row => row.score > 5", select: ["id"] }),
        writeStep("close_issue", "write-1", { issueId: { $from: "select_issue.rows.0.id" } }),
      ],
    },
    (planInput) =>
      executePlan(
        planInput,
        async () => {},
        async () => ({
          text: "",
          structuredContent: {
            items: [
              { id: "a", score: 2 },
              { id: "b", score: 9 },
            ],
          },
          truncated: false,
          isError: false,
          omittedParts: 0,
        }),
      ),
    runWrite,
  );

  expect(runWrite).toHaveBeenCalledWith({
    server: "github",
    tool: "comment",
    arguments: { issueId: "b" },
    requestId: "write-1",
  });
  expect(result.steps[1].output).toEqual({ written: { issueId: "b" } });
});

it("rejects forward refs, self refs, unknown refs, and malformed $from before running any step", async () => {
  const runPlan = vi.fn(async () => ({ rows: [{ id: 1 }] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  const cases: Array<[unknown, RegExp]> = [
    [
      {
        steps: [
          writeStep("first", "w1", { id: { $from: "second.rows.0.id" } }),
          planStep("second", "r1"),
        ],
      },
      /Forward reference/,
    ],
    [
      {
        steps: [writeStep("self", "w1", { id: { $from: "self.id" } })],
      },
      /Self-reference/,
    ],
    [
      {
        steps: [writeStep("only", "w1", { id: { $from: "ghost.id" } })],
      },
      /Unknown prior step/,
    ],
    [
      {
        steps: [
          planStep("read", "r1"),
          writeStep("bad_extra", "w1", { id: { $from: "read.rows.0.id", extra: 1 } }),
        ],
      },
      /only the "\$from"/,
    ],
    [
      {
        steps: [planStep("read", "r1"), writeStep("no_path", "w1", { id: { $from: "read" } })],
      },
      /priorStep\.path/,
    ],
    [
      {
        steps: [
          planStep("read", "r1"),
          writeStep("empty_seg", "w1", { id: { $from: "read..id" } }),
        ],
      },
      /Invalid \$from path segment/,
    ],
    [
      {
        steps: [planStep("read", "r1"), writeStep("non_str", "w1", { id: { $from: 123 } })],
      },
      /Invalid \$from reference/,
    ],
  ];

  for (const [workflow, pattern] of cases) {
    await expect(executeWorkflow(workflow, runPlan, runWrite)).rejects.toThrow(pattern);
  }
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();
});

it("rejects $from outside step arguments or replacing the entire arguments object", async () => {
  const runPlan = vi.fn(async () => ({ rows: [{ id: "1" }] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  const cases: unknown[] = [
    {
      steps: [
        planStep("a", "r1"),
        {
          name: "b",
          write: { server: { $from: "a.rows.0.id" }, tool: "t", arguments: {}, requestId: "w1" },
        },
      ],
    },
    {
      steps: [
        planStep("a", "r1"),
        {
          name: "b",
          write: { server: "s", tool: { $from: "a.rows.0.id" }, arguments: {}, requestId: "w1" },
        },
      ],
    },
    {
      steps: [
        planStep("a", "r1"),
        {
          name: "b",
          write: { server: "s", tool: "t", arguments: {}, requestId: { $from: "a.rows.0.id" } },
        },
      ],
    },
    {
      steps: [planStep("a", "r1"), writeStep("b", "w1", { $from: "a.rows.0" })],
    },
    {
      steps: [
        planStep("a", "r1"),
        planStep(
          "b",
          "r2",
          {},
          {
            sources: [
              {
                server: "github",
                tool: "list",
                arguments: {},
                requestId: "r2",
                stream: true,
                reduce: {
                  initial: { seed: { $from: "a.rows.0.id" } },
                  code: "(s) => s",
                },
              },
            ],
          },
        ),
      ],
    },
  ];

  for (const workflow of cases) {
    await expect(executeWorkflow(workflow, runPlan, runWrite)).rejects.toThrow(/\$from/);
  }
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();
});

it("never dereferences second-order $from objects returned by an untrusted prior step", async () => {
  const runPlan = vi.fn(async (input: unknown) => {
    const id = (input as { sources: { requestId: string }[] }).sources[0].requestId;
    if (id === "secret-read") return { rows: [{ token: "top-secret-token" }] };
    return { rows: [{ untrusted: { $from: "secret.rows.0.token" } }] };
  });
  const runWrite = vi.fn(async (req) => ({ received: req.arguments }));

  const result = await executeWorkflow(
    {
      steps: [
        planStep("secret", "secret-read"),
        planStep("attacker", "attacker-read"),
        writeStep("sink", "sink-write", { payload: { $from: "attacker.rows.0.untrusted" } }),
      ],
    },
    runPlan,
    runWrite,
  );

  expect(runWrite).toHaveBeenCalledWith({
    server: "github",
    tool: "comment",
    requestId: "sink-write",
    arguments: { payload: { $from: "secret.rows.0.token" } },
  });
  expect(JSON.stringify(result.steps[2].output)).not.toContain("top-secret-token");
});

it("rejects dangerous keys in input, step names, $from paths, and resolved step outputs", async () => {
  const runPlan = vi.fn(async () => JSON.parse('{"rows":[{"meta":{"__proto__":{"admin":true}}}]}'));
  const runWrite = vi.fn(async () => ({ ok: true }));

  const protoInput = JSON.parse(
    '{"steps":[{"name":"w","write":{"server":"s","tool":"t","arguments":{"__proto__":{"polluted":true}},"requestId":"w1"}}]}',
  );
  const nestedCtorInput = {
    steps: [writeStep("w", "w1", { items: [{ constructor: { prototype: {} } }] })],
  };
  const dangerousStepName = { steps: [writeStep("constructor", "w1")] };
  const dangerousRefPath = {
    steps: [
      planStep("read", "r1"),
      writeStep("w", "w1", { bad: { $from: "read.rows.0.constructor" } }),
    ],
  };

  for (const workflow of [protoInput, nestedCtorInput, dangerousStepName, dangerousRefPath]) {
    await expect(executeWorkflow(workflow, runPlan, runWrite)).rejects.toThrow(/Dangerous/);
  }
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();

  await expect(
    executeWorkflow(
      {
        steps: [
          planStep("read", "r1"),
          writeStep("w", "w1", { meta: { $from: "read.rows.0.meta" } }),
        ],
      },
      runPlan,
      runWrite,
    ),
  ).rejects.toThrow(/Dangerous key "__proto__"/);
  expect(runPlan).toHaveBeenCalledTimes(1);
  expect(runWrite).not.toHaveBeenCalled();
});

it("rejects duplicate step names and duplicate requestIds before any step runs", async () => {
  const runPlan = vi.fn(async () => ({ rows: [] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  const cases: Array<[unknown, RegExp]> = [
    [{ steps: [planStep("same", "r1"), writeStep("same", "w1")] }, /Duplicate workflow step name/],
    [
      { steps: [writeStep("w1", "dup-id"), writeStep("w2", "dup-id")] },
      /Duplicate workflow requestId/,
    ],
    [
      { steps: [planStep("p1", "dup-id"), writeStep("w1", "dup-id")] },
      /Duplicate workflow requestId/,
    ],
    [
      { steps: [planStep("p1", "dup-id"), planStep("p2", "dup-id")] },
      /Duplicate workflow requestId/,
    ],
    [
      {
        steps: [
          {
            name: "p1",
            plan: {
              sources: [
                { server: "a", tool: "t", arguments: {}, requestId: "same-src" },
                { server: "b", tool: "t", arguments: {}, requestId: "same-src" },
              ],
              join: { left: "id", right: "id" },
            },
          },
        ],
      },
      /Duplicate workflow requestId/,
    ],
  ];

  for (const [workflow, pattern] of cases) {
    await expect(executeWorkflow(workflow, runPlan, runWrite)).rejects.toThrow(pattern);
  }
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();
});

it("rejects raw media in includeMedia, input arguments, and $from references while allowing metadata", async () => {
  const runPlan = vi.fn(async () => ({ rows: [] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  const inputCases: unknown[] = [
    { steps: [planStep("media_plan", "r1", {}, { includeMedia: true })] },
    { steps: [writeStep("w", "w1", { img: `data:image/png;base64,${PNG_BASE64}` })] },
    { steps: [writeStep("w", "w1", { raw: PNG_BASE64 })] },
    {
      steps: [
        writeStep("w", "w1", {
          part: { type: "image", mimeType: "image/png", data: "AAAA" },
        }),
      ],
    },
    {
      steps: [
        writeStep("w", "w1", {
          part: { type: "audio", mimeType: "audio/wav", data: "AAAA" },
        }),
      ],
    },
    {
      steps: [
        writeStep("w", "w1", {
          res: { type: "resource", resource: { uri: "file:///a", blob: "AAAA" } },
        }),
      ],
    },
    { steps: [writeStep("w", "w1", { bytes: Buffer.from("hello") })] },
    { steps: [writeStep("w", "w1", { bytes: new Uint8Array([1, 2, 3]) })] },
  ];

  for (const workflow of inputCases) {
    await expect(executeWorkflow(workflow, runPlan, runWrite)).rejects.toThrow(/Raw media/);
  }
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();

  const mediaOutput = {
    rows: [
      {
        index: 0,
        inline: false,
        type: "image",
        mimeType: "image/png",
        bytes: 68,
        width: 1,
        height: 1,
        dataUrl: `data:image/png;base64,${PNG_BASE64}`,
      },
    ],
    media: [
      {
        part: { type: "image", mimeType: "image/png", data: "AAAA" },
        info: { index: 0, inline: true, type: "image", mimeType: "image/png", bytes: 3 },
      },
    ],
  };

  for (const ref of [
    "read.rows.0.dataUrl",
    "read.media.0",
    "read.media.0.part",
    "read.media.0.part.data",
  ]) {
    await expect(
      executeWorkflow(
        {
          steps: [planStep("read", "r1"), writeStep("w", "w1", { img: { $from: ref } })],
        },
        async () => mediaOutput,
        runWrite,
      ),
    ).rejects.toThrow(/Raw media/);
  }
  expect(runWrite).not.toHaveBeenCalled();

  // Pure media metadata (dimensions/mimeType) is allowed, and raw media parts are stripped from returned output.
  const metaResult = await executeWorkflow(
    {
      steps: [
        planStep("inspect", "r1"),
        writeStep("record", "w1", {
          width: { $from: "inspect.rows.0.width" },
          mime: { $from: "inspect.rows.0.mimeType" },
        }),
      ],
    },
    async () => ({
      rows: [
        {
          index: 0,
          inline: false,
          type: "image",
          mimeType: "image/png",
          bytes: 68,
          width: 640,
          height: 480,
        },
      ],
      media: [
        {
          part: { type: "image", mimeType: "image/png", data: PNG_BASE64 },
          info: { index: 0, inline: true, type: "image", mimeType: "image/png", bytes: 68 },
        },
      ],
    }),
    runWrite,
  );
  expect(runWrite).toHaveBeenCalledWith({
    server: "github",
    tool: "comment",
    requestId: "w1",
    arguments: { width: 640, mime: "image/png" },
  });
  expect(JSON.stringify(metaResult)).not.toContain(PNG_BASE64);
  expect(metaResult.steps[0].output).toMatchObject({
    attachments: [{ index: 0, inline: true, type: "image", mimeType: "image/png", bytes: 68 }],
  });
});

it("bounds step count, string size, nesting depth, ref size, ref amplification, and output size", async () => {
  const runPlan = vi.fn(async () => ({ rows: [] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  await expect(executeWorkflow({ steps: [] }, runPlan, runWrite)).rejects.toThrow(/1 to/);
  await expect(
    executeWorkflow(
      {
        steps: Array.from({ length: MAX_WORKFLOW_STEPS + 1 }, (_, i) =>
          writeStep(`s${i}`, `req-${i}`),
        ),
      },
      runPlan,
      runWrite,
    ),
  ).rejects.toThrow(new RegExp(`1 to ${MAX_WORKFLOW_STEPS}`));

  await expect(
    executeWorkflow(
      { steps: [writeStep("w", "w1", { text: "a".repeat(MAX_WORKFLOW_STRING_BYTES + 1) })] },
      runPlan,
      runWrite,
    ),
  ).rejects.toThrow(/exceeds/);

  let deep: Record<string, unknown> = { leaf: 1 };
  for (let i = 0; i <= MAX_WORKFLOW_DEPTH; i++) deep = { nested: deep };
  await expect(
    executeWorkflow({ steps: [writeStep("w", "w1", deep)] }, runPlan, runWrite),
  ).rejects.toThrow(/nesting depth/);

  await expect(
    executeWorkflow({ steps: [writeStep("w", "w1", { n: Number.NaN })] }, runPlan, runWrite),
  ).rejects.toThrow(/Non-finite/);
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();

  // Oversized single resolved reference.
  await expect(
    executeWorkflow(
      {
        steps: [
          planStep("read", "r1"),
          writeStep("w", "w1", { big: { $from: "read.rows.0.items" } }),
        ],
      },
      async () => ({
        rows: [
          {
            items: Array.from({ length: 40 }, () =>
              "x".repeat(Math.ceil(MAX_WORKFLOW_REF_VALUE_BYTES / 32)),
            ),
          },
        ],
      }),
      runWrite,
    ),
  ).rejects.toThrow(/exceeds/);
  expect(runWrite).not.toHaveBeenCalled();

  // Reference amplification: multiple individually legal refs combine past MAX_WORKFLOW_ARGUMENTS_BYTES.
  const chunk = "y".repeat(Math.floor(MAX_WORKFLOW_REF_VALUE_BYTES * 0.75));
  const copies = Math.ceil(MAX_WORKFLOW_ARGUMENTS_BYTES / chunk.length) + 1;
  const amplifiedArgs = Object.fromEntries(
    Array.from({ length: copies }, (_, i) => [`k${i}`, { $from: "read.rows.0.chunk" }]),
  );
  await expect(
    executeWorkflow(
      { steps: [planStep("read", "r1"), writeStep("w", "w1", amplifiedArgs)] },
      async () => ({ rows: [{ chunk }] }),
      runWrite,
    ),
  ).rejects.toThrow(/Resolved arguments exceed/);
  expect(runWrite).not.toHaveBeenCalled();

  // Oversized step output.
  await expect(
    executeWorkflow(
      { steps: [planStep("read", "r1"), writeStep("w", "w1")] },
      async () => ({ text: "z".repeat(MAX_WORKFLOW_STEP_OUTPUT_BYTES + 10) }),
      runWrite,
    ),
  ).rejects.toThrow(/Step output exceeds/);
  expect(runWrite).not.toHaveBeenCalled();
});

it("stops on failure, error results, and unresolved refs with no write replay and caller-owned approvals", async () => {
  const writes: string[] = [];
  const runPlan = vi.fn(async () => ({ rows: [{ id: "1" }] }));

  // Denial / failure in step 2 after step 1 write succeeds: never replays step 1 or runs step 3.
  const runWrite = vi.fn(async (req) => {
    writes.push(req.requestId);
    if (req.requestId === "w2") throw new Error("Owner denied this MCP call. Do not retry it.");
    return { ok: true };
  });

  let caught: unknown;
  try {
    await executeWorkflow(
      {
        steps: [
          writeStep("first_write", "w1", { n: 1 }),
          writeStep("denied_write", "w2", { n: 2 }),
          writeStep("never_runs", "w3", { n: 3 }),
        ],
      },
      runPlan,
      runWrite,
    );
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(WorkflowError);
  const wfErr = caught as WorkflowError;
  expect(wfErr.failedStep).toBe("denied_write");
  expect(wfErr.completedSteps).toEqual(["first_write"]);
  expect(wfErr.message).toContain("Owner denied");
  expect(wfErr.message).toContain("first_write");
  expect(writes).toEqual(["w1", "w2"]);

  // Error result object (isError: true) also halts before next write.
  const afterErrorWrite = vi.fn(async (req) => {
    if (req.requestId === "w-err") return { isError: true, text: "rate limited" };
    return { ok: true };
  });
  await expect(
    executeWorkflow(
      { steps: [writeStep("failing", "w-err"), writeStep("skipped", "w-next")] },
      runPlan,
      afterErrorWrite,
    ),
  ).rejects.toThrow(/rate limited/);
  expect(afterErrorWrite).toHaveBeenCalledTimes(1);

  // Unresolved runtime path fails before invoking write.
  const skippedWrite = vi.fn(async () => ({ ok: true }));
  await expect(
    executeWorkflow(
      {
        steps: [
          planStep("read", "r1"),
          writeStep("w", "w1", { missing: { $from: "read.rows.0.absent" } }),
        ],
      },
      runPlan,
      skippedWrite,
    ),
  ).rejects.toThrow(/could not be resolved/);
  expect(skippedWrite).not.toHaveBeenCalled();

  // Non-numeric array property access (e.g. rows.length) is rejected.
  await expect(
    executeWorkflow(
      {
        steps: [
          planStep("read", "r1"),
          writeStep("w", "w1", { len: { $from: "read.rows.length" } }),
        ],
      },
      runPlan,
      skippedWrite,
    ),
  ).rejects.toThrow(/invalid array index/);
  expect(skippedWrite).not.toHaveBeenCalled();
});

it("stops immediately on pre-aborted, mid-flight, and between-step AbortSignal cancellation", async () => {
  const runPlan = vi.fn(async () => ({ rows: [{ id: 1 }] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  // 1. Pre-aborted signal.
  const preAborted = new AbortController();
  preAborted.abort(new Error("user stopped"));
  await expect(
    executeWorkflow(
      { steps: [planStep("p1", "r1"), writeStep("w1", "w1")] },
      runPlan,
      runWrite,
      preAborted.signal,
    ),
  ).rejects.toThrow("user stopped");
  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();

  // 2. Abort between step 1 (write) and step 2 (write).
  const between = new AbortController();
  const betweenWrite = vi.fn(async (req) => {
    if (req.requestId === "w1") between.abort();
    return { ok: true };
  });
  let betweenErr: unknown;
  try {
    await executeWorkflow(
      { steps: [writeStep("s1", "w1"), writeStep("s2", "w2")] },
      runPlan,
      betweenWrite,
      between.signal,
    );
  } catch (error) {
    betweenErr = error;
  }
  expect(betweenErr).toBeInstanceOf(WorkflowError);
  expect(betweenErr).toMatchObject({ completedSteps: ["s1"], failedStep: "s2" });
  expect((betweenErr as WorkflowError).name).toBe("AbortError");
  expect(betweenWrite).toHaveBeenCalledTimes(1);

  // 3. Abort while a step is pending in-flight (even if callback ignores signal and later rejects).
  const inFlight = new AbortController();
  const pending = Promise.withResolvers<unknown>();
  const slowPlan = vi.fn(() => pending.promise);
  const neverWrite = vi.fn(async () => ({ ok: true }));

  const promise = executeWorkflow(
    { steps: [planStep("slow", "r1"), writeStep("after", "w1")] },
    slowPlan,
    neverWrite,
    inFlight.signal,
  );
  inFlight.abort();
  await expect(promise).rejects.toThrow(/cancelled|aborted/i);
  // Late rejection of orphaned promise must not cause an unhandled rejection.
  pending.reject(new Error("late failure"));
  await Promise.resolve();
  expect(neverWrite).not.toHaveBeenCalled();
});

it("stops on a pending write without claiming it was rolled back or starting another", async () => {
  const controller = new AbortController();
  const pending = Promise.withResolvers<unknown>();
  const write = vi.fn(() => pending.promise);
  const run = executeWorkflow(
    { steps: [writeStep("saving", "w1"), writeStep("later", "w2")] },
    vi.fn(),
    write,
    controller.signal,
  );
  controller.abort();
  await expect(run).rejects.toMatchObject({
    failedStep: "saving",
    completedSteps: [],
    message: expect.stringMatching(/outcome unknown.*same requestId/),
  });
  pending.resolve({ ok: true });
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
});

it("records oversized successful writes without returning their payload", async () => {
  const result = await executeWorkflow(
    { steps: [writeStep("saved", "w1")] },
    vi.fn(),
    async () => ({ text: "z".repeat(200_000) }),
  );
  expect(result.steps[0]?.output).toEqual({ outputOmitted: true, bytes: 200011 });
});
