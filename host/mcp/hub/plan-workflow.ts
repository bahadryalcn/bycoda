import { executionPlanSchema, parseExecutionPlan } from "./execution-plan";

export const MAX_WORKFLOW_STEPS = 10;
export const MAX_WORKFLOW_CONCURRENCY = 4;
export const MAX_WORKFLOW_INPUT_BYTES = 256 * 1024;
export const MAX_WORKFLOW_ARGUMENTS_BYTES = 64 * 1024;
export const MAX_WORKFLOW_REF_VALUE_BYTES = 32 * 1024;
export const MAX_WORKFLOW_STRING_BYTES = 32 * 1024;
export const MAX_WORKFLOW_STEP_OUTPUT_BYTES = 128 * 1024;
export const MAX_WORKFLOW_OUTPUT_BYTES = 256 * 1024;
export const MAX_WORKFLOW_DEPTH = 16;

const MAX_NODES = 2_000;
const MAX_ARRAY_LENGTH = 500;
const MAX_OBJECT_KEYS = 200;
const MAX_KEY_BYTES = 256;
const MAX_REF_LENGTH = 256;
const MAX_REF_SEGMENTS = 16;

const DANGEROUS_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const STEP_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const REQUEST_ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;
const ARRAY_INDEX_RE = /^(?:0|[1-9]\d*)$/;
const DATA_URL_MEDIA_RE =
  /^data:(?:image|audio|video|application\/octet-stream)\/[^,\s]{1,128}|^data:[^,\s;]{0,128};base64,/i;
const MEDIA_MIME_RE = /^(?:image|audio|video|application\/octet-stream)\//i;
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

const { $schema: _planDraftVersion, ...rawPlanSubSchema } = executionPlanSchema as Record<
  string,
  unknown
>;

const planSubSchemaProperties =
  rawPlanSubSchema.properties && typeof rawPlanSubSchema.properties === "object"
    ? Object.fromEntries(
        Object.entries(rawPlanSubSchema.properties as Record<string, unknown>).filter(
          ([key]) => key !== "includeMedia",
        ),
      )
    : {};

const workflowPlanSchema: Record<string, unknown> = {
  ...rawPlanSubSchema,
  properties: planSubSchemaProperties,
};

const allowedPlanKeys = new Set(Object.keys(planSubSchemaProperties));
const sourcesSubSchema = planSubSchemaProperties.sources as
  | { maxItems?: unknown; items?: { properties?: Record<string, unknown> } }
  | undefined;
const allowedPlanSourceKeys = new Set(Object.keys(sourcesSubSchema?.items?.properties ?? {}));
const maxPlanSources =
  typeof sourcesSubSchema?.maxItems === "number" && sourcesSubSchema.maxItems > 0
    ? sourcesSubSchema.maxItems
    : 3;

const stepNameSchema = {
  type: "string",
  minLength: 1,
  maxLength: 64,
  pattern: "^[a-zA-Z0-9_-]+$",
  description: "Unique step name used by later steps in {$from: 'priorStep.path'} references.",
};

const writeStepBodySchema = {
  type: "object",
  properties: {
    server: { type: "string", minLength: 1, maxLength: 100 },
    tool: { type: "string", minLength: 1, maxLength: 200 },
    arguments: {
      type: "object",
      propertyNames: { type: "string" },
      additionalProperties: {},
      description:
        "Tool arguments object. May include explicit {$from: 'priorStep.path'} references to outputs from earlier steps.",
    },
    requestId: {
      type: "string",
      minLength: 1,
      maxLength: 100,
      pattern: "^[a-zA-Z0-9_-]+$",
      description: "Unique request ID for this write step. Never reused across steps.",
    },
  },
  required: ["server", "tool", "arguments", "requestId"],
  additionalProperties: false,
};

export const workflowSchema = {
  $schema: "http://json-schema.org/draft-07/schema#",
  type: "object",
  properties: {
    concurrency: {
      type: "integer",
      minimum: 1,
      maximum: MAX_WORKFLOW_CONCURRENCY,
      default: 1,
      description:
        "Maximum number of independent read-only plan steps to run concurrently (1 to 4, default 1). Steps with $from dependencies wait for referenced prior steps, and write steps always run sequentially as strict barriers.",
    },
    steps: {
      type: "array",
      minItems: 1,
      maxItems: MAX_WORKFLOW_STEPS,
      description:
        "Bounded workflow steps. Each step runs either a read-only mcp.execute plan or a write tool call. Use {$from: 'priorStep.path'} inside arguments to reference earlier step outputs. Independent read-only plan steps may run concurrently when concurrency > 1; write steps always run sequentially.",
      items: {
        oneOf: [
          {
            type: "object",
            properties: {
              name: stepNameSchema,
              plan: workflowPlanSchema,
            },
            required: ["name", "plan"],
            additionalProperties: false,
          },
          {
            type: "object",
            properties: {
              name: stepNameSchema,
              write: writeStepBodySchema,
            },
            required: ["name", "write"],
            additionalProperties: false,
          },
        ],
      },
    },
  },
  required: ["steps"],
  additionalProperties: false,
} as const;

export type WorkflowWriteInput = {
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
  requestId: string;
};

export type WorkflowStepResult = {
  name: string;
  kind: "plan" | "write";
  output: unknown;
};

export type WorkflowResult = {
  steps: WorkflowStepResult[];
};

export class WorkflowError extends Error {
  readonly failedStep?: string;
  readonly completedSteps: readonly string[];

