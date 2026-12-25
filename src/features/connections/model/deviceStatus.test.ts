import { describe, expect, it } from "vitest";
import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import { formatDate } from "../../../shared/i18n";
import {
  awayReadiness,
  computerStatus,
  devicesSummary,
  phoneAwayReadiness,
  phoneStatus,
  phoneUnused,
  type ComputerHealth,
} from "./deviceStatus";
import type { MachineRoute, MachineRoutes } from "./machineRoutes";
import type { PhoneAccess } from "./phonePairingTypes";
import {
  INITIAL_CONNECTION,
  RECONNECT_GRACE_MS,
  reduceConnection,
  type RemoteConnectionState,
} from "./remoteConnection";

const NOW = new Date(2026, 11, 25, 21, 40).getTime();
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const route = (kind: MachineRoute["kind"], patch: Partial<MachineRoute> = {}): MachineRoute => ({
  address: kind,
  kind,
  source: "saved",
  enabled: true,
  ...patch,
});
const routes = (list: MachineRoute[], patch: Partial<MachineRoutes> = {}): MachineRoutes => ({
  prefer: "saved",
  routes: list,
  ...patch,
});
const mac = { name: "Mac", isLocal: false, hasSsh: true };
const health = (
  connection: RemoteConnectionState,
  patch: Partial<ComputerHealth> = {},
): ComputerHealth => ({ enabled: true, autoReconnect: true, connection, ...patch });
const time = (at: number) => formatDate(at, { hour: "2-digit", minute: "2-digit" });
const NO_TAILSCALE: MobileAccessStatus = { state: "unavailable", addresses: [] };

