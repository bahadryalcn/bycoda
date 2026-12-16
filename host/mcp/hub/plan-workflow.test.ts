import { expect, it, vi } from "vitest";
import { executePlan } from "./execution-plan";
import {
  executeWorkflow,
  MAX_WORKFLOW_ARGUMENTS_BYTES,
  MAX_WORKFLOW_CONCURRENCY,
  MAX_WORKFLOW_DEPTH,
  MAX_WORKFLOW_OUTPUT_BYTES,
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
  expect(workflowSchema.properties.concurrency).toMatchObject({
    type: "integer",
    minimum: 1,
    maximum: MAX_WORKFLOW_CONCURRENCY,
    default: 1,
  });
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

it("validates top-level concurrency bounds and keeps default execution strictly sequential", async () => {
  const runPlan = vi.fn(async () => ({ rows: [] }));
  const runWrite = vi.fn(async () => ({ ok: true }));

  for (const bad of [
    0,
    -1,
    MAX_WORKFLOW_CONCURRENCY + 1,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    "2",
    null,
    true,
    {},
  ]) {
    await expect(
      executeWorkflow({ concurrency: bad, steps: [planStep("p1", "r1")] }, runPlan, runWrite),
    ).rejects.toThrow(/concurrency must be an integer from 1 to 4/);
  }

  await expect(
    executeWorkflow(
      { concurrency: { $from: "p1.rows.0.n" }, steps: [planStep("p1", "r1")] },
      runPlan,
      runWrite,
    ),
  ).rejects.toThrow(/\$from/);

  await expect(
    executeWorkflow({ extra: 1, steps: [planStep("p1", "r1")] }, runPlan, runWrite),
  ).rejects.toThrow(/only "steps" and "concurrency"/);

  expect(runPlan).not.toHaveBeenCalled();
  expect(runWrite).not.toHaveBeenCalled();

  // Independent plan steps remain strictly sequential when concurrency is omitted or 1.
  for (const input of [
    { steps: [planStep("p1", "r1"), planStep("p2", "r2"), planStep("p3", "r3")] },
    { concurrency: 1, steps: [planStep("p1", "r1"), planStep("p2", "r2"), planStep("p3", "r3")] },
  ]) {
    let inFlight = 0;
    let maxConcurrent = 0;
    const started: string[] = [];
    const result = await executeWorkflow(
      input,
      async (planInput) => {
        const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
        started.push(id);
        inFlight++;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        await Promise.resolve();
        inFlight--;
        return { rows: [{ id }] };
      },
      runWrite,
    );
    expect(maxConcurrent).toBe(1);
    expect(started).toEqual(["r1", "r2", "r3"]);
    expect(result.steps.map((s) => s.name)).toEqual(["p1", "p2", "p3"]);
  }
});

it("parallelizes independent plan steps up to concurrency and preserves declared result order", async () => {
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const started: string[] = [];
  let inFlight = 0;
  let maxConcurrent = 0;

  const runPlan = vi.fn(async (planInput: unknown, stepSignal?: AbortSignal) => {
    expect(stepSignal).toBeInstanceOf(AbortSignal);
    expect(stepSignal?.aborted).toBe(false);
    const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
    started.push(id);
    inFlight++;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    const gate = Promise.withResolvers<unknown>();
    gates.set(id, gate);
    try {
      return await gate.promise;
    } finally {
      inFlight--;
    }
  });

  const promise = executeWorkflow(
    {
      concurrency: 2,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        planStep("p2", "r2"),
        planStep("p3", "r3"),
        planStep("p4", "r4"),
      ],
    },
    runPlan,
    vi.fn(),
  );

  // Only the first 2 independent steps start immediately (in declared order).
  expect(started).toEqual(["r0", "r1"]);
  expect(inFlight).toBe(2);

  // Resolve out of order: r1 finishes before r0 -> r2 starts immediately.
  gates.get("r1")!.resolve({ rows: [{ id: "r1" }] });
  await vi.waitFor(() => expect(started).toEqual(["r0", "r1", "r2"]));
  expect(inFlight).toBe(2);

  // Resolve r2 before r0 -> r3 starts.
  gates.get("r2")!.resolve({ rows: [{ id: "r2" }] });
  await vi.waitFor(() => expect(started).toEqual(["r0", "r1", "r2", "r3"]));

  // Resolve r3, r0, then r4.
  gates.get("r3")!.resolve({ rows: [{ id: "r3" }] });
  await vi.waitFor(() => expect(started).toEqual(["r0", "r1", "r2", "r3", "r4"]));

  gates.get("r4")!.resolve({ rows: [{ id: "r4" }] });
  gates.get("r0")!.resolve({ rows: [{ id: "r0" }] });

  const result = await promise;
  expect(maxConcurrent).toBe(2);
  expect(result.steps).toEqual([
    { name: "p0", kind: "plan", output: { rows: [{ id: "r0" }] } },
    { name: "p1", kind: "plan", output: { rows: [{ id: "r1" }] } },
    { name: "p2", kind: "plan", output: { rows: [{ id: "r2" }] } },
    { name: "p3", kind: "plan", output: { rows: [{ id: "r3" }] } },
    { name: "p4", kind: "plan", output: { rows: [{ id: "r4" }] } },
  ]);
});