  constructor(
    message: string,
    options?: {
      failedStep?: string;
      completedSteps?: readonly string[];
      cause?: unknown;
      name?: string;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = options?.name ?? "WorkflowError";
    this.failedStep = options?.failedStep;
    this.completedSteps = [...(options?.completedSteps ?? [])];
  }
}

type ValidatedPlanStep = {
  index: number;
  name: string;
  kind: "plan";
  plan: Record<string, unknown>;
  dependencyIndices: readonly number[];
};

type ValidatedWriteStep = {
  index: number;
  name: string;
  kind: "write";
  write: WorkflowWriteInput;
};

type ValidatedStep = ValidatedPlanStep | ValidatedWriteStep;

type ValidatedWorkflow = {
  concurrency: number;
  steps: ValidatedStep[];
};

type ValidationBudget = {
  nodes: number;
};

function isBinaryData(value: unknown): boolean {
  return (
    Buffer.isBuffer(value) ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    (typeof Blob !== "undefined" && value instanceof Blob)
  );
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function ownKeysChecked(obj: Record<string, unknown>, context: string): string[] {
  const names = Object.getOwnPropertyNames(obj);
  for (const key of names) {
    if (DANGEROUS_KEYS.has(key))
      throw new Error(`Dangerous key "${key}" is not allowed in ${context}.`);
    if (key.includes("\0") || Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES)
      throw new Error(`Invalid property key in ${context}.`);
  }
  if (Object.getOwnPropertySymbols(obj).length > 0)
    throw new Error(`Symbol keys are not allowed in ${context}.`);
  return Object.keys(obj);
}

function isBase64MediaPayload(value: string): boolean {
  if (value.length < 32 || value.length % 4 !== 0 || !BASE64_RE.test(value)) return false;
  const head = Buffer.from(value.slice(0, 24), "base64");
  if (head.length < 12) return false;
  if (
    head[0] === 0x89 &&
    head[1] === 0x50 &&
    head[2] === 0x4e &&
    head[3] === 0x47 &&
    head[4] === 0x0d &&
    head[5] === 0x0a &&
    head[6] === 0x1a &&
    head[7] === 0x0a
  )
    return true;
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true;
  const ascii6 = head.toString("ascii", 0, 6);
  if (ascii6 === "GIF87a" || ascii6 === "GIF89a") return true;
  if (head.toString("ascii", 0, 4) === "RIFF") {
    const form = head.toString("ascii", 8, 12);
    if (form === "WEBP" || form === "WAVE" || form === "AVI ") return true;
  }
  const ascii4 = head.toString("ascii", 0, 4);
  if (ascii4 === "OggS" || ascii4 === "fLaC") return true;
  if (head.toString("ascii", 0, 3) === "ID3") return true;
  if (head.toString("ascii", 4, 8) === "ftyp") return true;
  return false;
}

function isDirectRawMediaObject(obj: Record<string, unknown>): boolean {
  const type = obj.type;
  if (
    (type === "image" || type === "audio" || type === "video") &&
    (typeof obj.data === "string" ||
      typeof obj.blob === "string" ||
      typeof obj.base64 === "string" ||
      isBinaryData(obj.data) ||
      isBinaryData(obj.blob))
  )
    return true;
  if (
    type === "resource" &&
    isPlainObject(obj.resource) &&
    (typeof obj.resource.blob === "string" || isBinaryData(obj.resource.blob))
  )
    return true;
  if (
    typeof obj.mimeType === "string" &&
    MEDIA_MIME_RE.test(obj.mimeType.trim()) &&
    (typeof obj.data === "string" ||
      typeof obj.blob === "string" ||
      typeof obj.base64 === "string" ||
      isBinaryData(obj.data) ||
      isBinaryData(obj.blob))
  )
    return true;
  return false;
}

function isRawMediaObject(obj: Record<string, unknown>): boolean {
  if (isDirectRawMediaObject(obj)) return true;
  if (isPlainObject(obj.part) && isDirectRawMediaObject(obj.part)) return true;
  return false;
}

function assertNotRawMediaString(value: string, context: string): void {
  if (DATA_URL_MEDIA_RE.test(value) || isBase64MediaPayload(value))
    throw new Error(`Raw media is not allowed in ${context}.`);
}

function parseFromRef(
  from: unknown,
  stepName: string,
  priorSteps: ReadonlySet<string>,
  allStepNames: ReadonlySet<string>,
): string[] {
  if (typeof from !== "string" || !from.length || from.length > MAX_REF_LENGTH)
    throw new Error(`Invalid $from reference in step "${stepName}".`);
  const segments = from.split(".");
  if (segments.length < 2 || segments.length > MAX_REF_SEGMENTS)
    throw new Error(
      `Invalid $from reference "${from}" in step "${stepName}". Use "priorStep.path".`,
    );
  for (const segment of segments) {
    if (DANGEROUS_KEYS.has(segment))
      throw new Error(`Dangerous key "${segment}" is not allowed in $from reference "${from}".`);
    if (!STEP_NAME_RE.test(segment))
      throw new Error(`Invalid $from path segment "${segment}" in step "${stepName}".`);
  }
  const targetStep = segments[0];
  if (targetStep === stepName)
    throw new Error(`Self-reference "${from}" is not allowed in step "${stepName}".`);
  if (!priorSteps.has(targetStep)) {
    if (allStepNames.has(targetStep))
      throw new Error(
        `Forward reference "${from}" in step "${stepName}" cannot target later step "${targetStep}".`,
      );
    throw new Error(
      `Unknown prior step "${targetStep}" referenced in "${from}" by step "${stepName}".`,
    );
  }
  return segments;
}

function validateJsonValue(
  value: unknown,
  options: {
    context: string;
    allowRefs: boolean;
    stepName?: string;
    priorSteps?: ReadonlySet<string>;
    allStepNames?: ReadonlySet<string>;
    dependencies?: Set<string>;
    depth: number;
    budget: ValidationBudget;
  },
): void {
  const { context, allowRefs, stepName, priorSteps, allStepNames, dependencies, depth, budget } =
    options;
  if (depth > MAX_WORKFLOW_DEPTH)
    throw new Error(`Value exceeds maximum nesting depth (${MAX_WORKFLOW_DEPTH}) in ${context}.`);
  if (++budget.nodes > MAX_NODES)
    throw new Error(`Value exceeds maximum node count (${MAX_NODES}) in ${context}.`);

  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number is not allowed in ${context}.`);
    return;
  }
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error(`NUL byte is not allowed in ${context}.`);
    if (Buffer.byteLength(value, "utf8") > MAX_WORKFLOW_STRING_BYTES)
      throw new Error(`String value exceeds ${MAX_WORKFLOW_STRING_BYTES} bytes in ${context}.`);
    assertNotRawMediaString(value, context);
    return;
  }
  if (isBinaryData(value))
    throw new Error(`Raw media or binary data is not allowed in ${context}.`);

  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH)
      throw new Error(`Array exceeds maximum length (${MAX_ARRAY_LENGTH}) in ${context}.`);
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new Error(`Sparse array is not allowed in ${context}.`);
      validateJsonValue(value[i], { ...options, depth: depth + 1 });
    }
    return;
  }

  if (!isPlainObject(value))
    throw new Error(`Unsupported value type is not allowed in ${context}.`);

  const keys = ownKeysChecked(value, context);
  if (keys.length > MAX_OBJECT_KEYS)
    throw new Error(`Object exceeds maximum property count (${MAX_OBJECT_KEYS}) in ${context}.`);

  if (Object.hasOwn(value, "$from")) {
    if (!allowRefs)
      throw new Error(`$from references are only allowed inside step arguments (${context}).`);
    if (keys.length !== 1)
      throw new Error(
        `Invalid $from reference in ${context}: must contain only the "$from" property.`,
      );
    const segments = parseFromRef(value.$from, stepName!, priorSteps!, allStepNames!);
    dependencies?.add(segments[0]);
    return;
  }

  if (isRawMediaObject(value)) throw new Error(`Raw media is not allowed in ${context}.`);

  for (const key of keys) {
    validateJsonValue(value[key], { ...options, depth: depth + 1 });
  }
}

function safeJsonByteLength(value: unknown, context: string): number {
  let json: string | undefined;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new Error(`Value in ${context} is not JSON-serializable.`);
  }
  if (json === undefined) throw new Error(`Value in ${context} is not JSON-serializable.`);
  return Buffer.byteLength(json, "utf8");
}

function validateArgumentsObject(
  args: unknown,
  stepName: string,
  priorSteps: ReadonlySet<string>,
  allStepNames: ReadonlySet<string>,
  context: string,
  dependencies?: Set<string>,
): Record<string, unknown> {
  if (!isPlainObject(args)) throw new Error(`Expected an arguments object in ${context}.`);
  const keys = ownKeysChecked(args, context);
  if (keys.length > MAX_OBJECT_KEYS)
    throw new Error(
      `Arguments object exceeds maximum property count (${MAX_OBJECT_KEYS}) in ${context}.`,
    );
  if (Object.hasOwn(args, "$from"))
    throw new Error(`$from cannot replace the entire arguments object in ${context}.`);
  if (isRawMediaObject(args)) throw new Error(`Raw media is not allowed in ${context}.`);

  const budget: ValidationBudget = { nodes: 1 };
  for (const key of keys) {
    validateJsonValue(args[key], {
      context: `${context}.${key}`,
      allowRefs: true,
      stepName,
      priorSteps,
      allStepNames,
      dependencies,
      depth: 1,
      budget,
    });
  }
  if (safeJsonByteLength(args, context) > MAX_WORKFLOW_ARGUMENTS_BYTES)
    throw new Error(`Arguments exceed ${MAX_WORKFLOW_ARGUMENTS_BYTES} bytes in ${context}.`);
  return args;
}

function validateNonEmptyString(
  value: unknown,
  maxLength: number,
  context: string,
  pattern?: RegExp,
): string {
  if (isPlainObject(value) && Object.hasOwn(value, "$from"))
    throw new Error(`$from references are only allowed inside step arguments (${context}).`);
  if (
    typeof value !== "string" ||
    !value.length ||
    value.length > maxLength ||
    value.includes("\0")
  )
    throw new Error(`Invalid string in ${context}.`);
  if (pattern && !pattern.test(value)) throw new Error(`Invalid format in ${context}.`);
  return value;
}

function validateWorkflowInput(input: unknown): ValidatedWorkflow {
  if (!isPlainObject(input)) throw new Error("Invalid workflow: expected an object with steps.");
  const rootKeys = ownKeysChecked(input, "workflow");
  if (rootKeys.some((key) => key !== "steps" && key !== "concurrency"))
    throw new Error('Invalid workflow: only "steps" and "concurrency" properties are allowed.');

  let concurrency = 1;
  if (Object.hasOwn(input, "concurrency") && input.concurrency !== undefined) {
    const rawConcurrency = input.concurrency;
    if (isPlainObject(rawConcurrency) && Object.hasOwn(rawConcurrency, "$from"))
      throw new Error(
        "$from references are only allowed inside step arguments (workflow.concurrency).",
      );
    if (
      typeof rawConcurrency !== "number" ||
      !Number.isInteger(rawConcurrency) ||
      rawConcurrency < 1 ||
      rawConcurrency > MAX_WORKFLOW_CONCURRENCY
    ) {
      throw new Error(
        `Invalid workflow: concurrency must be an integer from 1 to ${MAX_WORKFLOW_CONCURRENCY}.`,
      );
    }
    concurrency = rawConcurrency;
  }

  if (
    !Array.isArray(input.steps) ||
    input.steps.length < 1 ||
    input.steps.length > MAX_WORKFLOW_STEPS
  )
    throw new Error(`Invalid workflow: steps must contain 1 to ${MAX_WORKFLOW_STEPS} items.`);

  // Quick structural pre-scan for step names (and duplicate/dangerous name detection) before ref validation.
  const allStepNames = new Set<string>();
  const stepIndexByName = new Map<string, number>();
  const rawSteps = input.steps;
  for (let i = 0; i < rawSteps.length; i++) {
    const step = rawSteps[i];
    if (!isPlainObject(step)) throw new Error(`Invalid workflow step at index ${i}.`);
    ownKeysChecked(step, `steps[${i}]`);
    const name = step.name;
    if (typeof name === "string" && DANGEROUS_KEYS.has(name))
      throw new Error(`Dangerous step name "${name}" is not allowed.`);
    const validName = validateNonEmptyString(name, 64, `steps[${i}].name`, STEP_NAME_RE);
    if (allStepNames.has(validName))
      throw new Error(`Duplicate workflow step name "${validName}".`);
    allStepNames.add(validName);
    stepIndexByName.set(validName, i);
  }

  const priorSteps = new Set<string>();
  const seenRequestIds = new Set<string>();
  const validated: ValidatedStep[] = [];

  for (let i = 0; i < rawSteps.length; i++) {
    const step = rawSteps[i] as Record<string, unknown>;
    const stepKeys = ownKeysChecked(step, `steps[${i}]`);
    const name = step.name as string;
    const hasPlan = Object.hasOwn(step, "plan");
    const hasWrite = Object.hasOwn(step, "write");
    if (
      hasPlan === hasWrite ||
      stepKeys.some((key) => key !== "name" && key !== "plan" && key !== "write")
    )
      throw new Error(`Step "${name}" must specify exactly one of "plan" or "write".`);

    if (hasPlan) {
      const plan = step.plan;
      if (!isPlainObject(plan)) throw new Error(`Step "${name}" plan must be an object.`);
      const planKeys = ownKeysChecked(plan, `steps[${i}].plan`);
      if (plan.includeMedia === true)
        throw new Error(`Raw media (includeMedia) is not allowed in workflow step "${name}".`);
      for (const key of planKeys) {
        if (!allowedPlanKeys.has(key))
          throw new Error(`Unknown plan field "${key}" in workflow step "${name}".`);
      }
      const stepDependencies = new Set<string>();
      if (Object.hasOwn(plan, "program")) {
        if (!isPlainObject(plan.program)) throw new Error("Invalid workflow program.");
        const { arguments: args = {}, ...declaration } = plan.program;
        validateJsonValue(
          { ...plan, program: declaration },
          { context: `steps[${i}].plan`, allowRefs: false, depth: 1, budget: { nodes: 1 } },
        );
        validateArgumentsObject(
          args,
          name,
          priorSteps,
          allStepNames,
          `steps[${i}].plan.program.arguments`,
          stepDependencies,
        );
        const { program } = parseExecutionPlan(plan).data;
        if (!program) throw new Error("Invalid workflow program.");
        if (seenRequestIds.has(program.requestId))
          throw new Error(`Duplicate workflow requestId "${program.requestId}".`);
        seenRequestIds.add(program.requestId);
      } else {
        if (
          !Array.isArray(plan.sources) ||
          plan.sources.length < 1 ||
          plan.sources.length > maxPlanSources
        )
          throw new Error(
            `Step "${name}" plan.sources must contain 1 to ${maxPlanSources} sources.`,
          );

        const nonArgBudget: ValidationBudget = { nodes: 1 };
        for (const key of planKeys) {
          if (key === "sources") continue;
          validateJsonValue(plan[key], {
            context: `steps[${i}].plan.${key}`,
            allowRefs: false,
            depth: 1,
            budget: nonArgBudget,
          });
        }

        for (let s = 0; s < plan.sources.length; s++) {
          const source = plan.sources[s];
          const sourceCtx = `steps[${i}].plan.sources[${s}]`;
          if (!isPlainObject(source)) throw new Error(`Invalid plan source at ${sourceCtx}.`);
          const sourceKeys = ownKeysChecked(source, sourceCtx);
          for (const key of sourceKeys) {
            if (!allowedPlanSourceKeys.has(key))
              throw new Error(`Unknown plan source field "${key}" at ${sourceCtx}.`);
          }
          validateNonEmptyString(source.server, 100, `${sourceCtx}.server`);
          validateNonEmptyString(source.tool, 200, `${sourceCtx}.tool`);
          const requestId = validateNonEmptyString(
            source.requestId,
            100,
            `${sourceCtx}.requestId`,
            REQUEST_ID_RE,
          );
          if (seenRequestIds.has(requestId))
            throw new Error(`Duplicate workflow requestId "${requestId}".`);
          seenRequestIds.add(requestId);

          validateArgumentsObject(
            source.arguments,
            name,
            priorSteps,
            allStepNames,
            `${sourceCtx}.arguments`,
            stepDependencies,
          );

          for (const key of sourceKeys) {
            if (key === "arguments") continue;
            validateJsonValue(source[key], {
              context: `${sourceCtx}.${key}`,
              allowRefs: false,
              depth: 1,
              budget: nonArgBudget,
            });
          }
        }
      }
      const dependencyIndices = Array.from(stepDependencies, (depName) =>
        stepIndexByName.get(depName)!,
      ).sort((a, b) => a - b);
      validated.push({ index: i, name, kind: "plan", plan, dependencyIndices });
    } else {
      const write = step.write;
      const writeCtx = `steps[${i}].write`;
      if (!isPlainObject(write)) throw new Error(`Step "${name}" write must be an object.`);
      const writeKeys = ownKeysChecked(write, writeCtx);
      for (const key of writeKeys) {
        if (key !== "server" && key !== "tool" && key !== "arguments" && key !== "requestId")
          throw new Error(`Unknown write field "${key}" in workflow step "${name}".`);
      }
      const server = validateNonEmptyString(write.server, 100, `${writeCtx}.server`);
      const tool = validateNonEmptyString(write.tool, 200, `${writeCtx}.tool`);
      const requestId = validateNonEmptyString(
        write.requestId,
        100,
        `${writeCtx}.requestId`,
        REQUEST_ID_RE,
      );
      if (seenRequestIds.has(requestId))
        throw new Error(`Duplicate workflow requestId "${requestId}".`);
      seenRequestIds.add(requestId);
      const args = validateArgumentsObject(
        write.arguments,
        name,
        priorSteps,
        allStepNames,
        `${writeCtx}.arguments`,
      );
      validated.push({
        index: i,
        name,
        kind: "write",
        write: { server, tool, arguments: args, requestId },
      });
    }

    priorSteps.add(name);
  }

  if (safeJsonByteLength(input, "workflow") > MAX_WORKFLOW_INPUT_BYTES)
    throw new Error(`Workflow input exceeds ${MAX_WORKFLOW_INPUT_BYTES} bytes.`);

  return { concurrency, steps: validated };
}

function cloneAndValidateResolved(
  value: unknown,
  context: string,
  depth: number,
  budget: ValidationBudget,
): unknown {
  if (depth > MAX_WORKFLOW_DEPTH)
    throw new Error(
      `Resolved value exceeds maximum nesting depth (${MAX_WORKFLOW_DEPTH}) in ${context}.`,
    );
  if (++budget.nodes > MAX_NODES)
    throw new Error(`Resolved value exceeds maximum node count (${MAX_NODES}) in ${context}.`);

  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Non-finite number is not allowed in ${context}.`);
    return value;
  }
  if (typeof value === "string") {
    if (value.includes("\0")) throw new Error(`NUL byte is not allowed in ${context}.`);
    if (Buffer.byteLength(value, "utf8") > MAX_WORKFLOW_STRING_BYTES)
      throw new Error(`Resolved string exceeds ${MAX_WORKFLOW_STRING_BYTES} bytes in ${context}.`);
    assertNotRawMediaString(value, context);
    return value;
  }
  if (isBinaryData(value))
    throw new Error(`Raw media or binary data is not allowed in ${context}.`);

