const MAX_DEPTH = 5;
const MAX_FIELDS = 32;
const MAX_ARRAY_ITEMS = 32;
const MAX_WORK = 1024;
const MAX_KEY_LENGTH = 120;
const MAX_SCHEMA_BYTES = 16 * 1024;

const PRIMITIVE_ORDER = ["string", "number", "boolean", "null"] as const;
type PrimitiveKind = (typeof PRIMITIVE_ORDER)[number];

const FORBIDDEN_KEYS = new Set(["__proto__", "prototype", "constructor"]);
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;

type ObjectNode = {
  fields: Map<string, TypeNode>;
  required: Set<string>;
  truncated: boolean;
};

type ArrayNode = {
  /** Undefined means only empty arrays were observed so far. */
  items?: TypeNode;
};

type TypeNode = {
  unknown: boolean;
  primitives: Set<PrimitiveKind>;
  array?: ArrayNode;
  object?: ObjectNode;
};

type InferState = {
  maxDepth: number;
  ancestors: Set<object>;
  work: number;
  workExhausted: boolean;
};

const unknownType = (): TypeNode => ({ unknown: true, primitives: new Set() });

const primitiveType = (kind: PrimitiveKind): TypeNode => ({
  unknown: false,
  primitives: new Set([kind]),
});

const arrayType = (items?: TypeNode): TypeNode => ({
  unknown: false,
  primitives: new Set(),
  array: { items },
});

const objectType = (
  fields: Map<string, TypeNode>,
  required: Set<string>,
  truncated: boolean,
): TypeNode => ({
  unknown: false,
  primitives: new Set(),
  object: { fields, required, truncated },
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeKey(key: string): boolean {
  return (
    key.length > 0 &&
    key.length <= MAX_KEY_LENGTH &&
    Buffer.byteLength(key) <= MAX_KEY_LENGTH * 2 &&
    !CONTROL_OR_FORMAT.test(key)
  );
}

function takeWork(state: InferState): boolean {
  if (state.work >= MAX_WORK) {
    state.workExhausted = true;
    return false;
  }
  state.work++;
  return true;
}

function mergeArrays(left: ArrayNode, right: ArrayNode): ArrayNode {
  if (!left.items) return right;
  if (!right.items) return left;
  return { items: mergeTypes(left.items, right.items) };
}

function mergeObjects(left: ObjectNode, right: ObjectNode): ObjectNode {
  const fields = new Map(left.fields);
  const required = new Set<string>();
  for (const key of left.required) {
    if (right.required.has(key)) required.add(key);
  }
  let truncated = left.truncated || right.truncated;
  for (const [key, value] of right.fields) {
    const existing = fields.get(key);
    if (existing) {
      fields.set(key, mergeTypes(existing, value));
    } else if (fields.size < MAX_FIELDS) {
      fields.set(key, value);
    } else {
      truncated = true;
    }
  }
  return { fields, required, truncated };
}

function mergeTypes(left: TypeNode, right: TypeNode): TypeNode {
  if (left.unknown || right.unknown) return unknownType();
  const primitives = new Set<PrimitiveKind>(left.primitives);
  for (const kind of right.primitives) primitives.add(kind);
  const array =
    left.array && right.array ? mergeArrays(left.array, right.array) : (left.array ?? right.array);
  const object =
    left.object && right.object
      ? mergeObjects(left.object, right.object)
      : (left.object ?? right.object);
  return { unknown: false, primitives, array, object };
}

function inferNode(value: unknown, depth: number, state: InferState): TypeNode | undefined {
  if (value === null) return primitiveType("null");
  if (typeof value === "string") return primitiveType("string");
  if (typeof value === "boolean") return primitiveType("boolean");
  if (typeof value === "number")
    return Number.isFinite(value) ? primitiveType("number") : unknownType();
  if (typeof value !== "object") return unknownType();

  if (state.ancestors.has(value)) return undefined;

  const isArr = Array.isArray(value);
  if (!isArr && !isPlainObject(value)) return unknownType();

  if (depth >= state.maxDepth) {
    return isArr ? arrayType(unknownType()) : objectType(new Map(), new Set(), true);
  }
  if (!takeWork(state)) {
    return isArr ? arrayType(unknownType()) : objectType(new Map(), new Set(), true);
  }

  state.ancestors.add(value);
  try {
    if (isArr) {
      const limit = Math.min(value.length, MAX_ARRAY_ITEMS);
      let merged: TypeNode | undefined;
      for (let i = 0; i < limit; i++) {
        if (!takeWork(state)) {
          if (!merged) merged = unknownType();
          break;
        }
        const desc = Object.getOwnPropertyDescriptor(value, i);
        const itemValue = desc && "value" in desc ? desc.value : undefined;
        const wasExhausted = state.workExhausted;
        const item = inferNode(itemValue, depth + 1, state);
        if (!item) return undefined;
        if (state.workExhausted && !wasExhausted && merged) {
          // Do not merge a work-truncated element that could falsely drop required fields.
          break;
        }
        merged = merged ? mergeTypes(merged, item) : item;
        if (state.workExhausted) break;
      }
      return arrayType(merged);
    }

    const fields = new Map<string, TypeNode>();
    const required = new Set<string>();
    let truncated = false;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (!takeWork(state)) {
        truncated = true;
        break;
      }
      if (FORBIDDEN_KEYS.has(key)) continue;
      if (!isSafeKey(key)) {
        truncated = true;
        continue;
      }
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (!desc || !("value" in desc)) {
        truncated = true;
        continue;
      }
      if (desc.value === undefined) continue;
      if (fields.size >= MAX_FIELDS) {
        truncated = true;
        break;
      }
      const child = inferNode(desc.value, depth + 1, state);
      if (!child) return undefined;
      fields.set(key, child);
      required.add(key);
    }
    return objectType(fields, required, truncated);
  } finally {
    state.ancestors.delete(value);
  }
}

function emitObject(node: ObjectNode, depth: number, maxDepth: number): Record<string, unknown> {
  if (depth >= maxDepth || node.fields.size === 0) return { type: "object" };
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, fieldNode] of node.fields) {
    Object.defineProperty(properties, key, {
      value: emitType(fieldNode, depth + 1, maxDepth),
      enumerable: true,
      writable: true,
      configurable: true,
    });
    if (node.required.has(key)) required.push(key);
  }
  return {
    type: "object",
    properties,
    ...(required.length ? { required } : {}),
    ...(node.truncated ? { additionalProperties: true } : {}),
  };
}

