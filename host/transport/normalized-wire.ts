/** Internal immutable-byte capture. No caller-supplied wire/text trust flag. */
declare const normalizedJsonBrand: unique symbol;
export type NormalizedJsonWire = { readonly [normalizedJsonBrand]: true };
type Capture = Readonly<{ serialized: string; wire: unknown; byteLength: number }>;
type Entry = {
  readonly capture: Capture;
  readonly serialized: string;
  readonly byteLength: number;
  /** Shallow object keys + payload-free envelope for composed messages (`result`/`data` as null). */
  readonly envelope?: Record<string, unknown>;
  readonly getWire: () => unknown;
};
const captures = new WeakMap<NormalizedJsonWire, Entry>();
function retain(
  serialized: string,
  getWire: () => unknown,
  byteLength = Buffer.byteLength(serialized),
  envelope?: Record<string, unknown>,
): NormalizedJsonWire {
  let parsed = false;
  let cachedWire: unknown;
  const resolveWire = (): unknown => {
    if (!parsed) {
      cachedWire = getWire();
      parsed = true;
    }
    return cachedWire;
  };
  const capture: Capture = Object.freeze({
    serialized,
    byteLength,
    get wire() {
      return resolveWire();
    },
  });
  const token = Object.freeze({}) as NormalizedJsonWire;
  captures.set(token, { capture, serialized, byteLength, envelope, getWire: resolveWire });
  return token;
}
function readEntry(token: NormalizedJsonWire): Entry {
  const entry = captures.get(token);
  if (!entry) throw new Error("Unknown normalized JSON capture.");
  return entry;
}
export function readNormalizedJsonWire(token: NormalizedJsonWire): Capture {
  return readEntry(token).capture;
}
/**
 * Payload-free envelope view for outgoing transport checks (`withoutPayload`), avoiding
 * `JSON.parse` on composed `result` or `data` payloads while preserving every envelope field.
 */
export function readNormalizedJsonEnvelope(token: NormalizedJsonWire): unknown {
  const entry = readEntry(token);
  return entry.envelope ?? entry.getWire();
}
/** Runs the real toJSON boundary once. The captured wire is JSON by construction. */
export function normalizeJsonWire(value: unknown): NormalizedJsonWire {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new Error("JSON value was omitted.");
  return retain(serialized, () => JSON.parse(serialized));
}
/** Preserve toJSON's actual enclosing-field key for transformed typed results. */
export function normalizeJsonField(value: unknown, field: string): NormalizedJsonWire {
  const serialized = JSON.stringify({ [field]: value });
  if (serialized === "{}") throw new Error("JSON result field was omitted.");
  const prefix = `{${JSON.stringify(field)}:`;
  const inner = serialized.slice(prefix.length, -1);
  return retain(inner, () => JSON.parse(inner));
}
/**
 * Whether `candidate` serializes to the exact same plain JSON bytes as `wire` (an existing
 * `JSON.parse` value) without invoking any `toJSON` method, stripping/reordering keys or changing
 * values. Lets typed schema validation reuse the initial capture instead of stringifying twice.
 */
export function samePlainJson(wire: unknown, candidate: unknown): boolean {
  if (wire === null || typeof wire !== "object") return Object.is(wire, candidate);
  if (candidate === null || typeof candidate !== "object") return false;
  if (typeof (candidate as { toJSON?: unknown }).toJSON === "function") return false;
  if (Array.isArray(wire)) {
    if (!Array.isArray(candidate) || wire.length !== candidate.length) return false;
    for (let i = 0; i < wire.length; i++) {
      if (!samePlainJson(wire[i], candidate[i])) return false;
    }
    return true;
  }
  if (Array.isArray(candidate)) return false;
  const wireRecord = wire as Record<string, unknown>;
  const candidateRecord = candidate as Record<string, unknown>;
  const wireKeys = Object.keys(wireRecord);
  const candidateKeys = Object.keys(candidateRecord);
  if (wireKeys.length !== candidateKeys.length) return false;
  for (let i = 0; i < wireKeys.length; i++) {
    const key = wireKeys[i]!;
    if (candidateKeys[i] !== key) return false;
    if (!samePlainJson(wireRecord[key], candidateRecord[key])) return false;
  }
  return true;
}
/** Only a captured JSON value can supply a verbatim child. Metadata normalizes too. */
export function composeJsonWire(
  metadata: Record<string, unknown>,
  field: string,
  child: NormalizedJsonWire,
): NormalizedJsonWire {
  const header = readEntry(normalizeJsonWire(metadata));
  const headerWire = header.getWire();
  if (
    !headerWire ||
    typeof headerWire !== "object" ||
    Array.isArray(headerWire) ||
    Object.hasOwn(headerWire, field)
  )
    throw new Error("Invalid normalized JSON envelope.");
  const headerRecord = headerWire as Record<string, unknown>;
  const content = readEntry(child);
  const separator = header.serialized === "{}" ? "" : ",";
  const suffix = `${separator}${JSON.stringify(field)}:`;
  const serialized = `${header.serialized.slice(0, -1)}${suffix}${content.serialized}}`;
  const envelope =
    field === "result" || field === "data"
      ? { ...headerRecord, [field]: null }
      : field === "params" && content.envelope
        ? { ...headerRecord, [field]: content.envelope }
        : undefined;
  return retain(
    serialized,
    () => ({ ...headerRecord, [field]: content.getWire() }),
    header.byteLength + Buffer.byteLength(suffix) + content.byteLength,
    envelope,
  );
}
/** Add normalized small metadata without walking/re-encoding captured content. */
export function extendJsonWire(
  object: NormalizedJsonWire,
  metadata: Record<string, unknown>,
): NormalizedJsonWire {
  const source = readEntry(object);
  const header = readEntry(normalizeJsonWire(metadata));
  const headerWire = header.getWire();
  const sourceShape = source.envelope ?? source.getWire();
  if (
    !sourceShape ||
    typeof sourceShape !== "object" ||
    Array.isArray(sourceShape) ||
    !headerWire ||
    typeof headerWire !== "object" ||
    Array.isArray(headerWire) ||
    Object.keys(headerWire).some((key) => Object.hasOwn(sourceShape as object, key))
  )
    throw new Error("Invalid normalized JSON extension.");
  if (header.serialized === "{}") return object;
  const headerRecord = headerWire as Record<string, unknown>;
  const separator = source.serialized === "{}" ? "" : ",";
  const serialized = `${source.serialized.slice(0, -1)}${separator}${header.serialized.slice(1)}`;
  const envelope = source.envelope ? { ...source.envelope, ...headerRecord } : undefined;
  return retain(
    serialized,
    () => ({ ...(source.getWire() as Record<string, unknown>), ...headerRecord }),
    source.byteLength + header.byteLength - 2 + separator.length,
    envelope,
  );
}