  if (Array.isArray(value)) {
    if (value.length > MAX_ARRAY_LENGTH)
      throw new Error(`Resolved array exceeds maximum length (${MAX_ARRAY_LENGTH}) in ${context}.`);
    const out: unknown[] = [];
    for (let i = 0; i < value.length; i++) {
      if (!Object.hasOwn(value, i)) throw new Error(`Sparse array is not allowed in ${context}.`);
      out.push(cloneAndValidateResolved(value[i], context, depth + 1, budget));
    }
    return out;
  }

  if (!isPlainObject(value))
    throw new Error(`Unsupported value type is not allowed in ${context}.`);

  const keys = ownKeysChecked(value, context);
  if (keys.length > MAX_OBJECT_KEYS)
    throw new Error(
      `Resolved object exceeds maximum property count (${MAX_OBJECT_KEYS}) in ${context}.`,
    );
  if (isRawMediaObject(value)) throw new Error(`Raw media is not allowed in ${context}.`);

  const out: Record<string, unknown> = {};
  for (const key of keys) {
    out[key] = cloneAndValidateResolved(value[key], context, depth + 1, budget);
  }
  return out;
}

function resolveRefValue(
  from: string,
  outputs: ReadonlyMap<string, unknown>,
  stepName: string,
): unknown {
  const segments = from.split(".");
  const sourceStep = segments[0];
  if (!outputs.has(sourceStep))
    throw new Error(`Missing output for prior step "${sourceStep}" referenced by "${from}".`);

  let current: unknown = outputs.get(sourceStep);
  for (let i = 1; i < segments.length; i++) {
    const segment = segments[i];
    if (DANGEROUS_KEYS.has(segment))
      throw new Error(`Dangerous key "${segment}" is not allowed in $from reference "${from}".`);
    if (isBinaryData(current))
      throw new Error(`Raw media cannot be referenced by "${from}" in step "${stepName}".`);
    if (isPlainObject(current) && isDirectRawMediaObject(current))
      throw new Error(`Raw media cannot be referenced by "${from}" in step "${stepName}".`);

    if (Array.isArray(current)) {
      if (!ARRAY_INDEX_RE.test(segment))
        throw new Error(
          `Workflow reference "${from}" in step "${stepName}" could not be resolved (invalid array index "${segment}").`,
        );
      const index = Number(segment);
      if (index < 0 || index >= current.length || !Object.hasOwn(current, index))
        throw new Error(
          `Workflow reference "${from}" in step "${stepName}" could not be resolved.`,
        );
      current = current[index];
      continue;
    }

    if (isPlainObject(current)) {
      if (!Object.hasOwn(current, segment))
        throw new Error(
          `Workflow reference "${from}" in step "${stepName}" could not be resolved.`,
        );
      current = current[segment];
      continue;
    }

    throw new Error(`Workflow reference "${from}" in step "${stepName}" could not be resolved.`);
  }

  if (current === undefined)
    throw new Error(`Workflow reference "${from}" in step "${stepName}" resolved to undefined.`);

  const refBudget: ValidationBudget = { nodes: 0 };
  const cloned = cloneAndValidateResolved(
    current,
    `reference "${from}" in step "${stepName}"`,
    0,
    refBudget,
  );
  if (safeJsonByteLength(cloned, `reference "${from}"`) > MAX_WORKFLOW_REF_VALUE_BYTES)
    throw new Error(
      `Resolved value for "${from}" in step "${stepName}" exceeds ${MAX_WORKFLOW_REF_VALUE_BYTES} bytes.`,
    );
  return cloned;
}

