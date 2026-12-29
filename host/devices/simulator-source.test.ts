import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocketServer, type WebSocket } from "ws";
import { expect, it, vi } from "vitest";
import type { InputState, SourcePicture } from "./device-source";
import { openSimulatorSource } from "./simulator-source";

function record(tag: number, data: number[]) {
  const header = Buffer.alloc(5);
  header.writeUInt32BE(1 + data.length);
  header[4] = tag;
  return Buffer.concat([header, Buffer.from(data)]);
}
const description = record(1, [1, 66, 0, 30, 255, 225, 0, 4, 103, 66, 0, 30, 1, 0, 2, 104, 206]);
const key = (id: number) => record(2, [0, 0, 0, 2, 101, id]);
const delta = (id: number) => record(3, [0, 0, 0, 2, 65, id]);

/** The hub's helper routes: one feed per request and one input socket per viewer. */
async function helper() {
  const feeds: ServerResponse[] = [];
  const sockets: WebSocket[] = [];
  const received: { phase: string; x: number; y: number }[] = [];
  const server = createServer((request, response) => {
    if (request.url?.endsWith("/config")) {
      response.end(JSON.stringify({ width: 390, height: 844 }));
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.flushHeaders();
    feeds.push(response);
  });
  const input = new WebSocketServer({ server });
  const paths: string[] = [];
  input.on("connection", (socket, request) => {
    paths.push(request.url!);
    sockets.push(socket);
    socket.on("message", (data: Buffer) => {
      expect(data[0]).toBe(3);
      const { type: phase, x, y } = JSON.parse(data.subarray(1).toString());
      received.push({ phase, x, y });
    });
    socket.send(Buffer.from([131]));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    feeds,
    sockets,
    received,
    paths,
    close: async () => {
      input.close();
      for (const socket of sockets) socket.terminate();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

it("streams a drag while the finger moves and swaps feeds only at a key picture", async () => {
  const hub = await helper();
  const pictures: SourcePicture[] = [];
  const input: InputState[] = [];
  const source = openSimulatorSource(hub.origin, "SIM-1", {
    picture: (picture) => pictures.push(picture),
    input: (state) => input.push(state),
    refused: vi.fn(),
  });
  const last = () => pictures.at(-1)?.data.at(-1);
  try {
    await vi.waitFor(() => expect(hub.feeds).toHaveLength(1));
    hub.feeds[0].write(Buffer.concat([description, key(1), delta(2)]));
    await vi.waitFor(() => expect(input.at(-1)).toEqual({ ready: true }));
    expect(hub.paths).toEqual(["/vendor/serve-sim/helper/ws?device=SIM-1"]);
    expect(pictures.map((picture) => picture.key)).toEqual([true, false]);

    // Every step reaches the helper before the finger is up.
    source.touch({ phase: "down", x: 0.5, y: 0.8 });
    source.touch({ phase: "move", x: 0.5, y: 0.5 });
    await vi.waitFor(() => expect(hub.received).toHaveLength(2));
    source.touch({ phase: "cancel", x: 0.5, y: 0.5 });
    await vi.waitFor(() =>
      expect(hub.received).toEqual([
        { phase: "begin", x: 0.5, y: 0.8 },
        { phase: "move", x: 0.5, y: 0.5 },
        { phase: "end", x: 0.5, y: 0.5 },
      ]),
    );

    source.requestKey();
    await vi.waitFor(() => expect(hub.feeds).toHaveLength(2));
    hub.feeds[0].write(delta(3));
    await vi.waitFor(() => expect(last()).toBe(3));
    hub.feeds[1].write(Buffer.concat([description, key(4)]));
    await vi.waitFor(() => expect(last()).toBe(4));
    await vi.waitFor(() => expect(hub.feeds[0].destroyed).toBe(true));

    // A lost input socket refuses touches until it is back; the picture continues.
    hub.sockets[0].terminate();
    await vi.waitFor(() => expect(input.at(-1)?.ready).toBe(false));
    expect(() => source.touch({ phase: "down", x: 0, y: 0 })).toThrow("DEVICE_INPUT_UNAVAILABLE");
    await vi.waitFor(() => expect(input.at(-1)?.ready).toBe(true), { timeout: 4000 });
    // The helper says when this simulator takes no input at all.
    hub.sockets[1].send(Buffer.from([130, ...Buffer.from('{"inputUnavailable":true}')]));
    await vi.waitFor(() => expect(input.at(-1)?.ready).toBe(false));

    hub.feeds[1].end();
    expect((await source.ended)?.message).toContain("ended");
  } finally {
    await source.close();
    await hub.close();
  }
});
