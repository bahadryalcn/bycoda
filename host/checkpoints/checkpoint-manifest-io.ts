import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";

// Only the checkpoint's plain data maps are large. Keep native JSON encoding
// (including field order, omitted values and lone surrogates) for every leaf.
const CHUNK = 1024 * 1024;

function* parts(value: unknown, depth = 0): Generator<string> {
  if (typeof value === "string" && value.length > CHUNK) {
    yield '"';
    for (let i = 0; i < value.length;) {
      let end = Math.min(i + CHUNK, value.length);
      // Never turn a surrogate pair into two JSON escape sequences.
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last <= 0xdbff) end++;
      yield JSON.stringify(value.slice(i, end)).slice(1, -1);
      i = end;
    }
    yield '"';
  } else if (depth === 0 && Array.isArray(value)) {
    yield "[";
    for (let i = 0; i < value.length; i++) {
      if (i) yield ",";
      yield* parts(value[i] ?? null, depth + 1);
    }
    yield "]";
  } else if (
    depth < 4 &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { toJSON?: unknown }).toJSON !== "function"
  ) {
    yield "{";
    let first = true;
    for (const [name, field] of Object.entries(value)) {
      if (field === undefined) continue;
      if (!first) yield ",";
      first = false;
      yield JSON.stringify(name);
      yield ":";
      yield* parts(field, depth + 1);
    }
    yield "}";
  } else {
    yield JSON.stringify(value);
  }
}

/** Bound temporary memory on save and feed exactly the same bytes to SHA-256. */
export function* manifestChunks(value: object): Generator<string> {
  let chunk = "";
  for (const part of parts(value)) {
    chunk += part;
    if (chunk.length >= CHUNK) {
      yield chunk;
      chunk = "";
    }
  }
  if (chunk) yield chunk;
}

export async function hashManifest(value: unknown[]): Promise<string> {
  const hash = createHash("sha256");
  for (const chunk of manifestChunks(value)) {
    hash.update(chunk);
    if (chunk.length >= CHUNK) await setImmediate();
  }
  return hash.digest("hex");
}
