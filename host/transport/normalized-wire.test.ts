import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  composeJsonWire,
  extendJsonWire,
  normalizeJsonField,
  normalizeJsonWire,
  readNormalizedJsonEnvelope,
  readNormalizedJsonWire,
  samePlainJson,
  type NormalizedJsonWire,
} from "./normalized-wire";

it("preserves both source and transformed actual toJSON boundaries with schema stripping", () => {
  const source = vi.fn((key: string) => ({ value: "kept", removed: "strip", sourceKey: key }));
  const initial = normalizeJsonWire({ toJSON: source });
  const output = vi.fn((key: string) => ({ key, value: "transformed" }));
  const schema = z
    .object({ value: z.string() })
    .transform((value) => ({ ...value, toJSON: output }));
  const parsed = schema.parse(readNormalizedJsonWire(initial).wire);
  const transformed = normalizeJsonField(parsed, "result");
  const envelope = readNormalizedJsonWire(
    composeJsonWire({ jsonrpc: "2.0", id: "typed" }, "result", transformed),
  );
  expect(envelope.wire).toEqual({
    jsonrpc: "2.0",
    id: "typed",
    result: { key: "result", value: "transformed" },
  });
  expect(JSON.parse(envelope.serialized)).toEqual(envelope.wire);
  expect(source).toHaveBeenCalledExactlyOnceWith("");
  expect(output).toHaveBeenCalledExactlyOnceWith("result");
});

it.each(["", '雪😀\\"\n', "x".repeat(5000)])(
  "composes exact bytes and UTF8 lengths for %s",
  (text) => {
    const payload = normalizeJsonWire({ text });
    const event = extendJsonWire(composeJsonWire({ kind: "snapshot" }, "data", payload), {
      subscriptionId: "sub",
    });
    const capture = readNormalizedJsonWire(
      composeJsonWire({ jsonrpc: "2.0", method: "subscription.event" }, "params", event),
    );
    expect(capture.serialized).toBe(JSON.stringify(capture.wire));
    expect(capture.byteLength).toBe(Buffer.byteLength(capture.serialized));
  },
);

it("rejects forged captures and duplicate metadata rather than trusting caller bytes", () => {
  expect(() => readNormalizedJsonWire({} as NormalizedJsonWire)).toThrow("Unknown normalized");
  expect(() =>
    extendJsonWire(normalizeJsonWire({ id: "original" }), { id: "replacement" }),
  ).toThrow("Invalid normalized");
  expect(() => normalizeJsonField(undefined, "result")).toThrow("omitted");
});

it("captures a private wire copy before later source mutation", () => {
  const source = { nested: { value: "original" } };
  const capture = readNormalizedJsonWire(normalizeJsonWire(source));
  source.nested.value = "changed";
  expect(capture.wire).toEqual({ nested: { value: "original" } });
  expect(JSON.parse(capture.serialized)).toEqual(capture.wire);
});

it("rejects an omitted root at the JSON capture boundary", () => {
  expect(() => normalizeJsonWire({ toJSON: () => undefined })).toThrow("JSON value was omitted.");
});

it("composes RPC and subscription envelopes without parsing the captured payload", () => {
  const payloadText = "payload-".repeat(200);
  const parseSpy = vi.spyOn(JSON, "parse");
  try {
    const data = normalizeJsonWire({ body: payloadText });
    const event = extendJsonWire(composeJsonWire({ kind: "snapshot", revision: 3 }, "data", data), {
      subscriptionId: "sub-1",
    });
    const frame = composeJsonWire(
      { jsonrpc: "2.0", method: "subscription.event" },
      "params",
      event,
    );
    const envelope = readNormalizedJsonEnvelope(frame);
    expect(envelope).toEqual({
      jsonrpc: "2.0",
      method: "subscription.event",
      params: { kind: "snapshot", revision: 3, data: null, subscriptionId: "sub-1" },
    });

    const rpcResult = normalizeJsonField({ body: payloadText }, "result");
    const rpcFrame = composeJsonWire({ jsonrpc: "2.0", id: "req-1" }, "result", rpcResult);
    expect(readNormalizedJsonEnvelope(rpcFrame)).toEqual({
      jsonrpc: "2.0",
      id: "req-1",
      result: null,
    });

    const parsedPayloads = parseSpy.mock.calls.filter(([input]) =>
      String(input).includes(payloadText),
    );
    expect(parsedPayloads).toHaveLength(0);
    expect(readNormalizedJsonWire(rpcFrame).wire).toEqual({
      jsonrpc: "2.0",
      id: "req-1",
      result: { body: payloadText },
    });
  } finally {
    parseSpy.mockRestore();
  }
});

it("samePlainJson reuses captures only for identical plain JSON without toJSON or key changes", () => {
  const wire = JSON.parse(JSON.stringify({ a: 1, b: [true, "x", { c: null }] }));
  expect(samePlainJson(wire, { a: 1, b: [true, "x", { c: null }] })).toBe(true);
  expect(samePlainJson(wire, { b: [true, "x", { c: null }], a: 1 })).toBe(false);
  expect(samePlainJson(wire, { a: 1, b: [true, "x", { c: null }], extra: undefined })).toBe(false);
  expect(samePlainJson(wire, { a: 1, b: [true, "x", { c: null, toJSON: () => ({}) }] })).toBe(
    false,
  );
  expect(samePlainJson(wire, { a: 2, b: [true, "x", { c: null }] })).toBe(false);
});