it("respects $from dependencies across single- and multi-source plans while scheduling ready work dynamically", async () => {
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const started: string[] = [];
  const receivedArgs = new Map<string, unknown>();

  const runPlan = vi.fn(async (planInput: unknown) => {
    const plan = planInput as {
      sources: { requestId: string; arguments: Record<string, unknown> }[];
    };
    const key = plan.sources.map((s) => s.requestId).join("+");
    started.push(key);
    receivedArgs.set(
      key,
      plan.sources.map((s) => structuredClone(s.arguments)),
    );
    // Mutating arguments in one concurrent step must not affect sibling steps.
    if (Array.isArray(plan.sources[0].arguments.tags)) {
      (plan.sources[0].arguments.tags as string[]).push("mutated-by-caller");
    }
    const gate = Promise.withResolvers<unknown>();
    gates.set(key, gate);
    return gate.promise;
  });

  const promise = executeWorkflow(
    {
      concurrency: 3,
      steps: [
        planStep("a", "ra"),
        planStep("b", "rb"),
        planStep("c", "rc", { fromA: { $from: "a.rows.0.id" }, tags: { $from: "a.rows.0.tags" } }),
        planStep("c2", "rc2", { tags: { $from: "a.rows.0.tags" } }),
        {
          name: "joined",
          plan: {
            sources: [
              {
                server: "github",
                tool: "list",
                arguments: { aId: { $from: "a.rows.0.id" } },
                requestId: "rj1",
              },
              {
                server: "github",
                tool: "list",
                arguments: { bId: { $from: "b.rows.0.id" } },
                requestId: "rj2",
              },
            ],
            join: { left: "id", right: "id" },
          },
        },
      ],
    },
    runPlan,
    vi.fn(),
  );

  // Only a and b have no dependencies.
  expect(started).toEqual(["ra", "rb"]);

  // Finishing a immediately unblocks c and c2 while b is still pending; joined still waits for b.
  gates.get("ra")!.resolve({ rows: [{ id: "A1", tags: ["x"] }] });
  await vi.waitFor(() => expect(started).toEqual(["ra", "rb", "rc", "rc2"]));
  expect(receivedArgs.get("rc")).toEqual([{ fromA: "A1", tags: ["x"] }]);
  expect(receivedArgs.get("rc2")).toEqual([{ tags: ["x"] }]);

  // Finishing b unblocks joined even while c and c2 are still in flight (concurrency 3).
  gates.get("rb")!.resolve({ rows: [{ id: "B2" }] });
  await vi.waitFor(() => expect(started).toEqual(["ra", "rb", "rc", "rc2", "rj1+rj2"]));
  expect(receivedArgs.get("rj1+rj2")).toEqual([{ aId: "A1" }, { bId: "B2" }]);

  gates.get("rc")!.resolve({ rows: [{ id: "C1" }] });
  gates.get("rc2")!.resolve({ rows: [{ id: "C2" }] });
  gates.get("rj1+rj2")!.resolve({ rows: [{ id: "J1" }] });

  const result = await promise;
  expect(result.steps.map((s) => s.name)).toEqual(["a", "b", "c", "c2", "joined"]);
});

