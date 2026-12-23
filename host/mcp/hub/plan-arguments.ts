const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

const MAX_DEPTH = 32;

function kind(value: unknown) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

/** Rejects JSON nested deeper than the schema checks and canonical serialization allow. */
export function assertDepth(value: unknown, depth = 0): void {
  if (depth > MAX_DEPTH) throw new Error(`Arguments nest deeper than ${MAX_DEPTH} levels.`);
  if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key === "__proto__" || key === "constructor" || key === "prototype")
        throw new Error("MCP program call arguments contain a reserved key.");
      assertDepth(item, depth + 1);
    }
  }
}

/** JSON with object keys in code-point order, so equal arguments serialize identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  return (
    "{" +
    Object.keys(value)
      .sort()
      .map(
        (key) => JSON.stringify(key) + ":" + canonicalJson((value as Record<string, unknown>)[key]),
      )
      .join(",") +
    "}"
  );
}

/**
 * Checks call arguments against the type, enum, const, required, properties,
 * additionalProperties and items keywords of a tool's input schema. The upstream server
 * still validates everything else. Messages name the path, never the value.
 */
export function checkArguments(schema: unknown, value: unknown, path = "arguments"): void {
  if (!isRecord(schema)) return;
  const actual = kind(value);
  const types =
    typeof schema.type === "string"
      ? [schema.type]
      : Array.isArray(schema.type)
        ? schema.type.filter((t): t is string => typeof t === "string")
        : [];
  if (types.length && !types.some((t) => t === actual || (t === "number" && actual === "integer")))
    throw new Error(`MCP program call: ${path} must be ${types.join(" or ")}.`);
  const same = (option: unknown) => JSON.stringify(option) === JSON.stringify(value);
  if (Array.isArray(schema.enum) && !schema.enum.some(same))
    throw new Error(`MCP program call: ${path} is not an allowed value.`);
  if ("const" in schema && !same(schema.const))
    throw new Error(`MCP program call: ${path} is not the allowed value.`);
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required))
      for (const key of schema.required)
        if (typeof key === "string" && !Object.hasOwn(value, key))
          throw new Error(`MCP program call: ${path}.${key.slice(0, 64)} is required.`);
    for (const [key, item] of Object.entries(value)) {
      if (Object.hasOwn(properties, key))
        checkArguments(properties[key], item, `${path}.${key.slice(0, 64)}`);
      else if (schema.additionalProperties === false)
        throw new Error(`MCP program call: ${path}.${key.slice(0, 64)} is not accepted.`);
      else checkArguments(schema.additionalProperties, item, `${path}.${key.slice(0, 64)}`);
    }
  } else if (Array.isArray(value) && isRecord(schema.items))
    value.forEach((item, i) => checkArguments(schema.items, item, `${path}.${i}`));
}

/**
 * What a caller needs to correct a refused read: the arguments the tool declares, and the given
 * ones it does not. Names only, because an error reply is not marked as untrusted text.
 */
export function argumentHint(schema: unknown, given: Record<string, unknown>): string {
  if (!isRecord(schema) || !isRecord(schema.properties)) return "";
  const { properties } = schema;
  const isName = (name: string) => /^\w{1,40}$/.test(name);
  const known = Object.keys(properties).filter(isName);
  if (!known.length) return "";
  const typeOf = (property: unknown) => {
    const type = isRecord(property) ? property.type : undefined;
    return typeof type === "string" && /^[a-z]{1,10}$/.test(type) ? `:${type}` : "";
  };
  const required = Array.isArray(schema.required) ? schema.required : [];
  const unknown = Object.keys(given).filter(
    (name) => !Object.hasOwn(properties, name) && isName(name),
  );
  const fields = known
    .slice(0, 20)
    .map((name) => name + (required.includes(name) ? "" : "?") + typeOf(properties[name]));
  return [
    ...(unknown.length ? [`Unknown arguments: ${unknown.slice(0, 8).join(", ")}.`] : []),
    `The tool takes {${fields.join(", ")}}.`,
  ].join(" ");
}
