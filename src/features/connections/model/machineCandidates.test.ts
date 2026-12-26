import type { Computer } from "@bycoda/account-contracts";
import { expect, it } from "vitest";
import {
  addWay,
  cannotAddNow,
  candidateFromComputer,
  hostOf,
  isComputerToAdd,
  mergeMachineCandidates,
  parseSshEntry,
  sshAddPlan,
  sshEntryText,
  type MachineCandidate,
} from "./machineCandidates";
import type { RemoteMachine } from "./protocol";

const NOW = Date.parse("2026-11-15T12:00:00Z");
const computer = (patch: Partial<Computer> = {}): Computer => ({
  deviceId: "d1",
  name: "Studio",
  platform: "macos",
  environmentId: "env-1",
  routes: [{ endpoint: "https://abc.trycloudflare.com" }],
  lastSeenAt: "2026-11-15T11:55:00Z",
  updatedAt: "2026-11-15T11:55:00Z",
  ...patch,
});
const native = (patch: Partial<MachineCandidate> = {}): MachineCandidate => ({
  key: "ssh:box",
  name: "box",
  sources: ["ssh-config"],
  routes: [{ address: "box", kind: "name" }],
  alreadyAdded: false,
  ...patch,
});
const saved = (patch: Partial<RemoteMachine> = {}): RemoteMachine => ({
  id: "m1",
  name: "Saved",
  endpoint: "ssh://me@elsewhere",
  environmentId: "env-saved",
  ...patch,
});

it("reads hosts from urls, ssh targets and bracketed addresses", () => {
  expect(hostOf("https://ABC.trycloudflare.com:443/x")).toBe("abc.trycloudflare.com");
  expect(hostOf("me@Box.local:22")).toBe("box.local");
  expect(hostOf("[fe80::1]:22")).toBe("fe80::1");
  expect(hostOf("me@100.64.0.5")).toBe("100.64.0.5");
});

it("turns an account computer into a candidate with classified routes and online state", () => {
  const candidate = candidateFromComputer(
    computer({
      routes: [
        { endpoint: "http://192.168.1.20:3776", lanKey: "a".repeat(43) },
        { endpoint: "http://100.101.2.3:3776" },
        { endpoint: "https://abc.trycloudflare.com" },
      ],
    }),
    NOW,
  );
  expect(candidate.routes.map((route) => route.kind)).toEqual(["lan", "tailscale", "tunnel"]);
  expect(candidate.online).toBe(true);
  expect(candidate.os).toBe("macos");
  expect(candidateFromComputer(computer({ lastSeenAt: "2026-11-15T10:00:00Z" }), NOW).online).toBe(
    false,
  );
  expect(candidateFromComputer(computer({ platform: "android" }), NOW)).toMatchObject({
    group: "mobile",
    os: undefined,
  });
});

it("merges one machine seen by account and tailscale by environment id, then address", () => {
  const account = candidateFromComputer(
    computer({ routes: [{ endpoint: "http://100.101.2.3:3776" }] }),
    NOW,
  );
  const peer = native({
    key: "ts:studio",
    name: "studio",
    sources: ["tailscale"],
    routes: [{ address: "100.101.2.3", kind: "tailscale" }],
    online: true,
  });
  const merged = mergeMachineCandidates({ account: [account], native: [peer], saved: [] });
  expect(merged).toHaveLength(1);
  expect(merged[0]).toMatchObject({ name: "Studio", environmentId: "env-1", online: true });
  expect(merged[0]?.sources).toEqual(["account", "tailscale"]);
  expect(merged[0]?.routes).toHaveLength(1);
});

it("does not merge machines with different environment ids that share an address", () => {
  const a = candidateFromComputer(
    computer({ routes: [{ endpoint: "http://100.101.2.3:3776" }] }),
    NOW,
  );
  const b = native({
    key: "servers:x",
    name: "other",
    sources: ["servers"],
    environmentId: "env-2",
    routes: [{ address: "100.101.2.3", kind: "tailscale" }],
  });
  expect(mergeMachineCandidates({ account: [a], native: [b], saved: [] })).toHaveLength(2);
});