it("treats write steps as strict sequential barriers between parallel plan blocks", async () => {
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const events: string[] = [];
  let inFlight = 0;
  let writeOverlapDetected = false;

  const runPlan = vi.fn(async (planInput: unknown) => {
    const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
    events.push(`start:plan:${id}`);
    inFlight++;
    const gate = Promise.withResolvers<unknown>();
    gates.set(id, gate);
    try {
      return await gate.promise;
    } finally {
      inFlight--;
      events.push(`end:plan:${id}`);
    }
  });

  const runWrite = vi.fn(async (req) => {
    events.push(`start:write:${req.requestId}`);
    inFlight++;
    if (inFlight > 1) writeOverlapDetected = true;
    const gate = Promise.withResolvers<unknown>();
    gates.set(req.requestId, gate);
    try {
      return await gate.promise;
    } finally {
      if (inFlight > 1) writeOverlapDetected = true;
      inFlight--;
      events.push(`end:write:${req.requestId}`);
    }
  });

  const promise = executeWorkflow(
    {
      concurrency: 4,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        // w1 has NO $from refs, yet must still wait for both p0 and p1.
        writeStep("w1", "w1"),
        planStep("p2", "r2"),
        planStep("p3", "r3"),
        writeStep("w2", "w2", { fromP3: { $from: "p3.rows.0.v" } }),
        planStep("p4", "r4"),
      ],
    },
    runPlan,
    runWrite,
  );

  // First plan block runs concurrently; w1 has not started.
  expect(events).toEqual(["start:plan:r0", "start:plan:r1"]);
  expect(runWrite).not.toHaveBeenCalled();

  gates.get("r0")!.resolve({ rows: [{ v: 0 }] });
  await vi.waitFor(() => expect(events).toContain("end:plan:r0"));
  // Still waiting for r1 before starting w1.
  expect(runWrite).not.toHaveBeenCalled();

  gates.get("r1")!.resolve({ rows: [{ v: 1 }] });
  await vi.waitFor(() => expect(events).toContain("start:write:w1"));
  // Now w1 runs alone; p2 and p3 must not start until w1 completes.
  expect(events).not.toContain("start:plan:r2");
  expect(events).not.toContain("start:plan:r3");

  gates.get("w1")!.resolve({ ok: true });
  await vi.waitFor(() => {
    expect(events).toContain("start:plan:r2");
    expect(events).toContain("start:plan:r3");
  });
  // After w1 finishes, p2 and p3 run in parallel; w2 still waits.
  expect(events).not.toContain("start:write:w2");

  gates.get("r3")!.resolve({ rows: [{ v: 3 }] });
  gates.get("r2")!.resolve({ rows: [{ v: 2 }] });
  await vi.waitFor(() => expect(events).toContain("start:write:w2"));
  expect(events).not.toContain("start:plan:r4");

  gates.get("w2")!.resolve({ ok: true });
  await vi.waitFor(() => expect(events).toContain("start:plan:r4"));

  gates.get("r4")!.resolve({ rows: [{ v: 4 }] });
  const result = await promise;

  expect(writeOverlapDetected).toBe(false);
  expect(result.steps.map((s) => s.name)).toEqual(["p0", "p1", "w1", "p2", "p3", "w2", "p4"]);
});

