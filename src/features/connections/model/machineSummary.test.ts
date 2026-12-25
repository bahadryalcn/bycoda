import { describe, expect, it } from "vitest";
import { mergeRoutes, savedRoutes } from "./machineRoutes";
import { routeKindOfAddress } from "./machineSummary";
import type { RemoteMachine } from "./protocol";

describe("route kinds", () => {
  it.each([
    ["192.168.2.145", "lan"],
    ["10.0.0.4", "lan"],
    ["172.20.1.1", "lan"],
    ["100.97.82.0", "tailscale"],
    ["studio.tail123.ts.net", "tailscale"],
    ["calm-river.trycloudflare.com", "tunnel"],
    ["https://calm-river.trycloudflare.com", "tunnel"],
    ["owner@macbook", "ssh"],
    ["http://127.0.0.1:3776", "lan"],
  ] as const)("%s is %s", (address, kind) => {
    expect(routeKindOfAddress(address)).toBe(kind);
  });

  const machine = {
    id: "m",
    name: "Mac",
    endpoint: "ssh://me@100.97.82.0",
    environmentId: "env",
    ssh: { target: "me@100.97.82.0", remotePort: 3776, alternate: "me@192.168.2.145" },
  } as unknown as RemoteMachine;
  const tunnel = {
    address: "calm-river.trycloudflare.com",
    kind: "tunnel",
    source: "account",
    enabled: true,
  } as const;
  const kinds = (routes: ReturnType<typeof mergeRoutes>) => routes.routes.map(({ kind }) => kind);

  it("falls back to the machine's own record when the desktop store cannot be read", () => {
    expect(kinds(mergeRoutes(machine))).toEqual(["tailscale", "lan"]);
    const url = { ...machine, ssh: null, endpoint: "https://host.example.com" } as RemoteMachine;
    expect(savedRoutes(url)[0]).toMatchObject({ kind: "url", address: "host.example.com" });
    expect(kinds(mergeRoutes(url, { prefer: "saved", routes: [tunnel] }))).toEqual([
      "url",
      "tunnel",
    ]);
    const lan = { ...url, endpoint: "http://192.168.1.20:3776" } as RemoteMachine;
    expect(kinds(mergeRoutes(lan))).toEqual(["lan"]);
  });
});