function resolveArguments(
  args: Record<string, unknown>,
  outputs: ReadonlyMap<string, unknown>,
  stepName: string,
): Record<string, unknown> {
  const budget: ValidationBudget = { nodes: 0 };

  function walk(value: unknown, depth: number): unknown {
    if (depth > MAX_WORKFLOW_DEPTH)
      throw new Error(
        `Resolved arguments exceed maximum nesting depth (${MAX_WORKFLOW_DEPTH}) in step "${stepName}".`,
      );
    if (++budget.nodes > MAX_NODES)
      throw new Error(
        `Resolved arguments exceed maximum node count (${MAX_NODES}) in step "${stepName}".`,
      );

    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (let i = 0; i < value.length; i++) out.push(walk(value[i], depth + 1));
      return out;
    }

    const obj = value as Record<string, unknown>;
    if (Object.hasOwn(obj, "$from")) {
      const resolved = resolveRefValue(obj.$from as string, outputs, stepName);
      // Re-verify combined depth and node budget after splicing resolved data into arguments.
      return cloneAndValidateResolved(resolved, `arguments of step "${stepName}"`, depth, budget);
    }

    const out: Record<string, unknown> = {};
    for (const key of Object.keys(obj)) {
      out[key] = walk(obj[key], depth + 1);
    }
    return out;
  }

  const resolved: Record<string, unknown> = {};
  budget.nodes = 1;
  for (const key of Object.keys(args)) {
    resolved[key] = walk(args[key], 1);
  }
  if (
    safeJsonByteLength(resolved, `arguments of step "${stepName}"`) > MAX_WORKFLOW_ARGUMENTS_BYTES
  )
    throw new Error(
      `Resolved arguments exceed ${MAX_WORKFLOW_ARGUMENTS_BYTES} bytes in step "${stepName}".`,
    );
  return resolved;
}