describe("computer status", () => {
  it.each([
    ["tailscale", "Connected · Tailscale", "Connected over Tailscale."],
    ["lan", "Connected · Home network", "Connected over your home network."],
    ["tunnel", "Connected · Public link", "Connected through a public link."],
    ["name", "Connected", "Connected."],
  ] as const)("says it is connected over %s", (kind, label, sentence) => {
    const status = computerStatus(
      { ...mac, routes: routes([route(kind)], { active: kind }) },
      health({ status: "connected", lastSeen: NOW }),
      NOW,
    );
    expect(status).toMatchObject({ state: "connected", online: true, label, sentence });
    expect(status.action).toBeUndefined();
  });

  it("never says Connected while the tunnel of a connected computer is dropping", () => {
    const at = (age: number, status: "connecting" | "unreachable") =>
      computerStatus(
        { ...mac, routes: routes([route("tailscale")], { active: "tailscale" }) },
        health({ status, lastSeen: NOW - age, error: "ssh: connect timed out" }),
        NOW,
      );
    const dropped = at(5_000, "connecting");
    expect(dropped).toMatchObject({
      state: "connecting",
      online: false,
      label: "Connecting",
      changesAt: NOW - 5_000 + RECONNECT_GRACE_MS,
    });
    // After the grace the words stay put while attempts alternate with failures.
    for (const status of ["connecting", "unreachable"] as const)
      expect(at(15 * MINUTE, status)).toMatchObject({
        state: "not-answering",
        online: false,
        label: `Not answering since ${time(NOW - 15 * MINUTE)}`,
        hint: "It may be asleep or off. bycoda keeps trying.",
        action: "try-now",
        detail: "ssh: connect timed out",
      });
  });

  it("leaves Connected as soon as the shared connection state hears the tunnel end", () => {
    const connected = reduceConnection(INITIAL_CONNECTION, { type: "ok", at: NOW - 1_000 });
    const dropped = reduceConnection(connected, {
      type: "tunnel-exit",
      exitCode: 255,
      stderr: "",
      at: NOW,
    });
    expect(computerStatus(mac, health(connected), NOW).state).toBe("connected");
    expect(computerStatus(mac, health(dropped), NOW)).toMatchObject({
      state: "connecting",
      online: false,
    });
  });

  it("is Connecting on the first attempt, and Not answering without a time when it failed", () => {
    expect(computerStatus(mac, health({ status: "connecting" }), NOW).label).toBe("Connecting");
    expect(
      computerStatus(mac, health({ status: "unreachable", error: "no route" }), NOW),
    ).toMatchObject({ state: "not-answering", label: "Not answering", action: "try-now" });
  });

  it("does not promise another try when reconnecting is off, and dates an older silence", () => {
    const status = computerStatus(
      mac,
      health({ status: "unreachable", lastSeen: NOW - 1_000 }, { autoReconnect: false }),
      NOW,
    );
    expect(status).toMatchObject({ state: "not-answering", hint: "It may be asleep or off." });
    const old = computerStatus(
      mac,
      health({ status: "unreachable", lastSeen: NOW - 2 * DAY }),
      NOW,
    );
    expect(old.label).toContain("23");
  });

  it("says when the computer is on but bycoda is not running there", () => {
    expect(
      computerStatus(mac, health({ status: "host-not-running", lastSeen: NOW - DAY }), NOW).hint,
    ).toBe("The computer is on, but bycoda is not running there.");
  });

  it.each([
    ["needs-auth", "Sign in needed", "sign-in"],
    ["host-key", "Review needed", "review"],
    ["connection-blocked", "Connection refused", "try-now"],
    ["identity-mismatch", "Identity changed", undefined],
  ] as const)("%s needs the owner at once, inside the grace too", (status, label, action) => {
    const shown = computerStatus(mac, health({ status, lastSeen: NOW - 1 }), NOW);
    expect(shown).toMatchObject({ state: "needs-you", online: false, label });
    expect(shown.action).toBe(action);
  });

  it("offers no SSH step to a computer without SSH", () => {
    const direct = { ...mac, hasSsh: false };
    expect(computerStatus(direct, health({ status: "needs-auth" }), NOW).action).toBeUndefined();
    expect(computerStatus(direct, health({ status: "host-key" }), NOW).action).toBeUndefined();
    expect(computerStatus(direct, health({ status: "outdated-host" }), NOW).action).toBeUndefined();
  });

  it("asks to pair again only when this computer's access was refused", () => {
    const refused = reduceConnection(INITIAL_CONNECTION, {
      type: "failure",
      error: "[RPC_AUTHORIZATION] unauthorized",
      at: NOW,
    });
    expect(computerStatus(mac, health(refused), NOW)).toMatchObject({
      state: "needs-you",
      action: "pair-again",
    });
  });

  it("asks for an update while it stays connected", () => {
    for (const shown of [
      computerStatus(mac, health({ status: "outdated-host" }, { version: "0.7.80" }), NOW),
      computerStatus(mac, health({ status: "connected" }, { probed: "update" }), NOW),
    ])
      expect(shown).toMatchObject({
        state: "needs-you",
        online: true,
        label: "Update needed",
        action: "update",
      });
  });

  it("stays connected without a coding agent, and says so", () => {
    expect(
      computerStatus(mac, health({ status: "connected" }, { probed: "provider" }), NOW),
    ).toMatchObject({
      state: "connected",
      sentence: "Connected, but no coding agent is installed there.",
    });
  });

  it("is Off whatever else is known", () => {
    expect(
      computerStatus(mac, health({ status: "connected" }, { enabled: false }), NOW),
    ).toMatchObject({ state: "off", online: false, label: "Off" });
  });

  it("shows this computer as running only while its own host answers", () => {
    const local = { name: "BAB", isLocal: true, hasSsh: false };
    expect(computerStatus(local, health({ status: "connected" }), NOW)).toMatchObject({
      online: true,
      label: "This computer",
    });
    expect(
      computerStatus({ ...local, name: "This computer" }, health({ status: "connected" }), NOW)
        .label,
    ).toBe("Running");
    expect(computerStatus(local, health({ status: "connecting" }), NOW).label).toBe("Starting");
    expect(
      computerStatus(local, health({ status: "unreachable", lastSeen: NOW - DAY }), NOW),
    ).toMatchObject({ state: "not-answering", online: false, action: "start-host" });
  });
});

