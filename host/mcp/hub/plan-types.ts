import { formatSchemaAsTypeScript } from "../../conversation/tool-schema-signature";
import { JOIN_SLOTS, type JoinKind } from "./plan-join";

export type PlanSchemas = { inputSchema?: unknown; outputSchema?: unknown };

type RowSchema = { type?: unknown; properties?: object; oneOf?: unknown; anyOf?: unknown };

/** The object shapes of a row. A list of `success | error` entries has two; other rows have one. */
function rowShapes(items: RowSchema | undefined): RowSchema[] | undefined {
  const options = items?.type === "object" ? [items] : (items?.oneOf ?? items?.anyOf);
  return Array.isArray(options) &&
    options.length &&
    options.every((option: RowSchema | null) => option?.type === "object")
    ? options
    : undefined;
}

export function singleRowArray(schema: unknown, field?: string) {
  if (
    !schema ||
    typeof schema !== "object" ||
    !("properties" in schema) ||
    !schema.properties ||
    typeof schema.properties !== "object"
  )
    return undefined;
  const key = field?.split(".")[0];
  if (key && Object.hasOwn(schema.properties, key)) return undefined;
  const paths = Object.entries(schema.properties).filter(([, value]) => value?.type === "array");
  if (paths.length !== 1) return undefined;
  const [name, array] = paths[0];
  const shapes = rowShapes(array.items);
  if (
    !/^[\w-]{1,64}$/.test(name) ||
    ["__proto__", "constructor", "prototype"].includes(name) ||
    !shapes ||
    (key && !shapes.some(({ properties }) => Object.hasOwn(properties ?? {}, key)))
  )
    return undefined;
  return name;
}

export function arrayPathHint(schema: unknown) {
  const path = singleRowArray(schema);
  return path
    ? ' To process the nested rows, set sources[0].path to "' +
        path +
        '" (outer path for direct external calls).'
    : "";
}

function render(schema: unknown) {
  if (!schema) return "unknown";
  const type = formatSchemaAsTypeScript(schema);
  return type.length <= 4096 ? type : "unknown";
}

function groupKeyType(schema: unknown, path: string | undefined, countBy: string) {
  const scalar = "string | number | boolean | null";
  function property(node: unknown, name: string): unknown {
    if (!node || typeof node !== "object" || !("properties" in node)) return;
    const properties = node.properties;
    if (properties && typeof properties === "object" && Object.hasOwn(properties, name))
      return (properties as Record<string, unknown>)[name];
  }
  for (const name of path?.split(".") ?? []) schema = property(schema, name);
  if (schema && typeof schema === "object" && "items" in schema) schema = schema.items;
  for (const name of countBy.split(".")) schema = property(schema, name);
  if (!schema || typeof schema !== "object" || !("type" in schema)) return scalar;
  switch (schema.type) {
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "string":
      return "string";
    default:
      return scalar;
  }
}

export function stateType(initial: Record<string, unknown>) {
  return (
    "{" +
    Object.entries(initial)
      .map(([name, v]) => JSON.stringify(name) + ":" + typeof v)
      .join(";") +
    "}"
  );
}

function slotPrefix(slot: string) {
  return slot[0].toUpperCase() + slot.slice(1);
}

/** Shared by discovery and preflight, including the selected path on each side of a join. */
export function planTypes(
  sources: {
    schemas: PlanSchemas | void;
    path?: string;
    countBy?: string;
    countTrue?: string;
    format?: string;
    state?: string;
  }[],
  joinKind: JoinKind = "inner",
) {
  if (sources.length > JOIN_SLOTS.length) {
    throw new Error(`Plans support up to ${JOIN_SLOTS.length} sources.`);
  }
  const declarations = sources.map(
    ({ schemas, path, countBy, countTrue, format, state }, index) => {
      const prefix = sources.length === 1 ? "" : slotPrefix(JOIN_SLOTS[index]);
      const output = render(schemas?.outputSchema);
      const selected =
        output === "unknown"
          ? "unknown"
          : (path?.split(".") ?? []).reduce(
              (type, key) => "NonNullable<" + type + ">[" + JSON.stringify(key) + "]",
              prefix + "Output",
            );
      return [
        "type " + prefix + "Input = " + render(schemas?.inputSchema) + ";",
        "type " + prefix + "Output = " + output + ";",
        "type " +
          prefix +
          "Selected = " +
          (selected === "unknown" ? "unknown" : "NonNullable<" + selected + ">") +
          ";",
        format === "media" && !countBy
          ? "type " +
            prefix +
            "Row = {index:number;inline:boolean;mimeType:string;bytes:number;text?:string;analysisError?:string} & ({type:'image';width:number;height:number}|{type:'audio';sampleRate:number;channels:number;durationMs?:number;levels?:{peak:number;rms:number;rmsByWindow:number[]}}|{type:'document';pages?:number;durationMs?:never}|{type:'video';width?:number;height?:number;durationMs?:number});"
          : state
            ? "type " + prefix + "Row = " + state + ";"
            : countBy
              ? "type " +
                prefix +
                "Row = {key:" +
                groupKeyType(schemas?.outputSchema, path, countBy) +
                ";count:number" +
                (countTrue ? ";trueCount:number" : "") +
                "};"
              : format === "text"
                ? "type " + prefix + "Row = {text:string};"
                : format === "values"
                  ? "type " + prefix + "Row = {value:string|number|boolean|null};"
                  : "type " +
                    prefix +
                    "Row = " +
                    prefix +
                    "Selected extends readonly (infer T)[] ? T : " +
                    prefix +
                    "Selected;",
      ].join("\n");
    },
  );
  if (sources.length >= 2) {
    const fields = sources.map((_, index) => {
      const slot = JOIN_SLOTS[index];
      const nullable = joinKind === "full" || (joinKind === "left" && index > 0);
      return slot + ":" + slotPrefix(slot) + "Row" + (nullable ? "|null" : "");
    });
    declarations.push("type Row = {" + fields.join(";") + "};");
  }
  return declarations.join("\n");
}
