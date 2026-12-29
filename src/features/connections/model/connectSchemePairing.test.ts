import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExternalTunnel, TunnelOverview } from "../../../integrations/external-tunnels";
import {
  decodeConnectScheme,
  encodeConnectScheme,
  type ConnectSchemePayload,
} from "./connectScheme";
import { createShareLink, redeemConnectScheme, ShareCleanupError } from "./connectSchemePairing";
import type { InternetProvider } from "./hostInternetAddress";
import type { RemoteMachine } from "./protocol";

const { invoke, remoteRequest, refreshRemoteMachines, notifyRemoteRecovered } = vi.hoisted(() => ({
  invoke: vi.fn(),
  remoteRequest: vi.fn(),
  refreshRemoteMachines: vi.fn(),
  notifyRemoteRecovered: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => false }));
vi.mock("./connections", () => ({ remoteRequest, refreshRemoteMachines }));
vi.mock("./remoteHealth", () => ({ notifyRemoteRecovered }));

const local: RemoteMachine = {
  id: "local",
  name: "This computer (local sync)",
  environmentId: "studio",
  endpoint: "http://127.0.0.1:3776",
};
const ticket = "t".repeat(43);
const caPin = `sha256/${"A".repeat(43)}=`;
const expiresAt = "2099-01-01T00:00:00Z";
const ready: ExternalTunnel = {
  id: "host",
  provider: "cloudflare",
  target: "host",
  state: "ready",
  localUrl: local.endpoint,
  publicUrl: "https://studio.trycloudflare.com",
  startedAt: 1,
};
const overview = (tunnels: ExternalTunnel[]): TunnelOverview => ({
  environmentId: local.environmentId,
  hostLocalUrl: local.endpoint,
  providers: [
    { provider: "cloudflare", installed: true, credential: "not-required" },
    { provider: "ngrok", installed: true, credential: "missing" },
    { provider: "tailscale", installed: true, credential: "not-required" },
  ],
  tunnels: tunnels.map((tunnel, index) => ({
    canStop: true,
    ...tunnel,
    id: `11111111-1111-4111-8111-11111111111${index}`,
  })),
  publicReachability: "unverified",
});

const direct = {
  enabled: true,
  state: "ready",
  caPin,
  lan: { address: "192.168.1.10", port: 3778, endpoint: "https://192.168.1.10:3778" },
  tailscale: { address: "100.64.1.2", port: 3778, endpoint: "https://100.64.1.2:3778" },
};
/** What this computer's Host answers; a missing method is one an older Host does not know. */
function hostAnswers(answers: Record<string, unknown>) {
  const all: Record<string, unknown> = {
    "environment.describe": { name: "Studio" },
    "mobile.pairing.create": { pairingId: "pairing", environmentId: "studio", ticket, expiresAt },
    "mobile.pairing.cancel": { state: "cancelled" },
    ...answers,
  };
  remoteRequest.mockImplementation(async (_machineId: string, method: string) => {
    if (!(method in all)) throw new Error(`Unsupported host method: ${method}`);
    return all[method];
  });
}

const share = (...internet: InternetProvider[]) => createShareLink(local, internet);

beforeEach(() => {
  vi.clearAllMocks();

  hostAnswers({});
  invoke.mockResolvedValue(local);
});

