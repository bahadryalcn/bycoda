import { describe, expect, it, vi } from "vitest";
import { HostDomainRefusalError } from "../../domains/context";
import { MAX_FRAME_BYTES, encodeFrame } from "./ssh-protocol";
import { SshSession, type SshSessionPorts } from "./ssh-session";
import {
  ENDPOINT,
  REMOTE_DEVICE,
  fakeRemote,
  fakeRunnerHost,
  type FakeSshChild,
} from "./ssh-fakes.test-support";

const HELLO = encodeFrame({ t: "hello", v: 1, platform: "darwin", node: "v22.12.0" });
const TIMING = { handshakeMs: 500, pingMs: 15, missLimit: 2, graceMs: 30 };
/** Pings stay out of the way unless a test is about liveness. */
const SLOW = { ...TIMING, pingMs: 5000 };
const open = (remote: ReturnType<typeof fakeRemote>, timing: SshSessionPorts["timing"] = SLOW) =>
  SshSession.open({
    sshPath: "ssh",
    endpoint: ENDPOINT,
    spawn: remote.spawn,
    hex: "0123456789ab",
    timing,
  });
const callFrames = (child: FakeSshChild) => child.frames().filter((frame) => frame.t === "call");
const quiet = (child: FakeSshChild) => child.stdout.write(HELLO);

describe("handshake", () => {
  it("ignores shell profile noise before the hello frame", async () => {
    const remote = fakeRemote({
      noise: ["Welcome to macOS", "{ not json", '{"t":"result","id":1}', "$ "],
    });
    const session = await open(remote);
    expect(session.isOpen).toBe(true);
    expect(session.remotePlatform).toBe("darwin");
    await expect(session.call("list", [], { timeoutMs: 1000 })).resolves.toMatchObject({
      devices: [REMOTE_DEVICE],
    });
    expect(remote.calls[0].command).toBe("exec sh .bycoda/device-host/start-0123456789ab");
    await session.dispose();
  });

  it("refuses a runner that speaks another protocol", async () => {
    const remote = fakeRemote({
      rawSession: (child) =>
        child.stdout.write(encodeFrame({ t: "hello", v: 99, platform: "darwin", node: "v22" })),
    });
    await expect(open(remote)).rejects.toThrow(/DEVICE_SSH_BOOTSTRAP/);
  });

  it.each([
    ["Host key verification failed.", 255, "DEVICE_SSH_HOST_KEY"],
    ["dev@mac: Permission denied (publickey).", 255, "DEVICE_SSH_AUTH"],
    ["ssh: connect to host mac port 22: Connection refused", 255, "DEVICE_SSH_UNREACHABLE"],
    ["node: command not found", 127, "DEVICE_SSH_BOOTSTRAP"],
  ])("classifies an exit before hello: %s", async (stderr, code, expected) => {
    const remote = fakeRemote({ rawSession: (child) => child.finish(code, stderr) });
    await expect(open(remote)).rejects.toThrow(new RegExp(expected));
  });

  it("reads a silent server as unreachable after the handshake deadline", async () => {
    const remote = fakeRemote({ rawSession: () => {} });
    await expect(open(remote, { ...TIMING, handshakeMs: 25 })).rejects.toThrow(
      /DEVICE_SSH_UNREACHABLE/,
    );
    expect(remote.sessions[0].signalCode).not.toBeNull();
  });
});

describe("framing limits", () => {
  it("ends the session on a line larger than the frame cap", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote);
    const closed = vi.fn();
    session.onClose = closed;
    const pending = session.call("capture", ["d"], { timeoutMs: 2000 });
    remote.sessions[0].stdout.write(Buffer.alloc(MAX_FRAME_BYTES + 1024, 0x61));
    await expect(pending).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
    await session.closed;
    expect(closed).toHaveBeenCalledWith(
      expect.objectContaining({ code: "DEVICE_SSH_DISCONNECTED" }),
    );
  });

  it("ignores frames that arrive after the session ended", async () => {
    let child!: FakeSshChild;
    const remote = fakeRemote({
      rawSession: (created) => {
        child = created;
        quiet(created);
      },
    });
    const session = await open(remote);
    const onAdmitted = vi.fn();
    const call = session.call("list", [], { timeoutMs: 1000, onAdmitted }).catch(() => {});
    await vi.waitFor(() => expect(callFrames(child)).toHaveLength(1));
    child.stdout.write("not a frame\n");
    await call;
    expect(session.isOpen).toBe(false);
    child.stdout.write(`${JSON.stringify({ t: "event", id: 1, e: "admitted" })}\n`);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onAdmitted).not.toHaveBeenCalled();
  });

  it("ends the session on a line that is not a frame after the handshake", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote);
    const pending = session.call("list", [], { timeoutMs: 2000 });
    remote.sessions[0].stdout.write("garbage\n");
    await expect(pending).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
    expect(session.isOpen).toBe(false);
  });
});