describe("away from home", () => {
  it.each([
    ["Tailscale", routes([route("lan"), route("tailscale")], { tailscaleHere: true }), true],
    ["an older desktop", routes([route("tailscale")]), true],
    ["a public link", routes([route("tunnel")]), true],
    [
      "a public Host URL",
      routes([route("lan"), route("url", { address: "bycoda.example.com" })]),
      true,
    ],
    ...["mac.local", "mac", "nas.home.arpa", "169.254.3.4", "[fd00"].map(
      (address) =>
        [`a Host URL at ${address}`, routes([route("url", { address })]), undefined] as const,
    ),
    ["the home network only", routes([route("lan")], { tailscaleHere: true }), false],
    ["Tailscale turned off here", routes([route("tailscale")], { tailscaleHere: false }), false],
    [
      "a Tailscale address that is off",
      routes([route("lan"), route("tailscale", { enabled: false })]),
      false,
    ],
    ["a name nobody could look up", routes([route("name")]), undefined],
  ] as const)("with %s", (_name, value, works) => {
    expect(awayReadiness("Mac", value)?.works).toBe(works);
  });

  it("names the computer where Tailscale is missing", () => {
    const lan = [route("lan")];
    expect(awayReadiness("Mac", routes(lan, { tailscaleHere: true }))?.sentence).toContain(
      "Tailscale on Mac",
    );
    expect(awayReadiness("Mac", routes(lan, { tailscaleHere: false }))?.sentence).toContain(
      "on both computers",
    );
    expect(
      awayReadiness("Mac", routes([route("tailscale")], { tailscaleHere: false }))?.sentence,
    ).toContain("Tailscale on this computer");
  });

  it("does not ask for Tailscale on a computer whose Tailscale address is turned off here", () => {
    const off = [route("lan"), route("tailscale", { enabled: false })];
    expect(awayReadiness("Mac", routes(off, { tailscaleHere: true }))).toEqual({
      works: false,
      sentence:
        "Works on your home network only. Its Tailscale address is turned off here, under Addresses.",
    });
  });
});

describe("phones away from home", () => {
  const ready: MobileAccessStatus = { state: "ready" };
  const off: MobileAccessStatus = { state: "setup-required" };
  const failed: MobileAccessStatus = { state: "unavailable", addresses: ["100.64.0.1"] };
  it.each<[string, PhoneAccess, boolean, string]>([
    ["Tailscale is open to phones", { lan: ready, tailscale: ready }, true, "when the phone has"],
    ["it is off for phones", { lan: ready, tailscale: off }, false, "choose Use Tailscale too"],
    ["it could not open", { lan: ready, tailscale: failed }, false, "choose Use Tailscale too"],
    [
      "Tailscale is off here",
      { lan: ready, tailscale: NO_TAILSCALE },
      false,
      "Turn on Tailscale on this computer",
    ],
    ["no phone may connect", { lan: off, tailscale: NO_TAILSCALE }, false, "not allowed"],
  ])("when %s", (_name, access, works, sentence) => {
    const away = phoneAwayReadiness(access, false);
    expect(away?.works).toBe(works);
    expect(away?.sentence).toContain(sentence);
  });

  it("says nothing it does not know, and needs no Tailscale over a public link", () => {
    expect(phoneAwayReadiness(undefined, false)).toBeUndefined();
    expect(phoneAwayReadiness({ lan: ready }, false)).toBeUndefined();
    expect(phoneAwayReadiness({ lan: ready, tailscale: NO_TAILSCALE }, true)).toEqual({
      works: true,
      sentence: "Works away from home.",
    });
  });
});

