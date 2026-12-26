// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  bytesToBase64Url,
  generatePairKeypair,
  openPairTicket,
  type PairKeypair,
} from "../../../integrations/account-pair-crypto";
import { nearbyAad } from "../../../integrations/nearby-pair";
import type { RemoteMachine } from "../model/protocol";
import { NearbyConnectRequests } from "./NearbyConnectRequests";

const { remoteRequest, local } = vi.hoisted(() => ({
  remoteRequest: vi.fn(),
  local: {
    id: "local",
    name: "This computer (local sync)",
    environmentId: "env-local",
    endpoint: "http://127.0.0.1:3776",
    localHost: true,
  } as RemoteMachine,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: () => false }));
vi.mock("../model/connections", () => ({
  remoteRequest,
  refreshRemoteMachines: vi.fn(),
  useRemoteMachines: () => ({ machines: [local] }),
}));
vi.mock("../model/remoteHealth", () => ({
  notifyRemoteRecovered: vi.fn(),
  subscribeRemoteRecovered: () => () => {},
}));

const id = bytesToBase64Url(new Uint8Array(32).fill(1));
let keys: PairKeypair;
let waiting: boolean;
let answers: Record<string, unknown>[];
let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  keys = await generatePairKeypair();
  waiting = true;
  answers = [];
  remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
    switch (method) {
      case "desktop.nearby.list":
        return {
          requests: waiting
            ? [
                {
                  id,
                  name: "Studio",
                  platform: "macos",
                  address: "192.168.1.20",
                  code: "482913",
                  publicKey: keys.publicKey,
                  createdAt: new Date().toISOString(),
                  expiresAt: new Date(Date.now() + 120_000).toISOString(),
                },
              ]
            : [],
        };
      case "desktop.nearby.answer":
        answers.push(params);
        waiting = false;
        return { answered: true };
      case "environment.describe":
        return { name: "Laptop" };
      case "desktop.access.status":
        return {
          enabled: true,
          state: "ready",
          caPin: `sha256/${"A".repeat(43)}=`,
          lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
        };
      case "mobile.pairing.create":
        return {
          pairingId: "p1",
          environmentId: "env-local",
          ticket: "t".repeat(43),
          expiresAt: new Date(Date.now() + 120_000).toISOString(),
        };
      default:
        throw new Error(`Unsupported host method: ${method}`);
    }
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(NearbyConnectRequests)));
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
const press = (label: string) =>
  act(async () =>
    [...document.body.querySelectorAll("button")]
      .find((entry) => entry.textContent === label)!
      .click(),
  );

it("asks with the code and seals a ticket to the asking computer, without files outside projects", async () => {
  const text = document.body.textContent;
  expect(text).toContain("Allow Studio to connect?");
  expect(text).toContain("482913");
  await press("Allow");
  await vi.waitFor(() => expect(answers).toHaveLength(1));
  const ticket = openPairTicket(
    answers[0] as { desktopPublicKey: string; sealed: string },
    keys.privateKey,
    nearbyAad(id, "env-local"),
  );
  expect(JSON.parse(ticket)).toMatchObject({ environmentId: "env-local", ticket: "t".repeat(43) });
  expect(remoteRequest).toHaveBeenCalledWith(
    "local",
    "mobile.pairing.create",
    { kind: "desktop", name: "Laptop", readAllFiles: false },
    false,
    true,
    "env-local",
  );
});

it("refuses without creating a ticket", async () => {
  await press("Deny");
  await vi.waitFor(() => expect(answers).toEqual([{ id, deny: true }]));
  expect(remoteRequest.mock.calls.some(([, method]) => method === "mobile.pairing.create")).toBe(
    false,
  );
});