it("cancels sibling plan steps on failure and reports accurate partial failures in declared order", async () => {
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const signals = new Map<string, AbortSignal | undefined>();
  const neverWrite = vi.fn(async () => ({ ok: true }));

  const runPlan = vi.fn((planInput: unknown, stepSignal?: AbortSignal) => {
    const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
    signals.set(id, stepSignal);
    const gate = Promise.withResolvers<unknown>();
    gates.set(id, gate);
    return gate.promise;
  });

  const promise = executeWorkflow(
    {
      concurrency: 4,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        planStep("p2", "r2"),
        planStep("p3", "r3"),
        writeStep("after", "w1"),
      ],
    },
    runPlan,
    neverWrite,
  );

  // Resolve p3 first, then p0 (out of order), leaving p1 and p2 in-flight.
  gates.get("r3")!.resolve({ rows: [{ id: 3 }] });
  gates.get("r0")!.resolve({ rows: [{ id: 0 }] });
  await Promise.resolve();
  await Promise.resolve();

  // Now p2 fails while p1 is still in-flight (and ignores signal).
  gates.get("r2")!.reject(new Error("upstream 500"));

  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(WorkflowError);
  const wfErr = caught as WorkflowError;
  expect(wfErr.name).toBe("WorkflowError");
  expect(wfErr.failedStep).toBe("p2");
  // Completed steps reported deterministically in declared order, excluding in-flight p1 and failed p2.
  expect(wfErr.completedSteps).toEqual(["p0", "p3"]);
  expect(wfErr.message).toContain("upstream 500");
  // In-flight sibling p1 received abort signal.
  expect(signals.get("r1")?.aborted).toBe(true);
  // Write barrier never ran.
  expect(neverWrite).not.toHaveBeenCalled();

  // Late rejection of orphaned sibling must not trigger an unhandled rejection.
  gates.get("r1")!.reject(new Error("late sibling rejection"));
  await Promise.resolve();
});

it("cancels in-flight sibling plan steps on isError result and on $from resolution failure", async () => {
  // 1. isError result in parallel step cancels in-flight sibling.
  const errGates = new Map<string, PromiseWithResolvers<unknown>>();
  const errSignals = new Map<string, AbortSignal | undefined>();
  const neverWrite = vi.fn(async () => ({ ok: true }));

  const errPromise = executeWorkflow(
    {
      concurrency: 2,
      steps: [planStep("p0", "r0"), planStep("p1", "r1"), writeStep("w", "w1")],
    },
    (planInput, stepSignal) => {
      const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
      errSignals.set(id, stepSignal);
      const gate = Promise.withResolvers<unknown>();
      errGates.set(id, gate);
      return gate.promise;
    },
    neverWrite,
  );

  errGates.get("r1")!.resolve({ isError: true, text: "rate limited" });
  await expect(errPromise).rejects.toMatchObject({
    failedStep: "p1",
    completedSteps: [],
    message: expect.stringContaining("rate limited"),
  });
  expect(errSignals.get("r0")?.aborted).toBe(true);
  expect(neverWrite).not.toHaveBeenCalled();

  // 2. Unresolved $from ref in dependent step cancels still-running sibling.
  const refGates = new Map<string, PromiseWithResolvers<unknown>>();
  const refSignals = new Map<string, AbortSignal | undefined>();
  const refRunPlan = vi.fn((planInput: unknown, stepSignal?: AbortSignal) => {
    const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
    refSignals.set(id, stepSignal);
    const gate = Promise.withResolvers<unknown>();
    refGates.set(id, gate);
    return gate.promise;
  });

  const refPromise = executeWorkflow(
    {
      concurrency: 2,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        planStep("p2", "r2", { missing: { $from: "p0.rows.0.absent" } }),
      ],
    },
    refRunPlan,
    neverWrite,
  );

  refGates.get("r0")!.resolve({ rows: [{}] });
  await expect(refPromise).rejects.toMatchObject({
    failedStep: "p2",
    completedSteps: ["p0"],
    message: expect.stringMatching(/could not be resolved/),
  });
  expect(refSignals.get("r1")?.aborted).toBe(true);
  expect(refRunPlan).toHaveBeenCalledTimes(2);
});