describe("phone status", () => {
  it("says only when the phone was last here", () => {
    expect(phoneStatus(NOW - MINUTE, NOW)).toMatchObject({ online: true, label: "Active now" });
    expect(phoneStatus(NOW - 2 * 60 * MINUTE, NOW)).toMatchObject({
      state: "idle",
      online: false,
      label: "Active 2 hours ago",
    });
    expect(phoneStatus(undefined, NOW).label).toBe("Not used yet");
  });

  it("counts a phone as unused after 14 days", () => {
    expect(phoneUnused(NOW - 13 * DAY, NOW)).toBe(false);
    expect(phoneUnused(NOW - 14 * DAY, NOW)).toBe(true);
    expect(phoneUnused(undefined, NOW)).toBe(false);
  });
});

describe("page sentence", () => {
  const computer = (
    name: string,
    connection: RemoteConnectionState,
    patch: { isLocal?: boolean; away?: boolean; enabled?: boolean } = {},
  ) => ({
    name,
    isLocal: Boolean(patch.isLocal),
    away: patch.away === undefined ? undefined : { works: patch.away },
    status: computerStatus(
      { name, isLocal: Boolean(patch.isLocal), hasSsh: true },
      health(connection, { enabled: patch.enabled ?? true }),
      NOW,
    ),
  });
  const here = computer("BAB", { status: "connected" }, { isLocal: true });
  const up = { status: "connected" } as const;
  const down = { status: "unreachable", lastSeen: NOW - DAY } as const;

  it.each([
    [
      "the local host is down",
      [computer("BAB", down, { isLocal: true }), computer("Mac", down)],
      "The host on this computer is not running.",
    ],
    ["one needs the owner", [here, computer("Mac", { status: "needs-auth" })], "Mac asks for"],
    [
      "one is outdated",
      [here, computer("Mac", { status: "outdated-host" })],
      "Mac needs an update.",
    ],
    [
      "several need the owner",
      [here, computer("Mac", { status: "needs-auth" }), computer("PC", { status: "host-key" })],
      "2 computers need you.",
    ],
    ["one is silent", [here, computer("Mac", down), computer("PC", up)], "Mac is not answering."],
    [
      "one is silent and another only needs an update",
      [here, computer("PC", { status: "outdated-host" }), computer("Mac", down)],
      "Mac is not answering.",
    ],
    [
      "several are silent",
      [here, computer("Mac", down), computer("PC", down)],
      "2 computers are not answering.",
    ],
    ["one connects", [here, computer("Mac", { status: "connecting" })], "Connecting to Mac…"],
    [
      "one is home only",
      [here, computer("Mac", up, { away: false }), computer("PC", up, { away: true })],
      "Everything is connected, but Mac works at home only.",
    ],
    [
      "all work away",
      [here, computer("Mac", up, { away: true })],
      "Everything is connected and works away from home.",
    ],
    ["away is unknown", [here, computer("Mac", up)], "Everything is connected."],
    [
      "the others are off",
      [here, computer("Mac", up, { enabled: false })],
      "Your other computers are turned off here.",
    ],
  ])("when %s", (_name, computers, expected) => {
    expect(devicesSummary(computers, [{ away: { works: true } }])).toContain(expected);
  });

  it("claims that everything works away only when the phones do too", () => {
    const computers = [here, computer("Mac", up, { away: true })];
    const works = { away: { works: true } };
    expect(devicesSummary(computers, [])).toContain("works away from home");
    expect(devicesSummary(computers, [works, {}])).toBe("Everything is connected.");
    const away = phoneAwayReadiness({ lan: { state: "ready" }, tailscale: NO_TAILSCALE }, false);
    expect(devicesSummary(computers, [works, { away }])).toBe(
      "Everything is connected, but phones work at home only. Turn on Tailscale on this computer.",
    );
  });

  it("speaks of phones, or how to start, without another computer", () => {
    expect(devicesSummary([here], [{}, {}])).toBe("2 phones are paired with this computer.");
    expect(devicesSummary([here], [])).toBe("Add a computer or phone to use bycoda from anywhere.");
  });
});