function resolvePlanInput(
  plan: Record<string, unknown>,
  outputs: ReadonlyMap<string, unknown>,
  stepName: string,
): Record<string, unknown> {
  const bind = (source: Record<string, unknown>) => ({
    ...source,
    arguments: resolveArguments(
      (source.arguments ?? {}) as Record<string, unknown>,
      outputs,
      stepName,
    ),
  });
  const resolved = isPlainObject(plan.program)
    ? { ...plan, program: bind(plan.program) }
    : { ...plan, sources: (plan.sources as Record<string, unknown>[]).map(bind) };
  if (
    safeJsonByteLength(resolved, `resolved plan of step "${stepName}"`) > MAX_WORKFLOW_INPUT_BYTES
  )
    throw new Error(
      `Resolved plan exceeds ${MAX_WORKFLOW_INPUT_BYTES} bytes in step "${stepName}".`,
    );
  return resolved;
}

function isErrorStepOutput(value: unknown): string | undefined {
  if (!isPlainObject(value)) return undefined;
  if (value.isError === true) {
    return typeof value.text === "string" && value.text.trim()
      ? value.text.trim()
      : "Step returned an error result.";
  }
  if (value.untrusted === true && isPlainObject(value.data) && value.data.isError === true) {
    return typeof value.data.text === "string" && value.data.text.trim()
      ? value.data.text.trim()
      : "Step returned an error result.";
  }
  return undefined;
}