it("enforces cumulative and per-step output quota bounds under concurrency", async () => {
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const signals = new Map<string, AbortSignal | undefined>();
  const started: string[] = [];
  const neverWrite = vi.fn(async () => ({ ok: true }));

  const runPlan = vi.fn((planInput: unknown, stepSignal?: AbortSignal) => {
    const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
    started.push(id);
    signals.set(id, stepSignal);
    const gate = Promise.withResolvers<unknown>();
    gates.set(id, gate);
    return gate.promise;
  });

  const promise = executeWorkflow(
    {
      concurrency: 4,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        planStep("p2", "r2"),
        planStep("p3", "r3"),
        planStep("p4", "r4"),
        writeStep("w1", "w1"),
      ],
    },
    runPlan,
    neverWrite,
  );

  // Each chunk is ~100 KB (<= 128 KB per step), so 2 fit under 256 KB but 3 exceed MAX_WORKFLOW_OUTPUT_BYTES.
  const payload = { text: "a".repeat(100_000) };
  gates.get("r2")!.resolve(payload);
  gates.get("r0")!.resolve(payload);
  await Promise.resolve();
  await Promise.resolve();

  // Third completion trips cumulative output quota, aborts in-flight r1/r4, and blocks w1.
  gates.get("r3")!.resolve(payload);

  await expect(promise).rejects.toMatchObject({
    failedStep: "p3",
    completedSteps: ["p0", "p2"],
    message: expect.stringMatching(/Total workflow output exceeds/),
  });
  expect(signals.get("r1")?.aborted).toBe(true);
  expect(neverWrite).not.toHaveBeenCalled();

  // Exact serialized output size never exceeds MAX_WORKFLOW_OUTPUT_BYTES.
  const exactBudget = await executeWorkflow(
    {
      concurrency: 2,
      steps: [planStep("a", "ra"), planStep("b", "rb")],
    },
    async () => ({ text: "x".repeat(120_000) }),
    vi.fn(),
  );
  expect(Buffer.byteLength(JSON.stringify(exactBudget), "utf8")).toBeLessThanOrEqual(
    MAX_WORKFLOW_OUTPUT_BYTES,
  );

  // Exact 1-byte over boundary rejects.
  const emptyResult = await executeWorkflow(
    { concurrency: 2, steps: [planStep("a", "ra"), planStep("b", "rb"), planStep("c", "rc")] },
    async () => ({ t: "" }),
    vi.fn(),
  );
  const overhead = Buffer.byteLength(JSON.stringify(emptyResult), "utf8");
  const exactFill = MAX_WORKFLOW_OUTPUT_BYTES - overhead;
  const part1 = 100_000;
  const part2 = 100_000;
  const part3 = exactFill - part1 - part2;
  const sizes: Record<string, number> = { ra: part1, rb: part2, rc: part3 };

  const atLimit = await executeWorkflow(
    { concurrency: 3, steps: [planStep("a", "ra"), planStep("b", "rb"), planStep("c", "rc")] },
    async (planInput) => {
      const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
      return { t: "k".repeat(sizes[id]) };
    },
    vi.fn(),
  );
  expect(Buffer.byteLength(JSON.stringify(atLimit), "utf8")).toBe(MAX_WORKFLOW_OUTPUT_BYTES);

  sizes.rc = part3 + 1;
  await expect(
    executeWorkflow(
      { concurrency: 3, steps: [planStep("a", "ra"), planStep("b", "rb"), planStep("c", "rc")] },
      async (planInput) => {
        const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
        return { t: "k".repeat(sizes[id]) };
      },
      vi.fn(),
    ),
  ).rejects.toThrow(/Total workflow output exceeds/);
});

