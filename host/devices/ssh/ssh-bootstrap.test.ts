import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  bootstrapRunner,
  finalizeScript,
  loadRunnerBundle,
  probeScript,
  runnerBundleFromBytes,
  runnerBundleLocations,
  sessionCommand,
  uploadCommand,
} from "./ssh-bootstrap";
import { ENDPOINT, FakeSshChild, fakeRemote, fakeSpawn } from "./ssh-fakes.test-support";

const bundle = runnerBundleFromBytes(Buffer.from("// device runner bundle\n"));
const run = (remote: ReturnType<typeof fakeRemote>) => ({
  sshPath: "/usr/bin/ssh",
  endpoint: ENDPOINT,
  spawn: remote.spawn,
});
const TIMING = { probeMs: 200, uploadMs: 200, finalizeMs: 200 };

describe("runner bundle identity", () => {
  it("names the remote files by the first twelve digits of the full digest", () => {
    const sha256 = createHash("sha256").update(bundle.bytes).digest("hex");
    expect(bundle.sha256).toBe(sha256);
    expect(bundle.hex).toBe(sha256.slice(0, 12));
  });

  it("looks beside the Host bundle, then in the build output", async () => {
    const [beside, build] = runnerBundleLocations("file:///c:/app/build/host/bycoda-host.mjs");
    expect(beside.href).toBe("file:///c:/app/build/host/device-runner.mjs");
    const seen: string[] = [];
    const loaded = await loadRunnerBundle([beside, build], async (path) => {
      seen.push(path);
      if (seen.length === 1) throw new Error("missing");
      return Buffer.from("second");
    });
    expect(seen).toEqual([fileURLToPath(beside), fileURLToPath(build)]);
    expect(loaded.bytes.toString()).toBe("second");
  });

  it("fails with a bootstrap error when no bundle exists", async () => {
    await expect(
      loadRunnerBundle([new URL("file:///none/device-runner.mjs")], async () => {
        throw new Error("missing");
      }),
    ).rejects.toThrow(/DEVICE_SSH_BOOTSTRAP/);
  });
});

describe("bootstrap commands", () => {
  it("probes, uploads and finalizes with only constant commands on a fresh server", async () => {
    const remote = fakeRemote();
    const probe = await bootstrapRunner(run(remote), bundle, TIMING);
    expect(remote.calls.map((call) => call.command)).toEqual([
      "sh -s",
      `cat > .bycoda/device-host/upload-${bundle.hex}`,
      "sh -s",
    ]);
    expect(remote.uploads).toEqual([bundle.bytes]);
    expect(remote.scripts[0]).toBe(probeScript(bundle.hex));
    expect(remote.scripts[1]).toBe(finalizeScript(bundle.hex, bundle.sha256));
    expect(probe).toMatchObject({ node: "/opt/homebrew/bin/node", present: true });
  });

  it("skips the upload when the runner marker already exists", async () => {
    const remote = fakeRemote({ present: true });
    await bootstrapRunner(run(remote), bundle, TIMING);
    expect(remote.calls.map((call) => call.command)).toEqual(["sh -s"]);
    expect(remote.uploads).toHaveLength(0);
  });

  it("keeps user data out of every remote command line", async () => {
    const remote = fakeRemote();
    await bootstrapRunner(run(remote), bundle, TIMING);
    for (const call of remote.calls) {
      expect(call.command).toMatch(/^(sh -s|cat > \.bycoda\/device-host\/upload-[a-f0-9]{12})$/);
      expect(call.args.at(-2)).toBe(ENDPOINT.host);
      expect(call.args.at(-3)).toBe("--");
      expect(call.command).not.toContain(`${ENDPOINT.user!}@`);
      expect(call.command).not.toContain(ENDPOINT.host);
      expect(call.file).toBe("/usr/bin/ssh");
    }
  });

  it("builds the interactive session command from the digest only", () => {
    expect(sessionCommand("0123456789ab")).toBe("exec sh .bycoda/device-host/start-0123456789ab");
    for (const bad of ["", "0123456789A", "0123456789ab; rm -rf ~", "$(id)abcdef"]) {
      expect(() => sessionCommand(bad)).toThrow(/DEVICE_SSH_BOOTSTRAP/);
      expect(() => uploadCommand(bad)).toThrow(/DEVICE_SSH_BOOTSTRAP/);
      expect(() => probeScript(bad)).toThrow(/DEVICE_SSH_BOOTSTRAP/);
    }
    expect(() => finalizeScript(bundle.hex, "f".repeat(64))).toThrow(/DEVICE_SSH_BOOTSTRAP/);
    expect(() => finalizeScript(bundle.hex, `${bundle.sha256};x`)).toThrow(/DEVICE_SSH_BOOTSTRAP/);
  });

  it("scripts differ only in the digest line", () => {
    const other = "aaaaaaaaaaaa";
    expect(probeScript(other).split("\n").slice(1)).toEqual(
      probeScript(bundle.hex).split("\n").slice(1),
    );
  });
});

describe("bootstrap failures", () => {
  it("reports a digest mismatch as a bootstrap failure", async () => {
    const remote = fakeRemote({ digestMismatch: true });
    await expect(bootstrapRunner(run(remote), bundle, TIMING)).rejects.toThrow(
      /DEVICE_SSH_BOOTSTRAP/,
    );
  });

  it("reports a server without a new enough Node and uploads nothing", async () => {
    const remote = fakeRemote({ node: "missing" });
    await expect(bootstrapRunner(run(remote), bundle, TIMING)).rejects.toThrow(/DEVICE_SSH_NODE/);
    expect(remote.uploads).toHaveLength(0);
    expect(remote.calls).toHaveLength(1);
  });

  it("classifies a refused key from stderr", async () => {
    const remote = fakeRemote({
      failures: [
        { command: /^sh -s$/, code: 255, stderr: "dev@mac: Permission denied (publickey)." },
      ],
    });
    await expect(bootstrapRunner(run(remote), bundle, TIMING)).rejects.toThrow(/DEVICE_SSH_AUTH/);
  });

  it("classifies a failed upload that exits with a remote status", async () => {
    const remote = fakeRemote({
      failures: [{ command: /upload-/, code: 1, stderr: "cat: No space left on device" }],
    });
    await expect(bootstrapRunner(run(remote), bundle, TIMING)).rejects.toThrow(
      /DEVICE_SSH_BOOTSTRAP/,
    );
  });

  it("stops a run that exceeds its deadline and calls the server unreachable", async () => {
    let hung: FakeSshChild | undefined;
    const { spawn } = fakeSpawn((call) => {
      hung = call.child;
    });
    await expect(
      bootstrapRunner({ sshPath: "ssh", endpoint: ENDPOINT, spawn }, bundle, {
        ...TIMING,
        probeMs: 30,
      }),
    ).rejects.toThrow(/DEVICE_SSH_UNREACHABLE/);
    expect(hung?.signalCode ?? hung?.exitCode).not.toBeNull();
  });

  it("reports a missing ssh client when the spawn itself fails", async () => {
    const spawn = () => {
      throw Object.assign(new Error("spawn ssh ENOENT"), { code: "ENOENT" });
    };
    await expect(
      bootstrapRunner({ sshPath: "ssh", endpoint: ENDPOINT, spawn }, bundle, TIMING),
    ).rejects.toThrow(/DEVICE_SSH_CLIENT_MISSING/);
  });
});
