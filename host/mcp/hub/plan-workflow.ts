import { executionPlanSchema } from "./execution-plan";

export const MAX_WORKFLOW_STEPS = 10;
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
    steps: {
      type: "array",
      minItems: 1,
      maxItems: MAX_WORKFLOW_STEPS,
      description:
        "Bounded sequential workflow steps. Each step runs either a read-only mcp.execute plan or a write tool call. Use {$from: 'priorStep.path'} inside arguments to reference earlier step outputs.",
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
  name: string;
  kind: "plan";
  plan: Record<string, unknown>;
};

type ValidatedWriteStep = {
  name: string;
  kind: "write";
  write: WorkflowWriteInput;
};

type ValidatedStep = ValidatedPlanStep | ValidatedWriteStep;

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
    depth: number;
    budget: ValidationBudget;
  },
): void {
  const { context, allowRefs, stepName, priorSteps, allStepNames, depth, budget } = options;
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
    parseFromRef(value.$from, stepName!, priorSteps!, allStepNames!);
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

function validateWorkflowInput(input: unknown): ValidatedStep[] {
  if (!isPlainObject(input)) throw new Error("Invalid workflow: expected an object with steps.");
  const rootKeys = ownKeysChecked(input, "workflow");
  if (rootKeys.some((key) => key !== "steps"))
    throw new Error('Invalid workflow: only the "steps" property is allowed.');
  if (
    !Array.isArray(input.steps) ||
    input.steps.length < 1 ||
    input.steps.length > MAX_WORKFLOW_STEPS
  )
    throw new Error(`Invalid workflow: steps must contain 1 to ${MAX_WORKFLOW_STEPS} items.`);

  // Quick structural pre-scan for step names (and duplicate/dangerous name detection) before ref validation.
  const allStepNames = new Set<string>();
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
      if (
        !Array.isArray(plan.sources) ||
        plan.sources.length < 1 ||
        plan.sources.length > maxPlanSources
      )
        throw new Error(`Step "${name}" plan.sources must contain 1 to ${maxPlanSources} sources.`);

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

      validated.push({ name, kind: "plan", plan });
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
        name,
        kind: "write",
        write: { server, tool, arguments: args, requestId },
      });
    }

    priorSteps.add(name);
  }

  if (safeJsonByteLength(input, "workflow") > MAX_WORKFLOW_INPUT_BYTES)
    throw new Error(`Workflow input exceeds ${MAX_WORKFLOW_INPUT_BYTES} bytes.`);

  return validated;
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
  const sources = (plan.sources as Record<string, unknown>[]).map((source) => ({
    ...source,
    arguments: resolveArguments(source.arguments as Record<string, unknown>, outputs, stepName),
  }));
  return { ...plan, sources };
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

export async function executeWorkflow(
  input: unknown,
  runPlan: (input: unknown) => Promise<unknown>,
  runWrite: (input: WorkflowWriteInput) => Promise<unknown>,
  signal?: AbortSignal,
): Promise<WorkflowResult> {
  if (signal?.aborted) throw abortError(signal);

  const steps = validateWorkflowInput(input);
  const rawOutputs = new Map<string, unknown>();
  const completedNames: string[] = [];
  const results: WorkflowStepResult[] = [];
  let totalOutputBytes = 2;

  for (const step of steps) {
    if (signal?.aborted) {
      const err = abortError(signal);
      throw new WorkflowError(formatFailure("cancelled", step.name, completedNames, err.message), {
        failedStep: step.name,
        completedSteps: completedNames,
        cause: err,
        name: "AbortError",
      });
    }

    let stepOutput: unknown;
    try {
      if (step.kind === "plan") {
        const resolvedPlan = resolvePlanInput(step.plan, rawOutputs, step.name);
        stepOutput = await awaitWithSignal(runPlan(resolvedPlan), signal);
      } else {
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
      }
    } catch (error) {
      const cancelled = signal?.aborted === true;
      const reason = error instanceof Error ? error.message : String(error);
      throw new WorkflowError(
        formatFailure(cancelled ? "cancelled" : "failed", step.name, completedNames, reason),
        {
          failedStep: step.name,
          completedSteps: completedNames,
          cause: error,
          name: cancelled ? "AbortError" : "WorkflowError",
        },
      );
    }

    const errorText = isErrorStepOutput(stepOutput);
    if (errorText !== undefined) {
      throw new WorkflowError(formatFailure("failed", step.name, completedNames, errorText), {
        failedStep: step.name,
        completedSteps: completedNames,
      });
    }

    if (step.kind === "write") completedNames.push(step.name);
    let returnedOutput = sanitizeOutputForReturn(stepOutput);
    let stepBytes = safeJsonByteLength(returnedOutput, `output of step "${step.name}"`);
    if (
      step.kind === "write" &&
      (stepBytes > MAX_WORKFLOW_STEP_OUTPUT_BYTES ||
        totalOutputBytes + stepBytes + step.name.length + 32 > MAX_WORKFLOW_OUTPUT_BYTES)
    ) {
      returnedOutput = { outputOmitted: true, bytes: stepBytes };
      stepBytes = safeJsonByteLength(returnedOutput, "omitted write output");
    }
    if (stepBytes > MAX_WORKFLOW_STEP_OUTPUT_BYTES) {
      throw new WorkflowError(
        formatFailure(
          "failed",
          step.name,
          completedNames,
          `Step output exceeds ${MAX_WORKFLOW_STEP_OUTPUT_BYTES} bytes.`,
        ),
        {
          failedStep: step.name,
          completedSteps: completedNames,
        },
      );
    }
    totalOutputBytes += stepBytes + step.name.length + 32;
    if (totalOutputBytes > MAX_WORKFLOW_OUTPUT_BYTES) {
      throw new WorkflowError(
        formatFailure(
          "failed",
          step.name,
          completedNames,
          `Total workflow output exceeds ${MAX_WORKFLOW_OUTPUT_BYTES} bytes.`,
        ),
        {
          failedStep: step.name,
          completedSteps: completedNames,
        },
      );
    }

    rawOutputs.set(step.name, stepOutput);
    if (step.kind === "plan") completedNames.push(step.name);
    results.push({ name: step.name, kind: step.kind, output: returnedOutput });
  }

  return { steps: results };
}
