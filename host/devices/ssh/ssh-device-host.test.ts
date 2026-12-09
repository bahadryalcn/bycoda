import { describe, expect, it, vi } from "vitest";
import { DeviceAuthorityRevokedError, type DeviceEffectContext } from "../device-authority";
import { runnerBundleFromBytes, type SshSpawn } from "./ssh-bootstrap";
import { SshDeviceHost, type SshHostPorts } from "./ssh-device-host";
import { SshDeviceError } from "./ssh-endpoint";
import {
  ENDPOINT,
  REMOTE_DEVICE,
  fakeRemote,
  fakeRunnerHost,
  fakeSpawn,
  type FakeRemoteOptions,
  type FakeSshChild,
} from "./ssh-fakes.test-support";

const SOURCE = "ssh:0123456789abcdef";
const bundle = runnerBundleFromBytes(Buffer.from("// runner"));
const quiet = (child: FakeSshChild) =>
  child.stdout.write('{"t":"hello","v":1,"platform":"darwin","node":"v22.12.0"}\n');

function create(remote: ReturnType<typeof fakeRemote>, ports: Partial<SshHostPorts> = {}) {
  return new SshDeviceHost({
    sourceId: SOURCE,
    bundle: async () => bundle,
    findClient: () => "/usr/bin/ssh",
    spawn: remote.spawn,
    timing: { backoffMs: [5, 5, 5], idleMs: 60_000, recentMs: 60_000, authorityMs: 5_000 },
    sessionTiming: { handshakeMs: 500, pingMs: 5_000, missLimit: 2, graceMs: 30 },
    bootstrapTiming: { probeMs: 500, uploadMs: 500, finalizeMs: 500 },
    ...ports,
  });
}
async function connected(options: FakeRemoteOptions = {}, ports: Partial<SshHostPorts> = {}) {
  const remote = fakeRemote(options);
  const host = create(remote, ports);
  await host.setEndpoint(ENDPOINT);
  return { remote, host };
}
const sessionStarts = (remote: ReturnType<typeof fakeRemote>) =>
  remote.calls.filter((call) => call.command.startsWith("exec sh ")).length;
const allow: DeviceEffectContext = { authorized: () => true };
const actionFrames = (remote: ReturnType<typeof fakeRemote>) =>
  remote.sessions.flatMap((child) =>
    child.frames().filter((frame) => frame.t === "call" && frame.m === "action"),
  );

