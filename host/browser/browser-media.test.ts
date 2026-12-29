import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket } from "ws";
import { expect, it, vi } from "vitest";
import { attachBrowserMedia } from "./browser-media";

it("delivers the last frame to a viewer that was behind", async () => {
  const http = createServer();
  // The page paints many frames and then stays unchanged; only the newest one can be read.
  let sequence = 0;
  const next = async (after: number) => {
    if (sequence <= after) await new Promise((resolve) => setTimeout(resolve, 50));
    if (sequence <= after) return undefined;
    return {
      sequence,
      data: Buffer.from([255, 216, sequence, 255, 217]).toString("base64"),
      stamp: "document",
      documentId: "00000000-0000-4000-8000-000000000001" as const,
      navigationId: "00000000-0000-4000-8000-000000000002" as const,
      width: 1280,
      height: 720,
    };
  };
  const close = attachBrowserMedia({
    server: http,
    environmentId: "selected",
    authorized: async () => true,
    open: async () => ({ release: () => {}, next }),
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Test listener unavailable");
  const socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws-browser-frames?projectId=p`,
    "bycoda.browser-frames.v1",
    { headers: { Authorization: `Bearer ${"q".repeat(43)}`, "x-bycoda-environment": "selected" } },
  );
  const received: number[] = [];
  let behind = true;
  socket.on("message", (data: Buffer) => {
    received.push(data[2 + data.readUInt16BE() + 2]!);
    if (!behind) socket.send(Buffer.from([0]));
  });
  try {
    await once(socket, "open");
    // Nothing is acknowledged yet, so only a few frames may be on their way.
    // A slow computer skips more of them, so the page paints until those few have arrived.
    const paint = async () => {
      sequence++;
      await new Promise((resolve) => setTimeout(resolve, 2));
    };
    while (received.length < 4) await paint();
    for (let index = 0; index < 20; index++) await paint();
    expect(received).toHaveLength(4);
    behind = false;
    for (let index = 0; index < 4; index++) socket.send(Buffer.from([0]));
    await vi.waitFor(() => expect(received.at(-1)).toBe(sequence & 255));
  } finally {
    close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});

it("admits scoped owner reads, sends binary JPEG, and retires a revoked viewer", async () => {
  const http = createServer();
  const token = "q".repeat(43);
  let allowed = true;
  const release = vi.fn();
  const documentId = "00000000-0000-4000-8000-000000000001";
  const navigationId = "00000000-0000-4000-8000-000000000002";
  let sequence = 0;
  const open = vi.fn(async (_scope: Record<string, string>, _credential: string) => ({
    release,
    next: async () => ({
      sequence: ++sequence,
      data: Buffer.from([255, 216, 255, 217]).toString("base64"),
      stamp: "document",
      documentId: documentId as typeof documentId,
      navigationId: navigationId as typeof navigationId,
      width: 1280,
      height: 720,
    }),
  }));
  const close = attachBrowserMedia({
    server: http,
    environmentId: "selected",
    authorized: async (value) => value === token && allowed,
    open,
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Test listener unavailable");
  const endpoint = `ws://127.0.0.1:${address.port}/ws-browser-frames?projectId=p&sessionId=s`;
  const connect = (environment: string, credential = token) =>
    new WebSocket(endpoint, "bycoda.browser-frames.v1", {
      headers: { Authorization: `Bearer ${credential}`, "x-bycoda-environment": environment },
    });
  try {
    await expect(once(connect("other"), "open")).rejects.toThrow("400");
    await expect(once(connect("selected", "r".repeat(43)), "open")).rejects.toThrow("401");
    expect(open).not.toHaveBeenCalled();
    const socket = connect("selected");
    const [data, binary] = await once(socket, "message");
    expect(binary).toBe(true);
    expect(open).toHaveBeenCalledWith({ projectId: "p", sessionId: "s" }, token);
    const end = 2 + data.readUInt16BE();
    expect(JSON.parse(data.subarray(2, end).toString())).toEqual({
      documentId,
      navigationId,
      width: 1280,
      height: 720,
    });
    expect([...data.subarray(end)]).toEqual([255, 216, 255, 217]);
    allowed = false;
    await once(socket, "close");
    expect(release).toHaveBeenCalledOnce();
  } finally {
    close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});

it("applies streamed input on the frames socket and answers only a refusal", async () => {
  const http = createServer();
  const input = vi.fn(async (params: Record<string, unknown>) => {
    if (params.kind === "text") throw new Error("Claim browser control before changing it");
  });
  const close = attachBrowserMedia({
    server: http,
    environmentId: "selected",
    authorized: async () => true,
    open: async () => ({ release: () => {}, next: async () => undefined, input }),
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  const address = http.address();
  if (!address || typeof address === "string") throw new Error("Test listener unavailable");
  const socket = new WebSocket(
    `ws://127.0.0.1:${address.port}/ws-browser-frames?projectId=p`,
    "bycoda.browser-frames.v1",
    { headers: { Authorization: `Bearer ${"q".repeat(43)}`, "x-bycoda-environment": "selected" } },
  );
  const received: unknown[] = [];
  socket.on("message", (data) => received.push(JSON.parse(String(data))));
  const send = (seq: number, value: Record<string, unknown>) =>
    socket.send(JSON.stringify({ type: "input", seq, leaseId: "lease", input: value }));
  try {
    await once(socket, "open");
    send(1, { kind: "key", key: "Enter" });
    send(2, { kind: "text", text: "a" });
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(input).toHaveBeenCalledTimes(2);
    expect(received[0]).toEqual({
      type: "inputFailed",
      seq: 2,
      message: "Claim browser control before changing it",
    });
    socket.send("{}");
    await once(socket, "close");
  } finally {
    close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  }
});
