import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SshDeviceError,
  classifySpawnError,
  classifySshFailure,
  compositeDeviceId,
  findSshClient,
  isCompositeDeviceId,
  isSshSourceId,
  parseCompositeDeviceId,
  parseSshEndpoint,
  sshChildEnv,
  sshConnectionArgs,
  sshInvocationArgs,
  sshSourceIdFor,
} from "./ssh-endpoint";

const POLICY = [
  "-o",
  "BatchMode=yes",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ForwardAgent=no",
  "-o",
  "ForwardX11=no",
  "-o",
  "PermitLocalCommand=no",
  "-o",
  "ControlMaster=no",
  "-o",
  "ControlPath=none",
  "-o",
  "ClearAllForwardings=yes",
  "-o",
  "ServerAliveInterval=10",
  "-o",
  "ServerAliveCountMax=3",
  "-o",
  "ConnectTimeout=15",
];

describe("ssh argument builder", () => {
  it("builds the policy arguments for a plain host", () => {
    expect(sshConnectionArgs({ host: "mac.example.test" })).toEqual([
      "-F",
      "none",
      ...POLICY,
      "-p",
      "22",
      "-o",
      "ProxyCommand=none",
      "-T",
    ]);
  });

  it("adds user, port, identity, certificate and jumps in a fixed order", () => {
    const args = sshInvocationArgs(
      {
        host: "mac.example.test",
        user: "dev",
        port: 2222,
        identityFile: "C:\\Users\\dev\\.ssh\\id_ed25519",
        certificateFile: "/home/dev/.ssh/id-cert.pub",
        jumps: [{ host: "bastion.example.test", user: "ops", port: 2200 }, { host: "[fe80::1]" }],
      },
      "sh -s",
    );
    expect(args).toEqual([
      "-F",
      "none",
      ...POLICY,
      "-p",
      "2222",
      "-l",
      "dev",
      "-o",
      "IdentitiesOnly=yes",
      "-i",
      "C:/Users/dev/.ssh/id_ed25519",
      "-o",
      'CertificateFile="/home/dev/.ssh/id-cert.pub"',
      "-J",
      "ops@bastion.example.test:2200,[fe80::1]",
      "-T",
      "--",
      "mac.example.test",
      "sh -s",
    ]);
  });

  it("puts the destination after the end-of-options marker and unbrackets IPv6", () => {
    const args = sshInvocationArgs({ host: "[fe80::2]" }, "sh -s");
    expect(args.slice(-3)).toEqual(["--", "fe80::2", "sh -s"]);
    expect(args.indexOf("--")).toBeGreaterThan(args.indexOf("-T"));
  });

  it("keeps IPv6 jump brackets with their user and port, and the host port in -p", () => {
    const endpoint = parseSshEndpoint({
      host: "[::1]",
      port: 2022,
      jumps: [{ host: "[2001:db8::7]", user: "ops", port: 2200 }, { host: "[::1]" }],
    });
    expect(endpoint.jumps).toEqual([
      { host: "[2001:db8::7]", user: "ops", port: 2200 },
      { host: "[::1]" },
    ]);
    const args = sshInvocationArgs(endpoint, "sh -s");
    expect(args[args.indexOf("-J") + 1]).toBe("ops@[2001:db8::7]:2200,[::1]");
    expect(args[args.indexOf("-p") + 1]).toBe("2022");
    expect(args.slice(-3)).toEqual(["--", "::1", "sh -s"]);
    expect(() => parseSshEndpoint({ host: "h", jumps: [{ host: "::1" }] })).toThrow(
      /DEVICE_SSH_ENDPOINT_INVALID/,
    );
  });

  it("never lets password prompts or askpass reach the child", () => {
    const env = sshChildEnv({ SSH_ASKPASS: "/bin/prompt", SSH_AUTH_SOCK: "/agent", PATH: "/bin" });
    expect(env.SSH_ASKPASS).toBeUndefined();
    expect(env.SSH_ASKPASS_REQUIRE).toBe("never");
    expect(env.SSH_AUTH_SOCK).toBe("/agent");
  });
});