function stripMediaPartsFromRecord(obj: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(obj.media)) return obj;
  const hasPart = obj.media.some(
    (item) => isPlainObject(item) && isPlainObject(item.part) && isDirectRawMediaObject(item.part),
  );
  if (!hasPart) return obj;
  const { media, ...rest } = obj;
  const attachments = media.flatMap((item) =>
    isPlainObject(item) && isPlainObject(item.info) ? [item.info] : [],
  );
  return attachments.length ? { ...rest, attachments } : rest;
}

function sanitizeOutputForReturn(value: unknown): unknown {
  if (value === undefined) return null;
  if (!isPlainObject(value)) return value;
  if (value.untrusted === true && isPlainObject(value.data)) {
    const cleaned = stripMediaPartsFromRecord(value.data);
    return cleaned === value.data ? value : { ...value, data: cleaned };
  }
  return stripMediaPartsFromRecord(value);
}

function abortError(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return new Error(typeof reason === "string" && reason ? reason : "Workflow cancelled.");
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal, write = false): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    let pendingAbort: NodeJS.Immediate | undefined;
    const onAbort = () => {
      // Allow an already confirmed write and its authorization checks to settle
      // in this turn. A stalled approval or transport must still release the caller.
      if (write)
        pendingAbort = setImmediate(() =>
          reject(new Error("Write outcome unknown. Check with the same requestId only.")),
        );
      else reject(abortError(signal));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    const cleanup = () => {
      if (pendingAbort) clearImmediate(pendingAbort);
      signal.removeEventListener("abort", onAbort);
    };
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

function formatFailure(
  verb: "failed" | "cancelled",
  stepName: string,
  completedSteps: readonly string[],
  reason: string,
): string {
  const completedNote = completedSteps.length ? ` (completed: ${completedSteps.join(", ")})` : "";
  return `Workflow ${verb} at step "${stepName}"${completedNote}: ${reason}`;
}

const WORKFLOW_RESULT_BASE_BYTES = 12; // Buffer.byteLength('{"steps":[]}', "utf8")

function stepResultEntryBytes(step: ValidatedStep, stepBytes: number, isFirst: boolean): number {
  // Exact UTF-8 JSON length of {"name":"<ascii>","kind":"plan|write","output":<json>} plus leading comma.
  return stepBytes + step.name.length + step.kind.length + 31 + (isFirst ? 0 : 1);
}

export async function executeWorkflow(
  input: unknown,
  runPlan: (input: unknown, signal?: AbortSignal) => Promise<unknown>,
  runWrite: (input: WorkflowWriteInput) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<WorkflowResult> {
  if (signal?.aborted) throw abortError(signal);

  const { concurrency, steps } = validateWorkflowInput(input);
  const rawOutputs = new Map<string, unknown>();
  const completedFlags = Array.from({ length: steps.length }, () => false);
  const results = Array.from<unknown, WorkflowStepResult | undefined>(
    { length: steps.length },
    () => undefined,
  );
  let totalOutputBytes = WORKFLOW_RESULT_BASE_BYTES;
  let completedCount = 0;

  const getCompletedNames = (): string[] => {
    const names: string[] = [];
    for (let i = 0; i < steps.length; i++) {
      if (completedFlags[i]) names.push(steps[i].name);
    }
    return names;
  };

  const runWriteStep = async (step: ValidatedWriteStep): Promise<void> => {
    if (signal?.aborted) {
      const err = abortError(signal);
      const completed = getCompletedNames();
      throw new WorkflowError(formatFailure("cancelled", step.name, completed, err.message), {
        failedStep: step.name,
        completedSteps: completed,
        cause: err,
        name: "AbortError",
      });
    }

    let stepOutput: unknown;
    try {
      const resolvedArgs = resolveArguments(step.write.arguments, rawOutputs, step.name);
      stepOutput = await awaitWithSignal(
        runWrite({
          server: step.write.server,
          tool: step.write.tool,
          arguments: resolvedArgs,
          requestId: step.write.requestId,
        }),
        signal,
        true,
      );
    } catch (error) {
      const cancelled = signal?.aborted === true;
      const reason = error instanceof Error ? error.message : String(error);
      const completed = getCompletedNames();
      throw new WorkflowError(
        formatFailure(cancelled ? "cancelled" : "failed", step.name, completed, reason),
        {
          failedStep: step.name,
          completedSteps: completed,
          cause: error,
          name: cancelled ? "AbortError" : "WorkflowError",
        },
      );
    }

    const errorText = isErrorStepOutput(stepOutput);
    if (errorText !== undefined) {
      const completed = getCompletedNames();
      throw new WorkflowError(formatFailure("failed", step.name, completed, errorText), {
        failedStep: step.name,
        completedSteps: completed,
      });
    }

    completedFlags[step.index] = true;
    let returnedOutput = sanitizeOutputForReturn(stepOutput);
    let stepBytes: number;
    try {
      stepBytes = safeJsonByteLength(returnedOutput, `output of step "${step.name}"`);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      const completed = getCompletedNames();
      throw new WorkflowError(formatFailure("failed", step.name, completed, reason), {
        failedStep: step.name,
        completedSteps: completed,
        cause: error,
      });
    }

    let entryBytes = stepResultEntryBytes(step, stepBytes, completedCount === 0);
    if (
      stepBytes > MAX_WORKFLOW_STEP_OUTPUT_BYTES ||
      totalOutputBytes + entryBytes > MAX_WORKFLOW_OUTPUT_BYTES
    ) {
      returnedOutput = { outputOmitted: true, bytes: stepBytes };
      stepBytes = safeJsonByteLength(returnedOutput, "omitted write output");
      entryBytes = stepResultEntryBytes(step, stepBytes, completedCount === 0);
    }
    if (stepBytes > MAX_WORKFLOW_STEP_OUTPUT_BYTES) {
      const completed = getCompletedNames();
      throw new WorkflowError(
        formatFailure(
          "failed",
          step.name,
          completed,
          `Step output exceeds ${MAX_WORKFLOW_STEP_OUTPUT_BYTES} bytes.`,
        ),
        {
          failedStep: step.name,
          completedSteps: completed,
        },
      );
    }
    if (totalOutputBytes + entryBytes > MAX_WORKFLOW_OUTPUT_BYTES) {
      const completed = getCompletedNames();
      throw new WorkflowError(
        formatFailure(
          "failed",
          step.name,
          completed,
          `Total workflow output exceeds ${MAX_WORKFLOW_OUTPUT_BYTES} bytes.`,
        ),
        {
          failedStep: step.name,
          completedSteps: completed,
        },
      );
    }

    totalOutputBytes += entryBytes;
    completedCount++;
    rawOutputs.set(step.name, stepOutput);
    results[step.index] = { name: step.name, kind: "write", output: returnedOutput };
  };

  const runPlanBlock = (block: readonly ValidatedPlanStep[]): Promise<void> => {
    if (signal?.aborted) {
      const err = abortError(signal);
      const completed = getCompletedNames();
      return Promise.reject(
        new WorkflowError(formatFailure("cancelled", block[0].name, completed, err.message), {
          failedStep: block[0].name,
          completedSteps: completed,
          cause: err,
          name: "AbortError",
        }),
      );
    }

    return new Promise<void>((resolve, reject) => {
      const blockAbort = new AbortController();
      const planSignal = signal ? AbortSignal.any([signal, blockAbort.signal]) : blockAbort.signal;
      const states = Array.from<unknown, "pending" | "running" | "done">(
        { length: block.length },
        () => "pending",
      );
      const inFlight = new Set<number>();
      let doneCount = 0;
      let settled = false;

      const cleanup = () => {
        if (signal) signal.removeEventListener("abort", onOuterAbort);
      };

      const lowestInFlightOrPending = (fallback?: ValidatedPlanStep): ValidatedPlanStep => {
        for (let k = 0; k < block.length; k++) {
          if (inFlight.has(k)) return block[k];
        }
        if (fallback) return fallback;
        for (let k = 0; k < block.length; k++) {
          if (states[k] === "pending") return block[k];
        }
        return block[block.length - 1];
      };

      const failWithError = (step: ValidatedPlanStep, error: unknown) => {
        if (settled) return;
        settled = true;
        const cancelled = signal?.aborted === true;
        const target = cancelled ? lowestInFlightOrPending(step) : step;
        const effectiveError = cancelled ? abortError(signal) : error;
        blockAbort.abort(effectiveError);
        cleanup();
        const completed = getCompletedNames();
        const reason =
          effectiveError instanceof Error ? effectiveError.message : String(effectiveError);
        reject(
          new WorkflowError(
            formatFailure(cancelled ? "cancelled" : "failed", target.name, completed, reason),
            {
              failedStep: target.name,
              completedSteps: completed,
              cause: effectiveError,
              name: cancelled ? "AbortError" : "WorkflowError",
            },
          ),
        );
      };

      const failWithMessage = (step: ValidatedPlanStep, reason: string) => {
        if (settled) return;
        settled = true;
        blockAbort.abort(new Error(reason));
        cleanup();
        const completed = getCompletedNames();
        reject(
          new WorkflowError(formatFailure("failed", step.name, completed, reason), {
            failedStep: step.name,
            completedSteps: completed,
          }),
        );
      };

      const onOuterAbort = () => {
        if (settled) return;
        const target = lowestInFlightOrPending();
        failWithError(target, abortError(signal!));
      };

      if (signal) {
        signal.addEventListener("abort", onOuterAbort, { once: true });
      }

      const isReady = (step: ValidatedPlanStep): boolean => {
        for (const depIndex of step.dependencyIndices) {
          if (!completedFlags[depIndex]) return false;
        }
        return true;
      };

      const dispatch = () => {
        if (settled) return;
        if (signal?.aborted) {
          onOuterAbort();
          return;
        }

        for (let k = 0; k < block.length && inFlight.size < concurrency; k++) {
          if (settled) return;
          if (states[k] !== "pending") continue;
          const step = block[k];
          if (!isReady(step)) continue;

          if (signal?.aborted) {
            onOuterAbort();
            return;
          }

          states[k] = "running";
          inFlight.add(k);

          let promise: Promise<unknown>;
          try {
            const resolvedPlan = resolvePlanInput(step.plan, rawOutputs, step.name);
            promise = Promise.resolve(runPlan(resolvedPlan, planSignal));
          } catch (error) {
            inFlight.delete(k);
            states[k] = "pending";
            failWithError(step, error);
            return;
          }

          if (settled) {
            void promise.catch(() => {});
            return;
          }

          promise.then(
            (stepOutput) => {
              if (settled) return;
              inFlight.delete(k);

              if (signal?.aborted) {
                failWithError(step, abortError(signal));
                return;
              }

              const errorText = isErrorStepOutput(stepOutput);
              if (errorText !== undefined) {
                failWithMessage(step, errorText);
                return;
              }

              const returnedOutput = sanitizeOutputForReturn(stepOutput);
              let stepBytes: number;
              try {
                stepBytes = safeJsonByteLength(returnedOutput, `output of step "${step.name}"`);
              } catch (error) {
                failWithError(step, error);
                return;
              }

              if (stepBytes > MAX_WORKFLOW_STEP_OUTPUT_BYTES) {
                failWithMessage(
                  step,
                  `Step output exceeds ${MAX_WORKFLOW_STEP_OUTPUT_BYTES} bytes.`,
                );
                return;
              }

              const entryBytes = stepResultEntryBytes(step, stepBytes, completedCount === 0);
              if (totalOutputBytes + entryBytes > MAX_WORKFLOW_OUTPUT_BYTES) {
                failWithMessage(
                  step,
                  `Total workflow output exceeds ${MAX_WORKFLOW_OUTPUT_BYTES} bytes.`,
                );
                return;
              }

              totalOutputBytes += entryBytes;
              completedCount++;
              rawOutputs.set(step.name, stepOutput);
              completedFlags[step.index] = true;
              results[step.index] = { name: step.name, kind: "plan", output: returnedOutput };
              states[k] = "done";
              doneCount++;

              if (doneCount === block.length) {
                settled = true;
                cleanup();
                resolve();
                return;
              }

              dispatch();
            },
            (error: unknown) => {
              if (settled) return;
              inFlight.delete(k);
              failWithError(step, error);
            },
          );
        }
      };

      dispatch();
    });
  };

  let cursor = 0;
  while (cursor < steps.length) {
    if (steps[cursor].kind === "write") {
      await runWriteStep(steps[cursor] as ValidatedWriteStep);
      cursor++;
    } else {
      const start = cursor;
      while (cursor < steps.length && steps[cursor].kind === "plan") {
        cursor++;
      }
      await runPlanBlock(steps.slice(start, cursor) as ValidatedPlanStep[]);
    }
  }

  return { steps: results as WorkflowStepResult[] };
}