describe("connection state", () => {
  it("needs the desktop until it supplies the saved server", async () => {
    const remote = fakeRemote();
    const host = create(remote);
    expect(host.info()).toEqual({ state: "needsDesktop" });
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_NEEDS_DESKTOP/);
    expect(remote.calls).toHaveLength(0);
    await host.setEndpoint(ENDPOINT);
    expect(host.info().state).toBe("disconnected");
    await host.dispose();
  });

  it("connects on the first call and reuses the one session", async () => {
    const { remote, host } = await connected();
    await expect(host.list(allow)).resolves.toEqual({ devices: [REMOTE_DEVICE], errors: [] });
    await host.boot("emulator-5554", allow);
    await host.capture("emulator-5554", allow, { maxEdge: 640 });
    expect(sessionStarts(remote)).toBe(1);
    expect(remote.calls.filter((call) => call.command === "sh -s")).toHaveLength(2);
    expect(host.info().state).toBe("connected");
    await host.dispose();
  });

  it("reports the platforms the remote can drive after a status call", async () => {
    const { host } = await connected();
    await host.status();
    expect(host.info().platforms).toEqual({ ios: true, android: false });
    await host.dispose();
  });

  it("keeps a classified failure visible and stops retrying a permanent one", async () => {
    const remote = fakeRemote({
      failures: [
        { command: /^sh -s$/, code: 255, stderr: "dev@mac: Permission denied (publickey)." },
      ],
    });
    const host = create(remote);
    await host.setEndpoint(ENDPOINT);
    await expect(host.list()).rejects.toThrow(/DEVICE_SSH_AUTH/);
    expect(host.info()).toMatchObject({ state: "error", error: { code: "DEVICE_SSH_AUTH" } });
    const spawned = remote.calls.length;
    await expect(host.list()).rejects.toThrow(/DEVICE_SSH_AUTH/);
    expect(remote.calls).toHaveLength(spawned);
    await host.dispose();
  });

  it("an explicit connect clears a permanent failure and tries again", async () => {
    let denied = true;
    const remote = fakeRemote();
    const spawn: SshSpawn = (file, args, options) =>
      denied
        ? fakeSpawn((call) => call.child.finish(255, "Permission denied (publickey)")).spawn(
            file,
            args,
            options,
          )
        : remote.spawn(file, args, options);
    const host = create(remote, { spawn });
    await host.setEndpoint(ENDPOINT);
    await expect(host.connect()).rejects.toThrow(/DEVICE_SSH_AUTH/);
    denied = false;
    await host.connect();
    expect(host.info().state).toBe("connected");
    await host.dispose();
  });

  it("does not retry a changed host key", async () => {
    const remote = fakeRemote({
      failures: [{ command: /^sh -s$/, code: 255, stderr: "Host key verification failed." }],
    });
    const host = create(remote);
    await host.setEndpoint(ENDPOINT);
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_HOST_KEY/);
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_HOST_KEY/);
    expect(remote.calls).toHaveLength(1);
    await host.dispose();
  });

  it("reports a missing ssh client once and does not search again", async () => {
    const findClient = vi.fn(() => {
      throw new SshDeviceError("DEVICE_SSH_CLIENT_MISSING");
    });
    const { host } = await connected({}, { findClient });
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_CLIENT_MISSING/);
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_CLIENT_MISSING/);
    expect(findClient).toHaveBeenCalledTimes(1);
  });

  it("a changed endpoint ends the old session; the same one keeps it", async () => {
    const { remote, host } = await connected();
    await host.status();
    await host.setEndpoint({ ...ENDPOINT });
    expect(sessionStarts(remote)).toBe(1);
    expect(host.info().state).toBe("connected");
    await host.setEndpoint({ ...ENDPOINT, port: 2200 });
    expect(host.info().state).toBe("disconnected");
    expect(remote.sessions[0].signalCode ?? remote.sessions[0].exitCode).not.toBeNull();
    await host.dispose();
  });

  it("a disconnect during an open keeps the source disconnected", async () => {
    const children: FakeSshChild[] = [];
    const remote = fakeRemote({ rawSession: (child) => void children.push(child) });
    const host = create(remote);
    await host.setEndpoint(ENDPOINT);
    const connecting = host.connect().catch((error: unknown) => error);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await host.disconnect();
    quiet(children[0]);
    expect(await connecting).toBeInstanceOf(SshDeviceError);
    expect(host.info().state).toBe("disconnected");
    await host.dispose();
  });

  it("a failing open from an old endpoint does not touch the new endpoint's state", async () => {
    const children: FakeSshChild[] = [];
    const remote = fakeRemote({ rawSession: (child) => void children.push(child) });
    const host = create(remote);
    await host.setEndpoint(ENDPOINT);
    const connecting = host.connect().catch((error: unknown) => error);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    await host.setEndpoint({ ...ENDPOINT, port: 2200 });
    children[0].finish(255, "Connection refused");
    await connecting;
    expect(host.info()).toEqual({ state: "disconnected" });
    await host.dispose();
  });
});