describe("endpoint validation", () => {
  it("accepts the documented structure", () => {
    expect(
      parseSshEndpoint({
        host: "10.0.0.5",
        user: "dev",
        port: 22,
        identityFile: "/home/dev/.ssh/id",
        jumps: [{ host: "jump", port: 22 }],
      }),
    ).toEqual({
      host: "10.0.0.5",
      user: "dev",
      port: 22,
      identityFile: "/home/dev/.ssh/id",
      jumps: [{ host: "jump", port: 22 }],
    });
  });

  it("expands a leading ~/ or ~\\ to this Host's home directory", () => {
    expect(parseSshEndpoint({ host: "h", identityFile: "~/.ssh/id" }).identityFile).toBe(
      join(homedir(), ".ssh/id"),
    );
    expect(parseSshEndpoint({ host: "h", certificateFile: "~\\.ssh\\id-cert.pub" })).toMatchObject({
      certificateFile: join(homedir(), ".ssh\\id-cert.pub"),
    });
  });

  it.each([
    ["leading dash host", { host: "-oProxyCommand=evil" }],
    ["leading dash after the first atom is still a bad character", { host: "a b" }],
    ["user injection", { host: "h", user: "-oProxyCommand=x" }],
    ["user with at sign", { host: "h", user: "a@b" }],
    ["host with at sign", { host: "a@b" }],
    ["control character host", { host: "h\nx" }],
    ["unbracketed IPv6", { host: "fe80::1" }],
    ["port zero", { host: "h", port: 0 }],
    ["port too high", { host: "h", port: 70000 }],
    ["fractional port", { host: "h", port: 22.5 }],
    ["relative identity", { host: "h", identityFile: "id_rsa" }],
    ["bare home identity", { host: "h", identityFile: "~/" }],
    ["other user home identity", { host: "h", identityFile: "~root/.ssh/id" }],
    ["dash identity", { host: "h", identityFile: "-oProxyCommand=x" }],
    ["percent token identity", { host: "h", identityFile: "/home/%u/id" }],
    ["control character identity", { host: "h", identityFile: "/home/dev/id\u0007" }],
    ["quoted certificate", { host: "h", certificateFile: '/home/dev/"id' }],
    ["too many jumps", { host: "h", jumps: Array.from({ length: 9 }, () => ({ host: "j" })) }],
    ["jump option injection", { host: "h", jumps: [{ host: "-J evil" }] }],
    ["non-object", "host"],
  ])("rejects %s", (_name, value) => {
    expect(() => parseSshEndpoint(value)).toThrow(/DEVICE_SSH_ENDPOINT_INVALID/);
  });

  it.each([
    ["HTTP proxy", { host: "h", httpProxy: { host: "p" } }],
    ["per-hop policies", { host: "h", jumpPolicies: [] }],
    ["shell override", { host: "h", shell: "powershell" }],
    ["jump with its own key", { host: "h", jumps: [{ host: "j", identityFile: "/k" }] }],
  ])("refuses unsupported route: %s", (_name, value) => {
    expect(() => parseSshEndpoint(value)).toThrow(/DEVICE_SSH_ROUTE_UNSUPPORTED/);
  });

  it("allows eight jumps", () => {
    const jumps = Array.from({ length: 8 }, (_, index) => ({ host: `j${index}` }));
    expect(parseSshEndpoint({ host: "h", jumps }).jumps).toHaveLength(8);
  });
});

