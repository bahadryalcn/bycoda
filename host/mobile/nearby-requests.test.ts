import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import {
  generatePairKeypair,
  openPairTicket,
  sealPairTicket,
} from "../../src/integrations/account-pair-crypto";
import {
  NEARBY_PAIR_TTL_MS,
  nearbyAad,
  nearbyCode,
  nearbyCommitment,
  type NearbyStarted,
} from "../../src/integrations/nearby-pair";
import { NearbyRequests } from "./nearby-requests";

const caPin = `sha256/${"A".repeat(43)}=`;
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
});

async function setup() {
  let time = 1_000_000;
  let peer: string | undefined = "192.168.1.20";
  let state: "ready" | "disabled" = "ready";
  const requests = new NearbyRequests({
    environmentId: "env-1",
    access: async () => ({ enabled: state === "ready", state, caPin }),
    peerOf: () => peer,
    now: () => time,
  });
  const server = createServer(async (request, response) => {
    if (!(await requests.handle(request, response))) response.writeHead(404).end();
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const post = async (action: string, body: unknown, headers: Record<string, string> = {}) => {
    const reply = await fetch(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}/desktop/nearby/${action}`,
      { method: "POST", headers, body: JSON.stringify(body) },
    );
    return { status: reply.status, ...((await reply.json()) as { result?: any; error?: string }) };
  };
  const ask = async (name = "Studio") => {
    const keys = await generatePairKeypair();
    const nonce = randomBytes(32).toString("base64url");
    const started = await post("start", {
      version: 1,
      name,
      platform: "macos",
      commitment: nearbyCommitment(keys.publicKey, nonce),
    });
    return { keys, nonce, started, host: started.result as NearbyStarted };
  };
  return {
    requests,
    post,
    ask,
    advance: (ms: number) => (time += ms),
    from: (address: string | undefined) => (peer = address),
    turnOff: () => (state = "disabled"),
  };
}

it("shows a request only after the key is revealed, with the requester's code, and delivers the sealed answer", async () => {
  const { requests, post, ask } = await setup();
  const { keys, nonce, host } = await ask("Studio\u202e\n  PC");
  expect(host).toMatchObject({ environmentId: "env-1", caPin });
  expect(requests.list()).toEqual([]);
  await post("reveal", { id: host.id, publicKey: keys.publicKey, nonce });
  const [request] = requests.list();
  expect(request).toMatchObject({
    name: "Studio PC",
    platform: "macos",
    address: "192.168.1.20",
    code: nearbyCode(host, { publicKey: keys.publicKey, nonce }),
  });
  expect((await post("status", { id: host.id })).result).toEqual({ state: "pending" });

  const aad = nearbyAad(host.id, "env-1");
  requests.answer({ id: host.id, ...(await sealPairTicket("ticket", request!.publicKey, aad)) });
  expect(requests.list()).toEqual([]);
  const { result } = await post("status", { id: host.id });
  expect(openPairTicket(result, keys.privateKey, aad)).toBe("ticket");
  expect(() => requests.answer({ id: host.id, deny: true })).toThrow("no longer waiting");
});

it("refuses a key other than the committed one, once and for all", async () => {
  const { requests, post, ask } = await setup();
  const { keys, nonce, host } = await ask();
  const other = await generatePairKeypair();
  const swapped = await post("reveal", { id: host.id, publicKey: other.publicKey, nonce });
  expect(swapped.status).toBe(403);
  const late = await post("reveal", { id: host.id, publicKey: keys.publicKey, nonce });
  expect(late.result).toEqual({ state: "expired" });
  expect(requests.list()).toEqual([]);
});

it("answers only the private listener, never a public tunnel, a web page or a computer that is closed to others", async () => {
  const { requests, post, ask, from, turnOff } = await setup();
  const { keys, nonce, host } = await ask();
  await post("reveal", { id: host.id, publicKey: keys.publicKey, nonce });
  // Another computer cannot read or cancel this one's request.
  from("192.168.1.99");
  expect((await post("status", { id: host.id })).result).toEqual({ state: "expired" });
  await post("cancel", { id: host.id });
  expect(requests.list()).toHaveLength(1);
  from(undefined);
  expect((await ask()).started.status).toBe(403);
  from("192.168.1.20");
  expect((await post("status", { id: host.id }, { origin: "https://evil.test" })).status).toBe(403);
  turnOff();
  expect((await ask()).started.status).toBe(403);
});

it("ends requests in time, keeps one per computer and stops one that was denied from asking again", async () => {
  const { requests, post, ask, advance } = await setup();
  const reveal = async () => {
    const { keys, nonce, host } = await ask();
    await post("reveal", { id: host.id, publicKey: keys.publicKey, nonce });
    return host.id;
  };
  await reveal();
  const second = await reveal();
  expect(requests.list().map((request) => request.id)).toEqual([second]);
  requests.answer({ id: second, deny: true });
  expect((await post("status", { id: second })).result).toEqual({ state: "denied" });
  expect((await ask()).started.status).toBe(429);
  advance(61_000);
  await reveal();
  expect(requests.list()).toHaveLength(1);
  advance(NEARBY_PAIR_TTL_MS);
  expect(requests.list()).toEqual([]);
  for (let count = 0; count < 6; count++) expect((await ask()).started.status).toBe(200);
  expect((await ask()).started.status).toBe(429);
});