it("merges by ssh host when there is no stronger identity", () => {
  const merged = mergeMachineCandidates({
    account: [],
    native: [
      native(),
      native({
        key: "kh:box",
        sources: ["known-hosts"],
        routes: [{ address: "BOX", kind: "name" }],
      }),
    ],
    saved: [],
  });
  expect(merged).toHaveLength(1);
  expect(merged[0]?.sources).toEqual(["ssh-config", "known-hosts"]);
});

it("sorts online first, then account, tailscale and config-only, then by name", () => {
  const merged = mergeMachineCandidates({
    account: [
      candidateFromComputer(computer({ name: "Zed", environmentId: "e-z" }), NOW),
      candidateFromComputer(
        computer({ name: "Idle", environmentId: "e-i", lastSeenAt: "2026-11-14T00:00:00Z" }),
        NOW,
      ),
    ],
    native: [
      native({ key: "a", name: "alpha", routes: [{ address: "alpha", kind: "name" }] }),
      native({
        key: "ts",
        name: "beta",
        sources: ["tailscale"],
        online: true,
        routes: [{ address: "100.64.0.9", kind: "tailscale" }],
      }),
    ],
    saved: [],
  });
  expect(merged.map((machine) => machine.name)).toEqual(["Zed", "beta", "Idle", "alpha"]);
});

it("marks candidates already saved by environment id or ssh host", () => {
  const merged = mergeMachineCandidates({
    account: [candidateFromComputer(computer(), NOW)],
    native: [native()],
    saved: [
      saved({ environmentId: "env-1" }),
      saved({ id: "m2", environmentId: "e2", ssh: { target: "me@box", remotePort: 3774 } }),
    ],
  });
  expect(merged.map((machine) => machine.alreadyAdded)).toEqual([true, true]);
  expect(
    mergeMachineCandidates({ account: [], native: [native()], saved: [saved()] })[0]?.alreadyAdded,
  ).toBe(false);
});

it("plans an SSH add only from native routes", () => {
  const accountOnly = mergeMachineCandidates({
    account: [
      candidateFromComputer(computer({ routes: [{ endpoint: "http://10.0.0.5:3776" }] }), NOW),
    ],
    native: [],
    saved: [],
  })[0]!;
  expect(sshAddPlan(accountOnly)).toBeNull();
  const both = mergeMachineCandidates({
    account: [],
    native: [
      native({
        sshUser: "me",
        routes: [
          { address: "100.64.0.9", kind: "tailscale" },
          { address: "box", kind: "name" },
        ],
      }),
    ],
    saved: [],
  })[0]!;
  expect(sshAddPlan(both)).toEqual({ target: "me@box", alternate: "me@100.64.0.9", name: "box" });
});

it("plans a ported route as host and SSH port, with a second address only on that port", () => {
  const plan = (routes: MachineCandidate["routes"]) =>
    sshAddPlan(
      mergeMachineCandidates({ account: [], native: [native({ routes })], saved: [] })[0]!,
    );
  expect(
    plan([
      { address: "box:2222", kind: "name" },
      { address: "100.64.0.9", kind: "tailscale" },
      { address: "[fd7a::9]:2222", kind: "lan" },
    ]),
  ).toEqual({ target: "box", alternate: "fd7a::9", name: "box", port: 2222 });
  // An alias leaves the port to SSH config, so the resolved address on another port is no twin.
  expect(
    plan([
      { address: "box", kind: "name" },
      { address: "10.0.0.5:2222", kind: "lan" },
    ]),
  ).toEqual({ target: "box", alternate: null, name: "box" });
});