function emitArray(node: ArrayNode, depth: number, maxDepth: number): Record<string, unknown> {
  if (depth >= maxDepth || !node.items || node.items.unknown) return { type: "array" };
  return { type: "array", items: emitType(node.items, depth + 1, maxDepth) };
}

function emitType(node: TypeNode, depth: number, maxDepth: number): Record<string, unknown> {
  if (node.unknown) return {};
  const primitives = PRIMITIVE_ORDER.filter((kind) => node.primitives.has(kind));
  const hasArray = !!node.array;
  const hasObject = !!node.object;

  if (!hasArray && !hasObject) {
    if (primitives.length === 0) return {};
    return { type: primitives.length === 1 ? primitives[0] : primitives };
  }
  if (primitives.length === 0 && hasArray !== hasObject) {
    return hasArray
      ? emitArray(node.array!, depth, maxDepth)
      : emitObject(node.object!, depth, maxDepth);
  }

  const branches: Record<string, unknown>[] = [];
  for (const kind of primitives) {
    if (kind !== "null") branches.push({ type: kind });
  }
  if (node.array) branches.push(emitArray(node.array, depth, maxDepth));
  if (node.object) branches.push(emitObject(node.object, depth, maxDepth));
  if (node.primitives.has("null")) branches.push({ type: "null" });
  return { anyOf: branches };
}

/**
 * Infers a bounded structural JSON Schema from an untrusted JSON sample.
 * Never emits sample literals/values, excludes prototype keys, rejects cycles,
 * and bounds depth, object fields, array inspection, work, and output size.
 */
export function inferOutputSchema(
  value: unknown,
  maxDepth = MAX_DEPTH,
): Record<string, unknown> | undefined {
  const state: InferState = { maxDepth, ancestors: new Set(), work: 0, workExhausted: false };
  let node: TypeNode | undefined;
  try {
    node = inferNode(value, 0, state);
  } catch {
    return undefined;
  }
  if (!node || node.unknown) return undefined;

  for (let depthLimit = maxDepth; depthLimit >= 0; depthLimit--) {
    const schema = emitType(node, 0, depthLimit);
    if (Buffer.byteLength(JSON.stringify(schema)) <= MAX_SCHEMA_BYTES) return schema;
  }
  return undefined;
}
