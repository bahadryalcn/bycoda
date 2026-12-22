import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { elapsedSince, monotonicNow } from "../../../src/shared/lib/time/timestamps";
import { readStateFile, writeFileAtomic } from "../../storage/atomic-write";
import { inferOutputSchema } from "./plan-inference";

const MAX_ENTRIES = 500;
const MAX_FILE_BYTES = 1024 * 1024;
const SAVE_DELAY_MS = 1_000;
/** Parsing a longer text reply a second time would cost more than the hint is worth. */
const MAX_TEXT_CHARS = 1024 * 1024;
const REFRESH_MS = 60_000;
/** Deep enough for a value inside a property of a row inside a list wrapper, as Notion returns it. */
export const OBSERVED_DEPTH = 8;
const FIELD_NAME = /^[A-Za-z_$][\w$-]{0,39}$/;

type Schema = Record<string, unknown>;
const isRecord = (value: unknown): value is Schema =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** A map keyed by data, such as `{"ada@example.com": 3}`, must not turn its keys into field names. */
function withoutDataKeys(schema: unknown): Schema {
  if (!isRecord(schema)) return {};
  const next: Schema = { ...schema };
  if (isRecord(schema.properties)) {
    const entries = Object.entries(schema.properties);
    if (entries.some(([name]) => !FIELD_NAME.test(name)))
      return { type: "object", additionalProperties: true };
    next.properties = Object.fromEntries(
      entries.map(([name, value]) => [name, withoutDataKeys(value)]),
    );
  }
  if (schema.items !== undefined) next.items = withoutDataKeys(schema.items);
  if (Array.isArray(schema.anyOf)) next.anyOf = schema.anyOf.map(withoutDataKeys);
  return next;
}

/** An empty list says nothing about its rows, so it must not replace an earlier useful shape. */
function hasEmptyList(schema: Schema) {
  const empty = (value: unknown) =>
    isRecord(value) && value.type === "array" && value.items === undefined;
  return (
    empty(schema) || (isRecord(schema.properties) && Object.values(schema.properties).some(empty))
  );
}

function replyValue(reply: Schema): unknown {
  if (isRecord(reply.structuredContent)) return reply.structuredContent;
  const content = Array.isArray(reply.content) ? reply.content : [];
  const [part] = content;
  if (content.length !== 1 || !isRecord(part) || typeof part.text !== "string") return undefined;
  if (part.text.length > MAX_TEXT_CHARS || !/^\s*[[{]/.test(part.text)) return undefined;
  try {
    return JSON.parse(part.text);
  } catch {
    return undefined;
  }
}

const parseEntries = (text: string) => {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value) || value.version !== 1 || !Array.isArray(value.entries))
    throw new Error("Invalid observed outputs.");
  return value.entries.filter(
    (entry): entry is [string, Schema] =>
      Array.isArray(entry) && typeof entry[0] === "string" && isRecord(entry[1]),
  );
};

const connectionId = (connection: string) =>
  createHash("sha256").update(connection).digest("hex").slice(0, 32);
const keyOf = (connection: string, tool: string) => `${connectionId(connection)}/${tool}`;

/**
 * Field names and types of recent replies, for tools that declare no output schema. It keeps no
 * values. The shape is a hint for the model and never validates a query. With a `file` the shapes
 * survive a Host restart; an unreadable file only costs the hint.
 */
export class ObservedOutputs {
  private readonly entries = new Map<string, { schema: Schema; at: number; weak: boolean }>();
  private loading: Promise<void> | undefined;
  private saving: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly file?: string) {}

  /** Reads the saved shapes once. Await it before `get` or `has`. */
  ready() {
    this.loading ??= this.load();
    return this.loading;
  }

  private async load() {
    if (!this.file) return;
    try {
      const saved = await readStateFile(this.file, parseEntries, { quarantine: false });
      for (const [key, schema] of (saved.value ?? []).slice(-MAX_ENTRIES))
        // A loaded shape is due for a refresh, so the next reply replaces it.
        if (!this.entries.has(key)) this.entries.set(key, { schema, at: -Infinity, weak: false });
    } catch {
      // Unreadable hints are learned again.
    }
  }

  private save() {
    const file = this.file;
    if (!file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.saving = this.saving.then(async () => {
        await this.ready();
        const kept: [string, Schema][] = [];
        let bytes = 0;
        for (const [key, { schema, weak }] of [...this.entries].reverse()) {
          bytes += JSON.stringify([key, schema]).length;
          if (bytes > MAX_FILE_BYTES) break;
          if (!weak) kept.unshift([key, schema]);
        }
        // Creates only the last folder: a removed data folder must not come back.
        await mkdir(dirname(file)).catch(() => {});
        await writeFileAtomic(file, JSON.stringify({ version: 1, entries: kept })).catch(() => {});
      });
    }, SAVE_DELAY_MS);
    this.timer.unref();
  }

  /** `connection` must identify the server together with the account and project it is used with. */
  observe(connection: string, tool: string, reply: Schema) {
    const key = keyOf(connection, tool);
    const known = this.entries.get(key);
    if (known && !known.weak && elapsedSince(known.at) < REFRESH_MS) return;
    const inferred = inferOutputSchema(replyValue(reply), OBSERVED_DEPTH);
    if (!inferred || (inferred.type !== "object" && inferred.type !== "array")) return;
    const schema = withoutDataKeys(inferred);
    const weak = hasEmptyList(schema);
    if (known && weak) return;
    this.entries.delete(key);
    this.entries.set(key, { schema, at: monotonicNow(), weak });
    if (this.entries.size > MAX_ENTRIES) this.entries.delete(this.entries.keys().next().value!);
    // An unchanged shape is not worth a write.
    if (!weak && JSON.stringify(known?.schema) !== JSON.stringify(schema)) this.save();
  }

  get(connection: string, tool: string): Schema | undefined {
    const known = this.entries.get(keyOf(connection, tool));
    return known?.weak ? undefined : known?.schema;
  }

  /** Whether any tool of this connection was read before. */
  has(connection: string) {
    const prefix = connectionId(connection) + "/";
    return [...this.entries].some(([key, { weak }]) => !weak && key.startsWith(prefix));
  }
}