it("shows a Tailscale peer once when an SSH source uses its short name", () => {
  // The Rust merge returns one native row: the peer's routes plus the short name SSH vouched for.
  const machines = mergeMachineCandidates({
    account: [
      candidateFromComputer(
        computer({ routes: [{ endpoint: "https://jane-mbp.tail.ts.net" }] }),
        NOW,
      ),
    ],
    native: [
      native({
        key: "node-id",
        name: "Jane MacBook Pro",
        sources: ["tailscale", "known-hosts"],
        routes: [
          { address: "jane-mbp.tail.ts.net", kind: "tailscale" },
          { address: "100.64.0.9", kind: "tailscale" },
          { address: "jane-mbp", kind: "name" },
        ],
      }),
      native({
        key: "jane-mbp",
        name: "jane-mbp",
        routes: [{ address: "jane-mbp", kind: "name" }],
      }),
    ],
    saved: [],
  });
  expect(machines).toHaveLength(1);
  expect(machines[0]!.sources).toEqual(["account", "tailscale", "known-hosts", "ssh-config"]);
  expect(sshAddPlan(machines[0]!)).toMatchObject({
    target: "jane-mbp",
    alternate: "jane-mbp.tail.ts.net",
  });
});

it("joins an account computer with the SSH entry on its home-network address", () => {
  const machines = mergeMachineCandidates({
    account: [
      candidateFromComputer(
        computer({
          name: "bab",
          environmentId: "env-bab",
          routes: [{ endpoint: "http://192.168.2.108:61882", lanKey: "a".repeat(64) }],
        }),
        NOW,
      ),
    ],
    native: [
      native({
        key: "known:192.168.2.108",
        name: "192.168.2.108",
        sources: ["known-hosts", "ssh-config"],
        sshUser: "kraba",
        routes: [{ address: "192.168.2.108", kind: "lan" }],
      }),
    ],
    saved: [],
  });
  expect(machines).toHaveLength(1);
  expect(machines[0]!.sources).toEqual(["account", "known-hosts", "ssh-config"]);
  expect(sshAddPlan(machines[0]!)).toEqual({
    target: "kraba@192.168.2.108",
    alternate: null,
    name: "bab",
    environmentId: "env-bab",
  });
});

const found = (native: MachineCandidate[], account: Computer[] = []) =>
  mergeMachineCandidates({
    account: account.map((entry) => candidateFromComputer(entry, NOW)),
    native,
    saved: [],
  })[0]!;

it("adds a signed-in computer through the account, with or without a tunnel, before SSH", () => {
  const byAccount = {
    way: "account",
    plan: { deviceId: "d1", environmentId: "env-1", name: "Studio" },
  };
  expect(addWay(found([], [computer({ routes: [] })]))).toEqual(byAccount);
  const withSsh = native({ environmentId: "env-1", sshUser: "me" });
  expect(addWay(found([withSsh], [computer()]))).toEqual(byAccount);
  // It has not been heard from: SSH may still reach it, and without SSH asking is all there is.
  const quiet = computer({ lastSeenAt: "2026-11-10T00:00:00Z" });
  expect(addWay(found([withSsh], [quiet]))).toMatchObject({
    way: "ssh",
    plan: { target: "me@box", environmentId: "env-1" },
  });
  expect(addWay(found([], [quiet]))).toEqual(byAccount);
});

it("asks for the user name or a copied link when a found computer does not say how to reach it", () => {
  expect(addWay(found([native()]))).toMatchObject({ way: "ssh", needsUser: false });
  const tailscale = native({
    sources: ["tailscale"],
    routes: [{ address: "100.64.0.5", kind: "tailscale" }],
  });
  expect(addWay(found([tailscale]))).toMatchObject({ way: "ssh", needsUser: true });
  // It answers bycoda directly, so it is asked instead of the owner typing a user name.
  const directRoutes = [{ url: "https://100.64.0.5:3778", kind: "tailscale" }];
  const nearby = { way: "nearby", plan: { name: "box", routes: ["https://100.64.0.5:3778"] } };
  expect(addWay(found([{ ...tailscale, directRoutes }]))).toEqual(nearby);
  // Online in Tailscale, but no SSH server answered.
  expect(addWay(found([{ ...tailscale, sshReachable: false }]))).toEqual({ way: "link" });
  expect(addWay(found([{ ...tailscale, directRoutes, sshReachable: true }]))).toEqual(nearby);
  // SSH that is already set up here needs nobody at the other computer.
  expect(addWay(found([native({ directRoutes })]))).toMatchObject({ way: "ssh" });
});