describe("computer connect links", () => {
  it("creates a LAN and Tailscale connect link with caPin without any public tunnel", async () => {
    hostAnswers({ "desktop.access.status": direct, "tunnels.status": overview([]) });
    const result = await share();
    expect(result.endsAt).toBe(Date.parse(expiresAt));
    await result.cancel();
    expect(remoteRequest).toHaveBeenLastCalledWith("local", "mobile.pairing.cancel", {
      pairingId: "pairing",
    });
    // The Host's own name: the saved entry only says "This computer".
    expect(decodeConnectScheme(result.url)).toEqual({
      ok: true,
      payload: {
        v: 1,
        name: "Studio",
        environmentId: "studio",
        ticket,
        expiresAt,
        caPin,
        routes: [
          { kind: "lan", url: "https://192.168.1.10:3778" },
          { kind: "tailscale", url: "https://100.64.1.2:3778" },
        ],
      },
    });
  });

  it("orders LAN, Tailscale, and public Host shares and falls back gracefully on older Hosts", async () => {
    const list = overview([
      ready,
      { ...ready, id: "same-route" },
      { ...ready, id: "web", target: "dev-server", publicUrl: "https://web.trycloudflare.com" },
      { ...ready, id: "stopped", state: "stopped", publicUrl: "https://old.trycloudflare.com" },
      {
        ...ready,
        id: "funnel",
        provider: "tailscale",
        publicUrl: "https://desk.network.ts.net:8443",
      },
      { ...ready, id: "ngrok", provider: "ngrok", publicUrl: "https://studio.ngrok.app" },
    ]);
    hostAnswers({ "tunnels.status": list });
    const result = await share();
    expect(remoteRequest).toHaveBeenCalledWith(
      "local",
      "mobile.pairing.create",
      { kind: "desktop", name: "Studio", readAllFiles: false, share: true },
      false,
      true,
      "studio",
    );
    expect(decodeConnectScheme(result.url)).toEqual({
      ok: true,
      payload: {
        v: 1,
        name: "Studio",
        environmentId: "studio",
        ticket,
        expiresAt,
        routes: [
          { kind: "tunnel", url: ready.publicUrl },
          { kind: "tailscale", url: "https://desk.network.ts.net:8443" },
          { kind: "tunnel", url: "https://studio.ngrok.app" },
        ],
      },
    });
  });

  it("opens a lasting Tailscale address, and closes it only with a link nobody used", async () => {
    vi.useFakeTimers();
    try {
      const url = "https://studio.tail.ts.net";
      const funnel: ExternalTunnel = { ...ready, provider: "tailscale", publicUrl: url };
      let tunnels: ExternalTunnel[] = [];
      let used = false;
      const calls: { method: string; params: unknown }[] = [];
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        calls.push({ method, params });
        switch (method) {
          case "desktop.access.status":
            return direct;
          case "tunnels.status":
            return overview(tunnels);
          case "tunnels.start":
            if (!params.automatic) tunnels = [funnel];
            return funnel;
          case "tunnels.stop":
            tunnels = [];
            return { ...funnel, state: "stopped" };
          case "environment.describe":
            return { name: "Studio" };
          case "mobile.pairing.status":
            return { state: used ? "paired" : "pending" };
          case "mobile.pairing.create":
            return { pairingId: "pairing", environmentId: "studio", ticket, expiresAt };
          default:
            return {};
        }
      });
      const make = async () => {
        const link = share("tailscale");
        await vi.advanceTimersByTimeAsync(2_000);
        return link;
      };
      const params = (method: string) =>
        calls.filter((entry) => entry.method === method).map((entry) => entry.params);
      const first = await make();
      const decoded = decodeConnectScheme(first.url);
      expect(decoded.ok && decoded.payload.routes.map((route) => route.url)).toContain(url);
      const input = { provider: "tailscale", target: "host", holder: expect.any(String) };
      expect(params("tunnels.start")).toEqual([input, { ...input, automatic: true }]);
      await first.cancel();
      expect(params("tunnels.stop")).toEqual([
        { id: overview([funnel]).tunnels[0]!.id, holder: expect.any(String) },
      ]);

      // The computer that used the link needs the address; one that was open already is not ours.
      const second = await make();
      used = true;
      await second.cancel();
      used = false;
      await (await make()).cancel();
      expect(params("tunnels.stop")).toHaveLength(1);

      // Redemption racing cancel: status was pending, but cancel reports paired so the tunnel stays open.
      tunnels = [];
      const raced = await make();
      const baseAnswer = remoteRequest.getMockImplementation()!;
      remoteRequest.mockImplementation(async (id: string, method: string, p: any) => {
        if (method === "mobile.pairing.status") return { state: "pending" };
        if (method === "mobile.pairing.cancel") return { state: "paired", deviceName: "Office" };
        return baseAnswer(id, method, p);
      });
      await raced.cancel();
      expect(params("tunnels.stop")).toHaveLength(1);

      // Failed cancel rejects without stopping tunnels; retrying once cancel confirms only stops
      // failed tunnels on subsequent cleanup retry.
      tunnels = [];
      let failCancel = true;
      let failStop = true;
      let cancelCalls = 0;
      const stopAttempts: string[] = [];
      remoteRequest.mockImplementation(async (id: string, method: string, p: any) => {
        if (method === "mobile.pairing.cancel") {
          cancelCalls += 1;
          if (failCancel) throw new Error("host unreachable");
          return { state: "cancelled" };
        }
        if (method === "tunnels.stop") {
          stopAttempts.push(p.id);
          if (failStop) throw new Error("stop timed out");
          tunnels = [];
          return { ...funnel, state: "stopped" };
        }
        return baseAnswer(id, method, p);
      });
      const retried = await make();
      await expect(retried.cancel()).rejects.toThrow("host unreachable");
      expect(stopAttempts).toEqual([]);
      failCancel = false;
      await expect(retried.cancel()).rejects.toBeInstanceOf(ShareCleanupError);
      expect(stopAttempts).toEqual([overview([funnel]).tunnels[0]!.id]);
      expect(cancelCalls).toBe(2);
      failStop = false;
      await retried.cancel();
      expect(cancelCalls).toBe(2);
      expect(stopAttempts).toEqual([
        overview([funnel]).tunnels[0]!.id,
        overview([funnel]).tunnels[0]!.id,
      ]);
      remoteRequest.mockImplementation(baseAnswer);

      // Tailscale asks its owner once, on its own page.
      tunnels = [];
      const approvalUrl = "https://login.tailscale.com/f/funnel?node=n1";
      const refused = { ...funnel, state: "error" as const, publicUrl: undefined };
      const answer = remoteRequest.getMockImplementation()!;
      let issue: Partial<ExternalTunnel> = { issue: "approval-required", approvalUrl };
      remoteRequest.mockImplementation(async (...args: any[]) => {
        if (args[1] === "tunnels.start") return (tunnels = [{ ...refused, ...issue }])[0];
        return answer(...args);
      });
      const asked = expect(share("tailscale")).rejects.toMatchObject({ approvalUrl });
      await vi.advanceTimersByTimeAsync(2_000);
      await asked;
      issue = { issue: "connection-failed" };
      const failed = expect(share("tailscale")).rejects.toThrow("Tailscale could not open");
      await vi.advanceTimersByTimeAsync(2_000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("puts every chosen address in one link, and leaves none open when one fails", async () => {
    vi.useFakeTimers();
    try {
      const url = "https://studio.tail.ts.net";
      const open: Record<string, ExternalTunnel> = {
        tailscale: { ...ready, provider: "tailscale", publicUrl: url },
        cloudflare: ready,
      };
      let tunnels: ExternalTunnel[] = [];
      const stopped: unknown[] = [];
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        if (method === "desktop.access.status") return direct;
        if (method === "tunnels.status") return overview(tunnels);
        if (method === "tunnels.start") {
          if (!params.automatic) tunnels = [...tunnels, open[params.provider]!];
          return open[params.provider];
        }
        if (method === "tunnels.stop") return stopped.push(params.id);
        if (method === "mobile.pairing.status") return { state: "pending" };
        if (method === "mobile.pairing.create")
          return { pairingId: "pairing", environmentId: "studio", ticket, expiresAt };
        return { name: "Studio" };
      });
      const both = share("tailscale", "cloudflare");
      await vi.advanceTimersByTimeAsync(2_000);
      const link = await both;
      const decoded = decodeConnectScheme(link.url);
      expect(decoded.ok && decoded.payload.routes.map((route) => route.url)).toEqual([
        direct.lan.endpoint,
        direct.tailscale.endpoint,
        url,
        ready.publicUrl,
      ]);
      await link.cancel();
      expect(stopped).toHaveLength(2);

      tunnels = [];
      open.cloudflare = { ...ready, state: "error", publicUrl: undefined, issue: "process-error" };
      const failed = expect(share("tailscale", "cloudflare")).rejects.toThrow(
        "could not get an internet address",
      );
      await vi.advanceTimersByTimeAsync(2_000);
      await failed;
      expect(stopped).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rolls back all owned addresses when ticket creation or keep fails, even if one stop rejects", async () => {
    vi.useFakeTimers();
    try {
      const url = "https://studio.tail.ts.net";
      const tailscaleId = "11111111-1111-4111-8111-111111111110";
      const cloudflareId = "11111111-1111-4111-8111-111111111111";
      const existingId = "11111111-1111-4111-8111-111111111119";
      const open: Record<string, ExternalTunnel> = {
        tailscale: { ...ready, id: tailscaleId, provider: "tailscale", publicUrl: url },
        cloudflare: { ...ready, id: cloudflareId },
      };
      let tunnels: ExternalTunnel[] = [];
      let failKeepFor: InternetProvider | undefined;
      let failTicket = false;
      const stopped: string[] = [];
      const rejectStop = new Set<string>();
      const overviewExact = (items: ExternalTunnel[]): TunnelOverview => ({
        ...overview([]),
        tunnels: items.map((tunnel) => ({ canStop: true, ...tunnel })),
      });
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        if (method === "desktop.access.status") return direct;
        if (method === "tunnels.status") return overviewExact(tunnels);
        if (method === "tunnels.start") {
          if (params.automatic) {
            if (params.provider === failKeepFor) throw new Error("keep-failed");
            return open[params.provider];
          }
          const created = open[params.provider]!;
          if (!tunnels.some((entry) => entry.id === created.id)) tunnels = [...tunnels, created];
          return created;
        }
        if (method === "tunnels.stop") {
          stopped.push(params.id);
          if (rejectStop.has(params.id)) throw new Error(`stop-failed:${params.id}`);
          tunnels = tunnels.filter((entry) => entry.id !== params.id);
          return { ...ready, id: params.id, state: "stopped" };
        }
        if (method === "mobile.pairing.create") {
          if (failTicket) throw new Error("ticket-failed");
          return { pairingId: "pairing", environmentId: "studio", ticket, expiresAt };
        }
        return { name: "Studio" };
      });

      // Rejected ticket rolls back every owned tunnel once even when the first stop rejects.
      failTicket = true;
      rejectStop.add(tailscaleId);
      const ticketFailure = expect(share("tailscale", "cloudflare")).rejects.toThrow(
        "ticket-failed",
      );
      await vi.advanceTimersByTimeAsync(2_000);
      await ticketFailure;
      expect(stopped).toEqual([tailscaleId, cloudflareId]);

      // Rejected keep rolls back the newly opened tunnel and every other owned tunnel, never pre-existing ones.
      stopped.length = 0;
      rejectStop.clear();
      failTicket = false;
      failKeepFor = "cloudflare";
      tunnels = [{ ...ready, id: existingId, provider: "tailscale", publicUrl: url }];
      const keepFailure = expect(share("tailscale", "cloudflare")).rejects.toThrow("keep-failed");
      await vi.advanceTimersByTimeAsync(2_000);
      await keepFailure;
      expect(stopped).toEqual([cloudflareId]);

      // A concurrently started (reused) tunnel is not owned and survives rollback.
      stopped.length = 0;
      tunnels = [];
      const reusedId = "11111111-1111-4111-8111-111111111118";
      const prev = remoteRequest.getMockImplementation()!;
      remoteRequest.mockImplementation(async (id: string, method: string, params: any) => {
        if (method === "tunnels.start" && !params.automatic && params.provider === "tailscale") {
          const joined: ExternalTunnel = {
            ...ready,
            id: reusedId,
            provider: "tailscale",
            publicUrl: url,
            reused: true,
          };
          tunnels = [...tunnels, joined];
          return joined;
        }
        return prev(id, method, params);
      });
      const joinedFailure = expect(share("tailscale", "cloudflare")).rejects.toThrow("keep-failed");
      await vi.advanceTimersByTimeAsync(2_000);
      await joinedFailure;
      expect(stopped).toEqual([cloudflareId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a shared tunnel open when window A's ticket fails while window B joined it", async () => {
    vi.useFakeTimers();
    try {
      const tunnelId = "11111111-1111-4111-8111-111111111120";
      const holders = new Set<string>();
      let tunnel: ExternalTunnel | undefined;
      let stoppedCount = 0;
      let pairingAttempt = 0;
      const overviewExact = (): TunnelOverview => ({
        ...overview([]),
        tunnels: tunnel ? [{ canStop: tunnel.state === "ready", ...tunnel }] : [],
      });
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        if (method === "desktop.access.status") return direct;
        if (method === "tunnels.status") return overviewExact();
        if (method === "tunnels.start") {
          const holder =
            typeof params.holder === "string" && params.holder ? params.holder : "manual";
          const reused = Boolean(tunnel && tunnel.state !== "stopped");
          if (!reused) {
            tunnel = { ...ready, id: tunnelId, state: "starting", publicUrl: undefined };
            setTimeout(() => {
              if (tunnel && tunnel.id === tunnelId && tunnel.state === "starting") {
                tunnel = { ...ready, id: tunnelId };
              }
            }, 1_000);
          }
          holders.add(holder);
          return { ...tunnel!, ...(reused ? { reused: true } : {}), leased: true };
        }
        if (method === "tunnels.stop") {
          const holder =
            typeof params.holder === "string" && params.holder ? params.holder : undefined;
          if (holder) {
            holders.delete(holder);
            if (holders.size > 0) return { ...tunnel!, retained: true };
          } else {
            holders.clear();
          }
          stoppedCount += 1;
          tunnel = { ...ready, id: params.id, state: "stopped", publicUrl: undefined };
          return tunnel;
        }
        if (method === "mobile.pairing.create") {
          pairingAttempt += 1;
          if (pairingAttempt === 1) throw new Error("ticket-refused");
          return {
            pairingId: `pairing-${pairingAttempt}`,
            environmentId: "studio",
            ticket,
            expiresAt,
          };
        }
        if (method === "mobile.pairing.status") return { state: "pending" };
        if (method === "mobile.pairing.cancel") return { state: "cancelled" };
        return { name: "Studio" };
      });

      // Window A starts the tunnel; Window B joins it before readiness.
      const windowA = share("cloudflare");
      const windowB = share("cloudflare");
      const expectA = expect(windowA).rejects.toThrow("ticket-refused");
      await vi.advanceTimersByTimeAsync(2_000);
      await expectA;
      const linkB = await windowB;

      // Window A's rollback released only A's lease; the tunnel stays ready for Window B.
      expect(stoppedCount).toBe(0);
      expect(tunnel?.state).toBe("ready");
      expect(holders.size).toBe(1);

      // Once Window B cancels its unused link, the last lease releases and the tunnel stops.
      await linkB.cancel();
      expect(stoppedCount).toBe(1);
      expect(tunnel?.state).toBe("stopped");
    } finally {
      vi.useRealTimers();
    }
  });

  it("treats a resolved stop-failed reply as a cleanup failure and preserves another window's lease on cancel", async () => {
    vi.useFakeTimers();
    try {
      const tunnelId = "11111111-1111-4111-8111-111111111121";
      const holders = new Set<string>();
      let tunnel: ExternalTunnel | undefined;
      let failStopReply = true;
      let stopCalls = 0;
      let cancelCalls = 0;
      const overviewExact = (): TunnelOverview => ({
        ...overview([]),
        tunnels: tunnel ? [{ canStop: tunnel.state !== "stopped", ...tunnel }] : [],
      });
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        if (method === "desktop.access.status") return direct;
        if (method === "tunnels.status") return overviewExact();
        if (method === "tunnels.start") {
          const holder =
            typeof params.holder === "string" && params.holder ? params.holder : "manual";
          const reused = Boolean(tunnel && tunnel.state !== "stopped");
          if (!reused) tunnel = { ...ready, id: tunnelId };
          holders.add(holder);
          return { ...tunnel!, ...(reused ? { reused: true } : {}), leased: true };
        }
        if (method === "tunnels.stop") {
          stopCalls += 1;
          const holder =
            typeof params.holder === "string" && params.holder ? params.holder : undefined;
          if (holder) {
            holders.delete(holder);
            if (holders.size > 0) return { ...tunnel!, retained: true };
          } else {
            holders.clear();
          }
          if (failStopReply) {
            tunnel = {
              ...ready,
              id: params.id,
              state: "error",
              issue: "stop-failed",
              publicUrl: undefined,
            };
            return tunnel;
          }
          tunnel = { ...ready, id: params.id, state: "stopped", publicUrl: undefined };
          return tunnel;
        }
        if (method === "mobile.pairing.create") {
          return { pairingId: "pairing-stop-reply", environmentId: "studio", ticket, expiresAt };
        }
        if (method === "mobile.pairing.status") return { state: "pending" };
        if (method === "mobile.pairing.cancel") {
          cancelCalls += 1;
          return { state: "cancelled" };
        }
        return { name: "Studio" };
      });

      // Window A opens, Window B joins the ready tunnel, then A cancels without closing B's tunnel.
      const linkA = await (async () => {
        const pending = share("cloudflare");
        await vi.advanceTimersByTimeAsync(2_000);
        return pending;
      })();
      const linkB = await share("cloudflare");
      expect(holders.size).toBe(2);
      await linkA.cancel();
      expect(tunnel?.state).toBe("ready");
      expect(holders.size).toBe(1);

      // Window B cancels: Host resolves with { state: "error", issue: "stop-failed" } (real Host shape).
      await expect(linkB.cancel()).rejects.toBeInstanceOf(ShareCleanupError);
      expect(tunnel).toMatchObject({ state: "error", issue: "stop-failed" });
      expect(cancelCalls).toBe(2);

      // Retry stops the remaining tunnel without cancelling the pairing again.
      failStopReply = false;
      await linkB.cancel();
      expect(tunnel?.state).toBe("stopped");
      expect(cancelCalls).toBe(2);
      expect(stopCalls).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a pending install crossing the deadline and a late completion, once each", async () => {
    vi.useFakeTimers();
    try {
      const pendingId = "11111111-1111-4111-8111-111111111112";
      const lateId = "11111111-1111-4111-8111-111111111113";
      let tunnels: ExternalTunnel[] = [];
      let resolveStart!: (value: ExternalTunnel) => void;
      const stopped: string[] = [];
      const overviewExact = (items: ExternalTunnel[]): TunnelOverview => ({
        ...overview([]),
        tunnels: items.map((tunnel) => ({ canStop: true, ...tunnel })),
      });
      remoteRequest.mockImplementation(async (_id: string, method: string, params: any) => {
        if (method === "desktop.access.status") return direct;
        if (method === "tunnels.status") return overviewExact(tunnels);
        if (method === "tunnels.start") {
          return await new Promise<ExternalTunnel>((resolve) => {
            resolveStart = resolve;
          });
        }
        if (method === "tunnels.stop") {
          stopped.push(params.id);
          tunnels = [];
          return { ...ready, id: params.id, state: "stopped" };
        }
        return { name: "Studio" };
      });

      // Pending install visible in status crosses the 90 s deadline; late resolution does not double-stop.
      const pendingAttempt = share("cloudflare");
      const pendingExpect = expect(pendingAttempt).rejects.toThrow(
        "could not get an internet address",
      );
      tunnels = [{ ...ready, id: pendingId, state: "starting", publicUrl: undefined }];
      await vi.advanceTimersByTimeAsync(95_000);
      await pendingExpect;
      expect(stopped).toEqual([pendingId]);
      resolveStart({ ...ready, id: pendingId, state: "ready" });
      await Promise.resolve();
      await Promise.resolve();
      expect(stopped).toEqual([pendingId]);

      // Start hidden from status until after the deadline is still stopped once it completes late.
      stopped.length = 0;
      tunnels = [];
      const lateAttempt = share("cloudflare");
      const lateExpect = expect(lateAttempt).rejects.toThrow("could not get an internet address");
      await vi.advanceTimersByTimeAsync(95_000);
      await lateExpect;
      expect(stopped).toEqual([]);
      resolveStart({ ...ready, id: lateId, state: "ready" });
      await Promise.resolve();
      await Promise.resolve();
      expect(stopped).toEqual([lateId]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for a Cloudflare address that is still starting", async () => {
    vi.useFakeTimers();
    try {
      let tunnels: ExternalTunnel[] = [];
      const answers: Record<string, () => unknown> = {
        "desktop.access.status": () => direct,
        "tunnels.status": () => overview(tunnels),
        "tunnels.start": () => {
          if (tunnels.length) return tunnels[0];
          tunnels = [{ ...ready, state: "starting", publicUrl: undefined }];
          setTimeout(() => (tunnels = [ready]), 3_000);
          return tunnels[0];
        },
        "environment.describe": () => ({ name: "Studio" }),
        "mobile.pairing.create": () => ({
          pairingId: "pairing",
          environmentId: "studio",
          ticket,
          expiresAt,
        }),
      };
      remoteRequest.mockImplementation(async (_id: string, method: string) => answers[method]!());
      const link = share("cloudflare");
      await vi.advanceTimersByTimeAsync(5_000);
      const decoded = decodeConnectScheme((await link).url);
      expect(decoded.ok && decoded.payload.routes.map((route) => route.kind)).toEqual([
        "lan",
        "tailscale",
        "tunnel",
      ]);

      tunnels = [];
      answers["tunnels.start"] = () => {
        tunnels = [{ ...ready, state: "error", publicUrl: undefined, issue: "connection-failed" }];
        return tunnels[0];
      };
      const failed = expect(share("cloudflare")).rejects.toThrow(
        "could not get an internet address",
      );
      await vi.advanceTimersByTimeAsync(5_000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("requires a direct route or public share before creating a ticket", async () => {
    for (const tunnels of [
      { ...overview([ready]), environmentId: "other" },
      overview([{ ...ready, publicUrl: "https://studio.example.com" }]),
    ]) {
      hostAnswers({
        "desktop.access.status": { enabled: false, state: "disabled" },
        "tunnels.status": tunnels,
      });
      await expect(share()).rejects.toThrow("turn on Allow my computers to connect");
    }
    expect(remoteRequest).not.toHaveBeenCalledWith(
      "local",
      "mobile.pairing.create",
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
    );
  });

  const payload: ConnectSchemePayload = {
    v: 1,
    name: "Studio",
    environmentId: local.environmentId,
    ticket,
    expiresAt,
    routes: [{ kind: "tunnel", url: "https://studio.trycloudflare.com" }],
  };
  it("rejects this computer's own link before invoking native pairing", async () => {
    await expect(
      redeemConnectScheme(payload, { localEnvironmentId: "studio", deviceName: "Office" }),
    ).rejects.toThrow("This link belongs to this computer.");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("lets the other computer judge a link that looks expired on this one's clock", async () => {
    const link = decodeConnectScheme(
      encodeConnectScheme({
        ...payload,
        expiresAt: new Date(Date.now() - 5 * 60_000).toISOString(),
      }),
    );
    if (!link.ok) throw new Error(link.error);
    await redeemConnectScheme(link.payload, { deviceName: "Office" });
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("redeems through remote_pair_connect with caPin and refreshes machine readers after success", async () => {
    const directPayload: ConnectSchemePayload = {
      ...payload,
      caPin,
      routes: [
        { kind: "lan", url: "https://192.168.1.10:3778" },
        { kind: "tailscale", url: "https://100.64.1.2:3778" },
      ],
    };
    await expect(
      redeemConnectScheme(directPayload, { localEnvironmentId: "office", deviceName: "Office" }),
    ).resolves.toEqual(local);
    expect(invoke).toHaveBeenCalledWith("remote_pair_connect", {
      name: "Studio",
      environmentId: "studio",
      routes: ["https://192.168.1.10:3778", "https://100.64.1.2:3778"],
      ticket,
      claimId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      deviceName: "Office",
      caPin,
    });
    expect(refreshRemoteMachines).toHaveBeenCalledOnce();
    expect(notifyRemoteRecovered).toHaveBeenCalledWith("studio");

    vi.clearAllMocks();
    await expect(
      redeemConnectScheme(payload, { localEnvironmentId: "office", deviceName: "Office" }),
    ).resolves.toEqual(local);
    expect(invoke).toHaveBeenCalledWith("remote_pair_connect", {
      name: "Studio",
      environmentId: "studio",
      routes: ["https://studio.trycloudflare.com"],
      ticket,
      claimId: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      deviceName: "Office",
      caPin: null,
    });
  });
});