it("handles external AbortSignal cancellation deterministically while parallel plan steps are in flight", async () => {
  const controller = new AbortController();
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const signals = new Map<string, AbortSignal | undefined>();
  const neverWrite = vi.fn(async () => ({ ok: true }));

  const promise = executeWorkflow(
    {
      concurrency: 3,
      steps: [
        planStep("p0", "r0"),
        planStep("p1", "r1"),
        planStep("p2", "r2"),
        writeStep("w1", "w1"),
      ],
    },
    (planInput, stepSignal) => {
      const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
      signals.set(id, stepSignal);
      const gate = Promise.withResolvers<unknown>();
      gates.set(id, gate);
      return gate.promise;
    },
    neverWrite,
    controller.signal,
  );

  // p0 completes; p1 and p2 remain in flight when external abort arrives.
  gates.get("r0")!.resolve({ rows: [{ id: 0 }] });
  await Promise.resolve();
  await Promise.resolve();

  controller.abort(new Error("user stopped"));

  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(WorkflowError);
  const wfErr = caught as WorkflowError;
  expect(wfErr.name).toBe("AbortError");
  expect(wfErr.failedStep).toBe("p1");
  expect(wfErr.completedSteps).toEqual(["p0"]);
  expect(wfErr.message).toContain("user stopped");
  expect(signals.get("r1")?.aborted).toBe(true);
  expect(signals.get("r2")?.aborted).toBe(true);
  expect(neverWrite).not.toHaveBeenCalled();

  // Late rejections of orphaned promises must not cause unhandled rejections.
  gates.get("r1")!.reject(new Error("late r1"));
  gates.get("r2")!.reject(new Error("late r2"));
  await Promise.resolve();
});

it("enforces resolved $from amplification bounds and write output omission with parallel plans", async () => {
  // 1. Oversized resolved arguments in a parallel dependent plan step cancel still-running siblings.
  const gates = new Map<string, PromiseWithResolvers<unknown>>();
  const signals = new Map<string, AbortSignal | undefined>();
  const chunk = "y".repeat(Math.floor(MAX_WORKFLOW_REF_VALUE_BYTES * 0.75));
  const copies = Math.ceil(MAX_WORKFLOW_ARGUMENTS_BYTES / chunk.length) + 1;
  const amplifiedArgs = Object.fromEntries(
    Array.from({ length: copies }, (_, i) => [`k${i}`, { $from: "p0.rows.0.chunk" }]),
  );

  const ampPromise = executeWorkflow(
    {
      concurrency: 2,
      steps: [planStep("p0", "r0"), planStep("p1", "r1"), planStep("p2", "r2", amplifiedArgs)],
    },
    (planInput, stepSignal) => {
      const id = (planInput as { sources: { requestId: string }[] }).sources[0].requestId;
      signals.set(id, stepSignal);
      const gate = Promise.withResolvers<unknown>();
      gates.set(id, gate);
      return gate.promise;
    },
    vi.fn(),
  );

  gates.get("r0")!.resolve({ rows: [{ chunk }] });
  await expect(ampPromise).rejects.toMatchObject({
    failedStep: "p2",
    completedSteps: ["p0"],
    message: expect.stringMatching(/Resolved arguments exceed/),
  });
  expect(signals.get("r1")?.aborted).toBe(true);

  // 2. Write step after parallel plan steps omits its payload when combined output would exceed MAX_WORKFLOW_OUTPUT_BYTES.
  const writeOmittedResult = await executeWorkflow(
    {
      concurrency: 2,
      steps: [planStep("p0", "r0"), planStep("p1", "r1"), writeStep("w1", "w1")],
    },
    async () => ({ text: "a".repeat(120_000) }),
    async () => ({ text: "b".repeat(30_000) }),
  );
  expect(writeOmittedResult.steps[2]?.output).toEqual({ outputOmitted: true, bytes: 30011 });
  expect(Buffer.byteLength(JSON.stringify(writeOmittedResult), "utf8")).toBeLessThanOrEqual(
    MAX_WORKFLOW_OUTPUT_BYTES,
  );
});