describe("authority", () => {
  it("asserts authority before anything is sent", async () => {
    const { remote, host } = await connected();
    await expect(
      host.action("d", { type: "home" }, { authorized: () => false }),
    ).rejects.toBeInstanceOf(DeviceAuthorityRevokedError);
    expect(remote.calls).toHaveLength(0);
  });

  it("asserts authority again after the reply", async () => {
    const { host } = await connected();
    let checks = 0;
    // Before the send (1), after connecting (2) and after the reply (3).
    const effect: DeviceEffectContext = { authorized: () => ++checks < 3 };
    await expect(host.boot("emulator-5554", effect)).rejects.toBeInstanceOf(
      DeviceAuthorityRevokedError,
    );
    expect(checks).toBe(3);
    await host.dispose();
  });

  it("cancels the remote call when authority is lost while it runs", async () => {
    const hang = fakeRunnerHost({ action: vi.fn(() => new Promise<string>(() => {})) });
    const { remote, host } = await connected(
      { host: hang },
      {
        timing: { backoffMs: [5], idleMs: 60_000, recentMs: 60_000, authorityMs: 10 },
      },
    );
    let live = true;
    const pending = host.action(
      "emulator-5554",
      { type: "home" },
      { authorized: () => live },
      "scope",
    );
    const settled = pending.then(
      () => undefined,
      (cause: unknown) => cause,
    );
    await vi.waitFor(() => expect(actionFrames(remote)).toHaveLength(1));
    live = false;
    expect(await settled).toBeInstanceOf(DeviceAuthorityRevokedError);
    await vi.waitFor(() =>
      expect(remote.sessions[0].frames().some((frame) => frame.t === "cancel")).toBe(true),
    );
    await host.dispose();
  });

  it("lets the lease track the in-flight call", async () => {
    const { host } = await connected();
    let tracked = 0;
    const track = <T>(work: Promise<T>) => {
      tracked += 1;
      return work;
    };
    await host.action("emulator-5554", { type: "home" }, { authorized: () => true, track });
    expect(tracked).toBe(1);
    await host.dispose();
  });

  it("passes the stream abort signal as a cancel", async () => {
    const { remote, host } = await connected({
      host: fakeRunnerHost({
        streams: { read: vi.fn(() => new Promise(() => {})) },
      }),
    });
    const controller = new AbortController();
    const pending = host.streams.read("emulator-5554", undefined, allow, {
      signal: controller.signal,
    });
    const settled = pending.then(
      () => undefined,
      (cause: unknown) => cause,
    );
    await vi.waitFor(() =>
      expect(
        remote.sessions[0]
          .frames()
          .some((frame) => frame.t === "call" && frame.m === "streams.read"),
      ).toBe(true),
    );
    controller.abort(new Error("viewer left"));
    expect(await settled).toMatchObject({ message: "viewer left" });
    await vi.waitFor(() =>
      expect(remote.sessions[0].frames().some((frame) => frame.t === "cancel")).toBe(true),
    );
    await host.dispose();
  });

  it("forwards the admitted event of a touch", async () => {
    const { host } = await connected({
      host: fakeRunnerHost({
        sendTouch: vi.fn(
          async (_i: unknown, _l: unknown, _t: unknown, _e: unknown, admitted?: () => void) =>
            admitted?.(),
        ),
      }),
    });
    const admitted = vi.fn();
    await host.sendTouch(
      "emulator-5554",
      "lease",
      { phase: "down", x: 0.1, y: 0.2 },
      allow,
      admitted,
    );
    expect(admitted).toHaveBeenCalledTimes(1);
    await host.dispose();
  });
});