it("lists computers another Tailscale user shared after the owner's own", () => {
  const entry = (name: string, address: string, group?: "shared") =>
    native({
      key: name,
      name,
      sources: ["tailscale"],
      routes: [{ address, kind: "tailscale" }],
      online: true,
      group,
    });
  const list = mergeMachineCandidates({
    native: [entry("Reception", "100.64.0.20", "shared"), entry("Studio", "100.64.0.12")],
    account: [],
    saved: [],
  });
  expect(list.map((machine) => machine.name)).toEqual(["Studio", "Reception"]);
});

it("offers a computer that is off only when something here can reach it later", () => {
  const off = native({
    sources: ["tailscale"],
    routes: [{ address: "100.64.0.5", kind: "tailscale" }],
    online: false,
  });
  expect(cannotAddNow(found([off]))).toBe(true);
  expect(cannotAddNow(found([native({ online: false })]))).toBe(false);
  expect(cannotAddNow(found([{ ...off, online: true }]))).toBe(false);
});

it("lists computers, not phones or old SSH hosts", () => {
  expect(isComputerToAdd(native())).toBe(true);
  expect(isComputerToAdd(native({ sources: ["known-hosts"] }))).toBe(false);
  expect(isComputerToAdd(native({ sources: ["servers"] }))).toBe(false);
  expect(isComputerToAdd(native({ sources: ["known-hosts", "tailscale"] }))).toBe(true);
  expect(isComputerToAdd(native({ sources: ["tailscale"], group: "mobile" }))).toBe(false);
});

it.each([
  ["me@box", { target: "me@box" }],
  ["me@box:2222", { target: "me@box", port: 2222 }],
  ["me@[fe80::1]:2222", { target: "me@fe80::1", port: 2222 }],
  ["box", { target: "box" }],
])("reads %s as typed and shows it the same way again", (text, plan) => {
  expect(parseSshEntry(text)).toEqual(plan);
  expect(sshEntryText(plan)).toBe(text);
});

it("ranks LAN candidates alongside Tailscale, merges directRoutes, and keeps LAN-only rows SSH-free", () => {
  const caPin = `sha256/${"A".repeat(43)}=`;
  const lanCandidate: MachineCandidate = {
    key: "env-lan",
    name: "Workstation",
    os: "windows",
    online: true,
    sources: ["lan"],
    routes: [
      { address: "192.168.1.22", kind: "lan" },
      { address: "100.64.0.12", kind: "tailscale" },
    ],
    directRoutes: [
      { url: "https://192.168.1.22:3778", kind: "lan", caPin },
      { url: "https://100.64.0.12:3778", kind: "tailscale", caPin },
    ],
    environmentId: "env-lan",
    alreadyAdded: false,
  };
  const tailscaleProbe: MachineCandidate = {
    key: "ts:workstation",
    name: "workstation",
    os: "windows",
    online: true,
    sources: ["tailscale"],
    routes: [{ address: "100.64.0.12", kind: "tailscale" }],
    directRoutes: [{ url: "https://100.64.0.12:3778", kind: "tailscale" }],
    alreadyAdded: false,
  };
  const lanOnly = mergeMachineCandidates({ account: [], native: [lanCandidate], saved: [] })[0]!;
  expect(sshAddPlan(lanOnly)).toBeNull();
  expect(lanOnly.directRoutes).toEqual(lanCandidate.directRoutes);

  // Merging Tailscale probe without caPin preserves the LAN caPin and orders LAN before Tailscale.
  const merged = mergeMachineCandidates({
    account: [],
    native: [tailscaleProbe, lanCandidate],
    saved: [],
  });
  expect(merged).toHaveLength(1);
  expect(merged[0]?.sources).toEqual(["tailscale", "lan"]);
  expect(merged[0]?.directRoutes).toEqual([
    { url: "https://192.168.1.22:3778", kind: "lan", caPin },
    { url: "https://100.64.0.12:3778", kind: "tailscale", caPin },
  ]);
});