describe("liveness", () => {
  it("disconnects after the allowed number of missed pings", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote, TIMING);
    const pending = session.call("status", [], { timeoutMs: 5000 });
    await expect(pending).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
    expect(remote.sessions[0].frames().some((frame) => frame.t === "ping")).toBe(true);
    expect(remote.sessions[0].signalCode).not.toBeNull();
  });

  it("stays connected while the runner answers pings", async () => {
    const remote = fakeRemote();
    const session = await open(remote, TIMING);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(session.isOpen).toBe(true);
    expect(
      remote.sessions[0].frames().filter((frame) => frame.t === "ping").length,
    ).toBeGreaterThan(2);
    await session.dispose();
  });
});

describe("calls", () => {
  it("fails an in-flight call when ssh exits and never sends it again", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote);
    const inFlight = session.call("action", ["d", { type: "home" }, null], { timeoutMs: 5000 });
    await vi.waitFor(() => expect(callFrames(remote.sessions[0])).toHaveLength(1));
    remote.sessions[0].finish(255, "Connection reset by peer");
    await expect(inFlight).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
    await expect(
      session.call("action", ["d", { type: "home" }, null], { timeoutMs: 100 }),
    ).rejects.toThrow(/DEVICE_SSH_DISCONNECTED/);
    // The same call was written exactly once; the second attempt never reached a process.
    expect(callFrames(remote.sessions[0])).toHaveLength(1);
    expect(remote.calls).toHaveLength(1);
  });

  it("sends cancel when the caller aborts", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote);
    const controller = new AbortController();
    const pending = session.call("capture", ["d"], { timeoutMs: 5000, signal: controller.signal });
    await vi.waitFor(() => expect(callFrames(remote.sessions[0])).toHaveLength(1));
    const reason = new Error("revoked");
    controller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    const id = callFrames(remote.sessions[0])[0].id;
    await vi.waitFor(() => expect(remote.sessions[0].frames()).toContainEqual({ t: "cancel", id }));
    await session.dispose();
  });

  it("does not send a call whose signal already aborted", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote);
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(
      session.call("list", [], { timeoutMs: 1000, signal: controller.signal }),
    ).rejects.toThrow("gone");
    expect(callFrames(remote.sessions[0])).toHaveLength(0);
    await session.dispose();
  });

  it("times out with an unknown-outcome message and cancels remotely", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote, { ...TIMING, pingMs: 5000 });
    await expect(session.call("boot", ["d"], { timeoutMs: 20 })).rejects.toThrow(
      /DEVICE_REMOTE_TIMEOUT.*may not have run/,
    );
    await vi.waitFor(() =>
      expect(remote.sessions[0].frames().some((frame) => frame.t === "cancel")).toBe(true),
    );
    await session.dispose();
  });

  it("reports the admitted event of a touch while it runs", async () => {
    const host = fakeRunnerHost({
      sendTouch: vi.fn(
        async (
          _id: unknown,
          _lease: unknown,
          _touch: unknown,
          _effect: unknown,
          admitted?: () => void,
        ) => {
          admitted?.();
        },
      ),
    });
    const remote = fakeRemote({ host });
    const session = await open(remote);
    const admitted = vi.fn();
    await session.call("sendTouch", ["d", "lease", { phase: "down", x: 0.5, y: 0.5 }], {
      timeoutMs: 1000,
      onAdmitted: admitted,
    });
    expect(admitted).toHaveBeenCalledTimes(1);
    await session.dispose();
  });

  it("restores refusals as the Host's own refusal type", async () => {
    const host = fakeRunnerHost({
      boot: vi.fn(async () => {
        throw new HostDomainRefusalError("DEVICE_CAPTURE_BUSY", "conflict", true, "busy right now");
      }),
    });
    const session = await open(fakeRemote({ host }));
    const error = await session.call("boot", ["d"], { timeoutMs: 1000 }).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(error).toBeInstanceOf(HostDomainRefusalError);
    expect(error).toMatchObject({
      code: "DEVICE_CAPTURE_BUSY",
      category: "conflict",
      retryable: true,
    });
    await session.dispose();
  });
});

describe("dispose", () => {
  it("sends the dispose frame last, closes input and lets the runner release devices", async () => {
    const host = fakeRunnerHost();
    const remote = fakeRemote({ host });
    const session = await open(remote);
    const closed = vi.fn();
    session.onClose = closed;
    await session.dispose();
    const child = remote.sessions[0];
    expect(child.frames().at(-1)).toEqual({ t: "dispose" });
    await child.inputEnded;
    expect(host.dispose).toHaveBeenCalledTimes(1);
    expect(closed).toHaveBeenCalledWith(undefined);
    expect(session.isOpen).toBe(false);
  });

  it("stops the process when the runner ignores the dispose frame", async () => {
    const remote = fakeRemote({ rawSession: quiet });
    const session = await open(remote, { ...TIMING, pingMs: 5000, graceMs: 20 });
    await session.dispose();
    expect(remote.sessions[0].signalCode).toBe("SIGTERM");
  });
});