describe("losing the connection", () => {
  it("restores a lost connection with backoff while calls are recent", async () => {
    const { remote, host } = await connected();
    await host.status();
    remote.sessions[0].finish(255, "Connection reset by peer");
    await vi.waitFor(() => expect(sessionStarts(remote)).toBe(2));
    await vi.waitFor(() => expect(host.info().state).toBe("connected"));
    await host.dispose();
  });

  it("gives up after the last backoff attempt and reports the error", async () => {
    let down = false;
    const remote = fakeRemote();
    const failing = fakeSpawn((call) =>
      call.child.finish(255, "ssh: connect to host mac port 22: Connection refused"),
    );
    const spawn: SshSpawn = (file, args, options) =>
      down ? failing.spawn(file, args, options) : remote.spawn(file, args, options);
    const host = create(remote, { spawn });
    await host.setEndpoint(ENDPOINT);
    await host.status();
    down = true;
    remote.sessions[0].finish(255, "Connection reset by peer");
    // Three attempts (backoff [5, 5, 5]); the probe of each one fails as unreachable.
    await vi.waitFor(() => expect(failing.calls).toHaveLength(3));
    await vi.waitFor(() => expect(host.info().state).toBe("error"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(failing.calls).toHaveLength(3);
    await host.dispose();
  });

  it("answers calls with the last error until the backoff window passes", async () => {
    const remote = fakeRemote();
    const failing = fakeSpawn((call) =>
      call.child.finish(255, "ssh: connect to host mac port 22: Connection refused"),
    );
    const host = create(remote, {
      spawn: failing.spawn,
      timing: { backoffMs: [60_000], idleMs: 60_000, recentMs: 60_000, authorityMs: 5_000 },
    });
    await host.setEndpoint(ENDPOINT);
    await expect(host.list()).rejects.toThrow(/DEVICE_SSH_UNREACHABLE/);
    const spawned = failing.calls.length;
    for (let poll = 0; poll < 5; poll++)
      await expect(host.list()).rejects.toThrow(/DEVICE_SSH_UNREACHABLE/);
    expect(failing.calls).toHaveLength(spawned);
    // An explicit connect ignores the window.
    await expect(host.connect()).rejects.toThrow(/DEVICE_SSH_UNREACHABLE/);
    expect(failing.calls.length).toBeGreaterThan(spawned);
    await host.dispose();
  });

  it("never retries an authentication failure in the background", async () => {
    let denied = false;
    const remote = fakeRemote();
    const refusing = fakeSpawn((call) => call.child.finish(255, "Permission denied (publickey)"));
    const spawn: SshSpawn = (file, args, options) =>
      denied ? refusing.spawn(file, args, options) : remote.spawn(file, args, options);
    const host = create(remote, { spawn });
    await host.setEndpoint(ENDPOINT);
    await host.status();
    denied = true;
    remote.sessions[0].finish(255, "Connection reset by peer");
    await vi.waitFor(() => expect(refusing.calls).toHaveLength(1));
    await vi.waitFor(() => expect(host.info().error?.code).toBe("DEVICE_SSH_AUTH"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(refusing.calls).toHaveLength(1);
    await host.dispose();
  });

  it("does not reconnect when nothing needs the connection", async () => {
    const { remote, host } = await connected(
      {},
      {
        timing: { backoffMs: [5], idleMs: 60_000, recentMs: 0, authorityMs: 5_000 },
      },
    );
    await host.status();
    remote.sessions[0].finish(255, "Connection reset by peer");
    await vi.waitFor(() => expect(host.info().state).toBe("disconnected"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(sessionStarts(remote)).toBe(1);
    await host.dispose();
  });

  it("reconnects for a held lease even without recent calls", async () => {
    const hasHolders = vi.fn(async () => true);
    const { remote, host } = await connected(
      {},
      {
        hasHolders,
        timing: { backoffMs: [5], idleMs: 60_000, recentMs: 0, authorityMs: 5_000 },
      },
    );
    await host.status();
    remote.sessions[0].finish(255, "Connection reset by peer");
    await vi.waitFor(() => expect(sessionStarts(remote)).toBe(2));
    await host.dispose();
  });

  it("fails an in-flight mutation as unknown and never replays it after reconnecting", async () => {
    const { remote, host } = await connected({ rawSession: quiet });
    const pending = host.action("emulator-5554", { type: "home" }, allow);
    const settled = pending.then(
      () => undefined,
      (cause: unknown) => cause,
    );
    await vi.waitFor(() => expect(actionFrames(remote)).toHaveLength(1));
    remote.sessions[0].finish(255, "Connection reset by peer");
    expect(await settled).toMatchObject({ code: "DEVICE_SSH_DISCONNECTED" });
    // The backoff reconnect opens a second session, which only ever sees new calls.
    await vi.waitFor(() => expect(sessionStarts(remote)).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(actionFrames(remote)).toHaveLength(1);
    await host.dispose();
  });
});

describe("idle and shutdown", () => {
  it("closes an idle session and releases the remote devices", async () => {
    const runner = fakeRunnerHost();
    const { host } = await connected(
      { host: runner },
      {
        timing: { backoffMs: [5], idleMs: 25, recentMs: 60_000, authorityMs: 5_000 },
      },
    );
    await host.status();
    await vi.waitFor(() => expect(host.info().state).toBe("disconnected"));
    expect(runner.dispose).toHaveBeenCalledTimes(1);
  });

  it("dispose ends the session and refuses later calls", async () => {
    const runner = fakeRunnerHost();
    const { host } = await connected({ host: runner });
    await host.status();
    await host.dispose();
    expect(runner.dispose).toHaveBeenCalledTimes(1);
    await expect(host.status()).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
  });
});