describe("stderr classification", () => {
  it.each([
    ["Host key verification failed.", 255, "DEVICE_SSH_HOST_KEY"],
    ["WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!", 255, "DEVICE_SSH_HOST_KEY"],
    ["dev@mac: Permission denied (publickey,password).", 255, "DEVICE_SSH_AUTH"],
    ['Load key "/k": incorrect passphrase supplied to decrypt private key', 255, "DEVICE_SSH_AUTH"],
    [
      "ssh: Could not resolve hostname mac: Name or service not known",
      255,
      "DEVICE_SSH_UNREACHABLE",
    ],
    ["ssh: connect to host mac port 22: Connection refused", 255, "DEVICE_SSH_UNREACHABLE"],
    ["ssh: connect to host mac port 22: Operation timed out", 255, "DEVICE_SSH_UNREACHABLE"],
    ["Connection closed by 10.0.0.5 port 22", 255, "DEVICE_SSH_UNREACHABLE"],
    ["", 255, "DEVICE_SSH_UNREACHABLE"],
    ["", 1, "DEVICE_SSH_DISCONNECTED"],
  ] as const)("maps %j (exit %s) to %s", (stderr, code, expected) => {
    expect(classifySshFailure(stderr, code, "connect").code).toBe(expected);
  });

  it("treats a remote exit during bootstrap as an install failure", () => {
    expect(classifySshFailure("No space left on device", 1, "bootstrap").code).toBe(
      "DEVICE_SSH_BOOTSTRAP",
    );
    // A host-key failure still wins over the stage.
    expect(classifySshFailure("Host key verification failed.", 255, "bootstrap").code).toBe(
      "DEVICE_SSH_HOST_KEY",
    );
  });

  it("separates a missing client from other spawn errors", () => {
    expect(classifySpawnError(Object.assign(new Error("x"), { code: "ENOENT" })).code).toBe(
      "DEVICE_SSH_CLIENT_MISSING",
    );
    expect(classifySpawnError(new Error("x")).code).toBe("DEVICE_SSH_UNREACHABLE");
  });

  it("uses the documented user-visible messages and never echoes remote output", () => {
    const error = classifySshFailure("secret-token=abc Permission denied", 255);
    expect(error).toBeInstanceOf(SshDeviceError);
    expect(error.message).toBe(
      "DEVICE_SSH_AUTH: The key was refused or needs a passphrase. Load it in the ssh agent.",
    );
  });
});

describe("ssh client lookup", () => {
  it("prefers PATH and falls back to the Windows OpenSSH folder", () => {
    const expected = join("/usr/bin", "ssh");
    expect(
      findSshClient({
        platform: "linux",
        env: { PATH: ["/bin", "/usr/bin"].join(delimiter) },
        exists: (path) => path === expected,
      }),
    ).toBe(expected);
    expect(
      findSshClient({
        platform: "win32",
        env: { PATH: "", SystemRoot: "C:\\Windows" },
        exists: (path) => path.endsWith("ssh.exe"),
      }),
    ).toMatch(/OpenSSH.ssh\.exe$/);
  });

  it("reports a missing client", () => {
    expect(() =>
      findSshClient({ platform: "linux", env: { PATH: "/bin" }, exists: () => false }),
    ).toThrow(/DEVICE_SSH_CLIENT_MISSING/);
  });
});

describe("source and device identity", () => {
  it("derives the 16 hex digit source id from the saved server", () => {
    const id = sshSourceIdFor("server-1");
    expect(id).toMatch(/^ssh:[a-f0-9]{16}$/);
    expect(isSshSourceId(id)).toBe(true);
    expect(sshSourceIdFor("server-1")).toBe(id);
    expect(sshSourceIdFor("server-2")).not.toBe(id);
    expect(isSshSourceId("ssh:xyz")).toBe(false);
  });

  it("parses composite ids and leaves plain ids alone", () => {
    const id = sshSourceIdFor("server-1");
    const composite = compositeDeviceId(id, "emulator-5554");
    expect(parseCompositeDeviceId(composite)).toEqual({ sourceId: id, remoteId: "emulator-5554" });
    // A remote id may itself contain colons, as simulator names and wireless adb serials do.
    expect(parseCompositeDeviceId(compositeDeviceId(id, "192.168.1.5:5555"))?.remoteId).toBe(
      "192.168.1.5:5555",
    );
    expect(parseCompositeDeviceId("emulator-5554")).toBeUndefined();
    expect(parseCompositeDeviceId("ssh:short:device")).toBeUndefined();
    expect(parseCompositeDeviceId(`${id}:`)).toBeUndefined();
    expect(isCompositeDeviceId(composite)).toBe(true);
    expect(isCompositeDeviceId(42)).toBe(false);
  });
});
