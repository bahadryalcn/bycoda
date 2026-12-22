import { expect, it, vi } from "vitest";
import { PassThrough, Writable } from "node:stream";
import { runMcpProxy } from "./mcp-proxy";

const env = { BYCODA_MCP_TOKEN: "test-only", BYCODA_MCP_ENDPOINT: "http://127.0.0.1:1234" };
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));
const gate = () => {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
};
const call = (id: number, action = "conversation:sessions.list") =>
  JSON.stringify({
    jsonrpc: "2.0",
    id,
    method: "tools/call",
    params: { name: "conversation_tools_call", arguments: { id: action, input: {} } },
  }) + "\n";

it("forwards cancellation past a saturated read queue and bounded look-ahead", async () => {
  const held = gate(),
    input = new PassThrough();
  const started: (number | string)[] = [];
  const output = new Writable({
    write(_chunk, _encoding, done) {
      done();
    },
  });
  const fetcher = vi.fn(async (_url, options) => {
    const message = JSON.parse(String(options?.body));
    started.push(message.id ?? message.method);
    if (message.id !== undefined) await held.promise;
    return message.id === undefined
      ? new Response(null, { status: 202 })
      : Response.json({ id: message.id, result: {} });
  }) as unknown as typeof fetch;
  const running = runMcpProxy("conversation", input, output, env, fetcher);
  input.end(
    Array.from({ length: 33 }, (_, index) => call(index + 1)).join("") +
      JSON.stringify({ method: "notifications/cancelled", params: { requestId: 1 } }) +
      "\n",
  );
  try {
    for (let index = 0; index < 8; index++) await turn();
    expect(started.filter((id) => typeof id === "number")).toHaveLength(4);
    expect(started).toContain("notifications/cancelled");
  } finally {
    held.release();
    await running;
  }
  expect(started.filter((id) => typeof id === "number")).toHaveLength(33);
});
function sink() {
  const messages: { id: number; error?: unknown }[] = [];
  return {
    messages,
    output: new Writable({
      write(chunk, _encoding, done) {
        messages.push(JSON.parse(String(chunk)));
        done();
      },
    }),
  };
}

it("admits an independent read and cancellation while a slow read is still running", async () => {
  const first = gate(),
    input = new PassThrough(),
    result = sink();
  const started: (number | string)[] = [];
  const fetcher = vi.fn(async (_url, options) => {
    const message = JSON.parse(String(options?.body));
    started.push(message.id ?? message.method);
    if (message.id === 1) await first.promise;
    return message.id === undefined
      ? new Response(null, { status: 202 })
      : Response.json({ id: message.id, result: {} });
  }) as unknown as typeof fetch;
  const running = runMcpProxy("conversation", input, result.output, env, fetcher);
  input.write(call(1));
  await turn();
  input.end(
    call(2) +
      JSON.stringify({ method: "notifications/cancelled", params: { requestId: 1 } }) +
      "\n",
  );
  try {
    await turn();
    expect(started).toContain(2);
    expect(started).toContain("notifications/cancelled");
    expect(result.messages.map((message) => message.id)).toEqual([2]);
  } finally {
    first.release();
    await running;
  }
  expect(result.messages.map((message) => message.id).sort()).toEqual([1, 2]);
});

it("keeps initialization and unknown mutations as barriers for later reads", async () => {
  const initialize = gate(),
    mutation = gate(),
    input = new PassThrough(),
    result = sink();
  const started: number[] = [];
  const fetcher = vi.fn(async (_url, options) => {
    const message = JSON.parse(String(options?.body));
    started.push(message.id);
    if (message.id === 1) await initialize.promise;
    if (message.id === 3) await mutation.promise;
    return Response.json({ id: message.id, result: {} });
  }) as unknown as typeof fetch;
  const running = runMcpProxy("conversation", input, result.output, env, fetcher);
  input.end(
    JSON.stringify({ id: 1, method: "initialize" }) +
      "\n" +
      call(2) +
      call(3, "unknown_mutation") +
      call(4),
  );
  try {
    await turn();
    expect(started).toEqual([1]);
    initialize.release();
    await turn();
    expect(started).toEqual([1, 2, 3]);
    mutation.release();
    await running;
    expect(started).toEqual([1, 2, 3, 4]);
  } finally {
    initialize.release();
    mutation.release();
    await running;
  }
});

it("bounds admission while stdout is backpressured and drains every queued response at EOF", async () => {
  const blocked = gate(),
    input = new PassThrough();
  const ids: number[] = [];
  let writes = 0;
  const output = new Writable({
    write(chunk, _encoding, done) {
      ids.push(JSON.parse(String(chunk)).id);
      if (writes++ === 0) void blocked.promise.then(() => done());
      else done();
    },
  });
  const fetcher = vi.fn(async (_url, options) =>
    Response.json({ id: JSON.parse(String(options?.body)).id, result: {} }),
  ) as unknown as typeof fetch;
  const running = runMcpProxy("conversation", input, output, env, fetcher);
  input.end(Array.from({ length: 100 }, (_, index) => call(index)).join(""));
  try {
    await turn();
    expect(fetcher.mock.calls.length).toBeLessThanOrEqual(4);
    blocked.release();
    await running;
    expect(new Set(ids).size).toBe(100);
  } finally {
    blocked.release();
    await running;
  }
});

it("overlaps ByFuse read plans but keeps a plain call as a barrier", async () => {
  const held = gate(),
    input = new PassThrough(),
    result = sink();
  const started: number[] = [];
  const fetcher = vi.fn(async (_url, options) => {
    const { id } = JSON.parse(String(options?.body));
    started.push(id);
    if (id <= 3) await held.promise;
    return Response.json({ id, result: {} });
  }) as unknown as typeof fetch;
  const running = runMcpProxy("byfuse", input, result.output, env, fetcher);
  const byfuse = (id: number, args: unknown) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "byfuse", arguments: args },
    }) + "\n";
  input.end(
    byfuse(1, { reads: { a: "s/t" } }) +
      byfuse(2, { call: "s/t", groupBy: "kind" }) +
      byfuse(3, { resource: "s/file:///a" }) +
      byfuse(4, { call: "s/write", arguments: {} }) +
      byfuse(5, { reads: { a: "s/t" } }),
  );
  try {
    for (let index = 0; index < 4; index++) await turn();
    expect(started).toEqual([1, 2, 3]);
  } finally {
    held.release();
    await running;
  }
  expect(started).toEqual([1, 2, 3, 4, 5]);
});
