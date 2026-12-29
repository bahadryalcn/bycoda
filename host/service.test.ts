import { expect, it, vi } from "vitest";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import {
  commandSucceeds,
  launchAgent,
  MACOS_DIRECT_LOG_ROTATE,
  serviceStartTimeoutMessage,
  systemdUnit,
  uninstallService,
  stopHostWithServicePolicy,
  stopPosixHostForUninstall,
  stopWindowsHostForUninstall,
  waitForServiceConnection,
} from "./service";

it("allows an unconditional POSIX uninstall to wait out an already-stopping unreachable host", async () => {
  class Unreachable extends Error {}
  const unreachable = new Unreachable("Host is unreachable");
  const other = new Error("still running work");
  await expect(
    stopPosixHostForUninstall(
      async () => {
        throw unreachable;
      },
      { ifIdle: false, isUnreachable: (error) => error instanceof Unreachable },
    ),
  ).resolves.toBe(false);
  await expect(
    stopPosixHostForUninstall(
      async () => {
        throw unreachable;
      },
      { ifIdle: true, isUnreachable: (error) => error instanceof Unreachable },
    ),
  ).rejects.toBe(unreachable);
  await expect(
    stopPosixHostForUninstall(
      async () => {
        throw other;
      },
      { ifIdle: false, isUnreachable: (error) => error instanceof Unreachable },
    ),
  ).rejects.toBe(other);
  await expect(
    stopPosixHostForUninstall(async () => {}, {
      ifIdle: false,
      isUnreachable: (error) => error instanceof Unreachable,
    }),
  ).resolves.toBe(true);
});

it("recovers an unavailable shutdown endpoint only for a confirmed exited host", async () => {
  const failure = new Error("fetch failed");
  const stop = async () => {
    throw failure;
  };
  await expect(
    stopWindowsHostForUninstall(123, stop, () => {
      throw Object.assign(new Error("gone"), { code: "ESRCH" });
    }),
  ).resolves.toBe(false);
  await expect(stopWindowsHostForUninstall(123, stop, () => true)).rejects.toBe(failure);
  await expect(
    stopWindowsHostForUninstall(123, stop, () => {
      throw Object.assign(new Error("access denied"), { code: "EPERM" });
    }),
  ).rejects.toBe(failure);
  await expect(
    stopWindowsHostForUninstall(
      123,
      async () => {},
      () => {
        throw new Error("should not probe after successful shutdown");
      },
    ),
  ).resolves.toBe(true);
});

it("keeps paths and environment content from injecting service configuration", () => {
  const options = {
    directory: "/Users/a & b/%folder",
    port: 3774,
    executable: '/runtime/a"b/node',
    entry: "/runtime/$name/host.mjs",
  };
  const plist = launchAgent(options, "/bin:<test>&other");
  expect(plist).toContain("a&quot;b/node");
  expect(plist).toContain("/bin:&lt;test&gt;&amp;other");
  expect(plist).not.toContain("<test>");
  expect(plist).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
  expect(plist).toContain("<key>RunAtLoad</key><true/>");
  // Without it launchd throttles the CPU and disk of the Host and its agents.
  expect(plist).toContain("<key>ProcessType</key><string>Interactive</string>");
  // Direct LaunchAgent without macos-launch.sh still rotates oversized host.log before exec.
  expect(plist).toContain("<string>/bin/sh</string><string>-c</string>");
  expect(plist).toContain("<string>bycoda-host-launch</string>");
  expect(plist).toContain("10485760");
  const wrapped = launchAgent(options, "/bin", "/runtime/macos-launch.sh");
  expect(wrapped).toContain("<string>/bin/sh</string><string>/runtime/macos-launch.sh</string>");
  expect(wrapped).not.toContain("bycoda-host-launch");
  const unit = systemdUnit(options, "/bin:/a\n[Service]\nExecStart=/bad");
  expect(unit.match(/^ExecStart=/gm)).toHaveLength(1);
  expect(unit).toContain("%%folder");
  expect(unit).toContain("$$name");
  expect(unit).toContain("KillMode=control-group");
});

it("formats platform-specific service startup timeout guidance without directing Linux to a raw host.log", async () => {
  const dir = "/srv/bycoda-host";
  const rawLog = join(dir, "host.log");
  const structuredLog = join(dir, "logs", "host.log");

  const linuxInstalled = serviceStartTimeoutMessage(dir, { platform: "linux", installed: true });
  expect(linuxInstalled).toContain("The host service was installed but did not start.");
  expect(linuxInstalled).toContain("journalctl --user -u bycoda-host.service");
  expect(linuxInstalled).toContain(structuredLog);
  expect(linuxInstalled).not.toContain(rawLog);

  const linuxActive = serviceStartTimeoutMessage(dir, { platform: "linux", installed: false });
  expect(linuxActive).not.toContain("was installed");
  expect(linuxActive).toContain("journalctl --user -u bycoda-host.service");
  expect(linuxActive).toContain(structuredLog);
  expect(linuxActive).not.toContain(rawLog);

  const macosInstalled = serviceStartTimeoutMessage(dir, { platform: "darwin", installed: true });
  expect(macosInstalled).toBe(`The host service was installed but did not start. Check ${rawLog}.`);
  const macosActive = serviceStartTimeoutMessage(dir, { platform: "darwin", installed: false });
  expect(macosActive).not.toContain("was installed");
  expect(macosActive).toContain(rawLog);

  const windowsInstalled = serviceStartTimeoutMessage(dir, { platform: "win32", installed: true });
  expect(windowsInstalled).toContain("Task Scheduler");
  expect(windowsInstalled).toContain(rawLog);

  await expect(
    waitForServiceConnection(
      { directory: dir, port: 3776, executable: "/bin/node", entry: "/opt/host.mjs" },
      {
        platform: "linux",
        installed: false,
        attempts: 1,
        pollMs: 0,
        probe: async () => {
          throw new Error("not ready");
        },
      },
    ),
  ).rejects.toThrow(/journalctl --user -u bycoda-host\.service/);
});

it.each(["darwin", "linux"] as const)(
  "removes the %s service registration but keeps host data",
  async (platform) => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
    try {
      const service =
        platform === "darwin"
          ? join(home, "Library/LaunchAgents/com.bycoda.host.plist")
          : join(home, ".config/systemd/user/bycoda-host.service");
      const data = join(home, ".bycoda-host/host.db");
      for (const file of [service, data]) {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, "existing");
      }
      const calls: string[][] = [];
      const notes = await uninstallService({
        platform,
        home,
        uid: 501,
        run: async (command, args) => {
          calls.push([command, ...args]);
          if (args.includes("print"))
            throw new Error('Could not find service "com.bycoda.host" in domain for user gui: 501');
          if (args.includes("show"))
            return {
              stdout: `LoadState=${existsSync(service) ? "loaded" : "not-found"}\nActiveState=inactive\nUnitFileState=disabled\n`,
            };
        },
      });
      expect(existsSync(service)).toBe(false);
      expect(readFileSync(data, "utf8")).toBe("existing");
      if (platform === "darwin") expect(calls[0].slice(0, 2)).toEqual(["launchctl", "bootout"]);
      else {
        expect(calls).toContainEqual([
          "systemctl",
          "--user",
          "disable",
          "--now",
          "bycoda-host.service",
        ]);
        expect(notes.join("\n")).toContain("loginctl disable-linger");
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.each(["darwin", "linux"] as const)(
  "preserves the %s definition and reports manager failures",
  async (platform) => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
    const file = join(
      home,
      platform === "darwin"
        ? "Library/LaunchAgents/com.bycoda.host.plist"
        : ".config/systemd/user/bycoda-host.service",
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "recovery configuration");
    try {
      await expect(
        uninstallService({
          platform,
          home,
          uid: 501,
          run: async () => {
            throw new Error("user bus unavailable / permission denied");
          },
        }),
      ).rejects.toThrow("definition was preserved");
      expect(readFileSync(file, "utf8")).toBe("recovery configuration");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.each(["darwin", "linux"] as const)(
  "does not remove the %s definition while the manager still owns a running job",
  async (platform) => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
    const file = join(
      home,
      platform === "darwin"
        ? "Library/LaunchAgents/com.bycoda.host.plist"
        : ".config/systemd/user/bycoda-host.service",
    );
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "recovery configuration");
    // Only the launchd path polls on a timer, and there every collaborator is a mock.
    if (platform === "darwin") vi.useFakeTimers();
    try {
      const pending = expect(
        uninstallService({
          platform,
          home,
          uid: 501,
          run: async () => ({
            stdout: "LoadState=loaded\nActiveState=active\nUnitFileState=enabled\n",
          }),
        }),
      ).rejects.toThrow("definition was preserved");
      if (platform === "darwin") await vi.advanceTimersByTimeAsync(2_000);
      await pending;
      expect(readFileSync(file, "utf8")).toBe("recovery configuration");
    } finally {
      vi.useRealTimers();
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("restores the Linux definition if daemon-reload fails after removal", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
  const file = join(home, ".config/systemd/user/bycoda-host.service");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "recovery configuration");
  try {
    await expect(
      uninstallService({
        platform: "linux",
        home,
        uid: 501,
        run: async (_command, args) => {
          if (args.includes("daemon-reload")) {
            expect(existsSync(file)).toBe(false);
            throw new Error("reload timeout");
          }
          return {
            stdout: "LoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n",
          };
        },
      }),
    ).rejects.toThrow("definition was preserved");
    expect(readFileSync(file, "utf8")).toBe("recovery configuration");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it.each(["darwin", "linux"] as const)(
  "allows a verified already-absent %s registration",
  async (platform) => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
    try {
      await expect(
        uninstallService({
          platform,
          home,
          uid: 501,
          run: async (_command, args) => {
            if (args.includes("bootout") || args.includes("disable")) throw new Error("not loaded");
            if (args.includes("print"))
              throw new Error(
                'Could not find service "com.bycoda.host" in domain for user gui: 501',
              );
            return {
              stdout: "LoadState=not-found\nActiveState=inactive\nUnitFileState=\n",
            };
          },
        }),
      ).resolves.toBeInstanceOf(Array);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("unregisters only this user's Windows task", async () => {
  const scripts: string[] = [];
  await uninstallService({
    platform: "win32",
    powershell: async (script) => scripts.push(script),
  });
  expect(scripts[0]).toContain('"Bycoda Host-$sid"');
  expect(scripts[0]).toContain("Unregister-ScheduledTask");
  expect(scripts[0]).not.toMatch(/Remove-Item|\.bycoda-host/);
});

it("unloads legacy KeepAlive only after the owning macOS host drains work", async () => {
  const events: string[] = [];
  let drained = false;
  let unloaded = false;
  await stopHostWithServicePolicy(
    123,
    async () => {
      events.push("drain");
      drained = true;
    },
    {
      platform: "darwin",
      uid: 501,
      run: async (_command, args) => {
        events.push(args[0]);
        expect(args[1]).toBe("gui/501/com.bycoda.host");
        if (args[0] === "bootout") {
          expect(drained).toBe(true);
          unloaded = true;
        }
        if (args[0] === "print") {
          if (unloaded)
            throw new Error('Could not find service "com.bycoda.host" in domain for user gui: 501');
          return { stdout: "\tpid = 123\n" };
        }
      },
    },
  );
  expect(events).toEqual(["print", "disable", "drain", "bootout", "print"]);
});

it("preserves crash recovery and never unloads a host that failed to drain", async () => {
  const events: string[] = [];
  await expect(
    stopHostWithServicePolicy(
      123,
      async () => {
        throw new Error("still draining");
      },
      {
        platform: "darwin",
        uid: 501,
        run: async (_command, args) => {
          events.push(args[0]);
          return { stdout: "pid = 123\n" };
        },
      },
    ),
  ).rejects.toThrow("still draining");
  expect(events).toEqual(["print", "disable", "enable"]);
});

it("does not disable a different registered macOS host when stopping a manual process", async () => {
  const events: string[] = [];
  await stopHostWithServicePolicy(
    123,
    async () => {
      events.push("stop manual");
    },
    {
      platform: "darwin",
      uid: 501,
      run: async (command, args) => {
        if (command === "ps") return { stdout: "    1\n" };
        events.push(args[0]);
        return { stdout: "pid = 456\n" };
      },
    },
  );
  expect(events).toEqual(["print", "stop manual"]);
});

it("unloads the job when the app's launcher is the parent of the host", async () => {
  const events: string[] = [];
  let unloaded = false;
  await stopHostWithServicePolicy(
    123,
    async () => {
      events.push("drain");
    },
    {
      platform: "darwin",
      uid: 501,
      run: async (command, args) => {
        if (command === "ps") return { stdout: "  456\n" };
        events.push(args[0]);
        if (args[0] === "bootout") unloaded = true;
        if (args[0] === "print" && unloaded)
          throw new Error('Could not find service "com.bycoda.host" in domain for user gui: 501');
        return { stdout: "pid = 456\n" };
      },
    },
  );
  expect(events).toEqual(["print", "disable", "drain", "bootout", "print"]);
});

it.skipIf(process.platform === "win32")(
  "starts the macOS host through a supporting app and directly without one",
  () => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-launch-test-"));
    try {
      const start = () =>
        execFileSync(
          "/bin/sh",
          [resolve("host/service/macos-launch.sh"), "/bin/echo", "a b", "serve"],
          {
            env: { ...process.env, HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` },
            encoding: "utf8",
          },
        ).trim();
      const install = (folder: string, name: string, plist = "BycodaHostLauncher") => {
        const app = join(home, folder, "bycoda.app");
        mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
        writeFileSync(join(app, "Contents/MacOS/bycoda"), `#!/bin/sh\necho "${name}:$1:$2:$3"\n`, {
          mode: 0o755,
        });
        writeFileSync(join(app, "Contents/Info.plist"), `<key>${plist}</key>`);
        return app;
      };
      const spotlight = (...apps: string[]) => {
        mkdirSync(join(home, "bin"), { recursive: true });
        writeFileSync(
          join(home, "bin/mdfind"),
          `#!/bin/sh\ncat <<'END'\n${apps.join("\n")}\nEND\n`,
          { mode: 0o755 },
        );
      };
      spotlight();
      expect(start()).toBe("a b serve");
      // Spotlight finds an app in any folder, but never a trashed or older one.
      const trashed = install(".Trash", "trash");
      const older = install("Old", "old", "CFBundleName");
      spotlight(trashed, older);
      expect(start()).toBe("a b serve");
      spotlight(trashed, older, install("My Tools", "found"));
      expect(start()).toBe("found:host-service:/bin/echo:a b");
      install("Applications", "standard");
      expect(start()).toBe("standard:host-service:/bin/echo:a b");
      mkdirSync(join(home, ".bycoda-host"));
      const recorded = install("Other Place", "recorded");
      writeFileSync(join(home, ".bycoda-host/app-path"), `${recorded}\n`);
      expect(start()).toBe("recorded:host-service:/bin/echo:a b");
      // The app moved away after it was recorded.
      rmSync(recorded, { recursive: true });
      expect(start()).toBe("standard:host-service:/bin/echo:a b");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it.skipIf(process.platform === "win32")(
  "rotates oversized macOS LaunchAgent logs with open inherited streams for both wrapped and direct launches",
  () => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-launch-log-"));
    const dataDir = join(home, "custom-data");
    mkdirSync(dataDir, { recursive: true });
    const logPath = join(dataDir, "host.log");
    const backupPath = `${logPath}.old`;
    const runWithInheritedLog = (args: string[]) => {
      const fd = openSync(logPath, "a", 0o600);
      try {
        execFileSync("/bin/sh", args, {
          env: { ...process.env, HOME: home, PATH: `${join(home, "bin")}:${process.env.PATH}` },
          stdio: ["ignore", fd, fd],
        });
      } finally {
        closeSync(fd);
      }
    };
    try {
      mkdirSync(join(home, "bin"), { recursive: true });
      writeFileSync(join(home, "bin/mdfind"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
      const writer = join(home, "bin/write-both");
      writeFileSync(writer, "#!/bin/sh\necho fresh-stdout\necho fresh-stderr >&2\n", {
        mode: 0o755,
      });

      // Small logs stay in place without rotation.
      writeFileSync(logPath, "small-old\n", { mode: 0o600 });
      runWithInheritedLog([
        resolve("host/service/macos-launch.sh"),
        writer,
        "host.mjs",
        "serve",
        "--data-dir",
        dataDir,
      ]);
      expect(existsSync(backupPath)).toBe(false);
      expect(readFileSync(logPath, "utf8")).toContain("small-old\n");
      expect(readFileSync(logPath, "utf8")).toContain("fresh-stdout");
      expect(readFileSync(logPath, "utf8")).toContain("fresh-stderr");

      // Oversized (> 10 MiB) log under macos-launch.sh rotates and reopens both inherited streams.
      const oversize = Buffer.concat([
        Buffer.from("wrapped-old-header\n"),
        Buffer.alloc(10 * 1024 * 1024, 0x61),
      ]);
      writeFileSync(logPath, oversize, { mode: 0o600 });
      runWithInheritedLog([
        resolve("host/service/macos-launch.sh"),
        writer,
        "host.mjs",
        "serve",
        "--data-dir",
        dataDir,
      ]);
      expect(statSync(backupPath).size).toBe(oversize.length);
      expect(readFileSync(backupPath, "utf8").startsWith("wrapped-old-header\n")).toBe(true);
      const wrappedCurrent = readFileSync(logPath, "utf8");
      expect(wrappedCurrent).toContain("fresh-stdout");
      expect(wrappedCurrent).toContain("fresh-stderr");
      expect(wrappedCurrent).not.toContain("wrapped-old-header");

      // Direct LaunchAgent (when macos-launch.sh is absent) rotates identically.
      const directOversize = Buffer.concat([
        Buffer.from("direct-old-header\n"),
        Buffer.alloc(10 * 1024 * 1024, 0x62),
      ]);
      writeFileSync(logPath, directOversize, { mode: 0o600 });
      runWithInheritedLog([
        "-c",
        MACOS_DIRECT_LOG_ROTATE,
        "bycoda-host-launch",
        logPath,
        writer,
        "host.mjs",
        "serve",
        "--data-dir",
        dataDir,
      ]);
      expect(statSync(backupPath).size).toBe(directOversize.length);
      expect(readFileSync(backupPath, "utf8").startsWith("direct-old-header\n")).toBe(true);
      const directCurrent = readFileSync(logPath, "utf8");
      expect(directCurrent).toContain("fresh-stdout");
      expect(directCurrent).toContain("fresh-stderr");
      expect(directCurrent).not.toContain("direct-old-header");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("reports failure when launchd retains the stopped legacy job", async () => {
  vi.useFakeTimers();
  try {
    let probes = 0;
    const pending = expect(
      stopHostWithServicePolicy(123, async () => {}, {
        platform: "darwin",
        uid: 501,
        run: async (_command, args) => {
          if (args[0] === "print") probes++;
          return { stdout: "pid = 123\n" };
        },
      }),
    ).rejects.toThrow("still has the stopped host registered");
    await vi.advanceTimersByTimeAsync(2_000);
    await pending;
    // One ownership probe, then the full 21-probe removal wait.
    expect(probes).toBe(22);
  } finally {
    vi.useRealTimers();
  }
});

it.each(["stop", "uninstall"] as const)(
  "waits for delayed launchd removal during %s before completing an upgrade step",
  async (operation) => {
    const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
    const definition = join(home, "Library/LaunchAgents/com.bycoda.host.plist");
    mkdirSync(dirname(definition), { recursive: true });
    writeFileSync(definition, "old runtime definition");
    let unloading = false;
    let probes = 0;
    const run = async (_command: string, args: string[]) => {
      if (args[0] === "bootout") {
        unloading = true;
        // Some launchd versions return a failure even while removal proceeds.
        throw new Error("bootout still in progress");
      }
      if (args[0] === "print" && unloading) {
        expect(existsSync(definition)).toBe(true);
        if (++probes >= 3)
          throw new Error('Could not find service "com.bycoda.host" in domain for user gui: 501');
      }
      return { stdout: "pid = 123\n" };
    };
    try {
      if (operation === "stop") {
        await stopHostWithServicePolicy(123, async () => {}, { platform: "darwin", uid: 501, run });
        expect(existsSync(definition)).toBe(true);
      } else {
        await uninstallService({ platform: "darwin", uid: 501, home, run });
        expect(existsSync(definition)).toBe(false);
      }
      expect(probes).toBe(3);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  },
);

it("does not stop the host when launchd restart suppression fails", async () => {
  let stopped = false;
  await expect(
    stopHostWithServicePolicy(
      123,
      async () => {
        stopped = true;
      },
      {
        platform: "darwin",
        uid: 501,
        run: async (_command, args) => {
          if (args[0] === "disable") throw new Error("permission denied");
          return { stdout: "pid = 123\n" };
        },
      },
    ),
  ).rejects.toThrow("permission denied");
  expect(stopped).toBe(false);
});

it.each(["win32", "linux"] as const)(
  "leaves %s graceful stop independent of launchd",
  async (platform) => {
    let stopped = false;
    await stopHostWithServicePolicy(
      123,
      async () => {
        stopped = true;
      },
      {
        platform,
        run: async () => {
          throw new Error("must not invoke a manager");
        },
      },
    );
    expect(stopped).toBe(true);
  },
);

it("restores the Linux definition when reload leaves a registered unit", async () => {
  const home = mkdtempSync(join(tmpdir(), "bycoda-service-test-"));
  const file = join(home, ".config/systemd/user/bycoda-host.service");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, "recovery configuration");
  try {
    await expect(
      uninstallService({
        platform: "linux",
        home,
        uid: 501,
        run: async () => ({
          stdout: "LoadState=loaded\nActiveState=inactive\nUnitFileState=disabled\n",
        }),
      }),
    ).rejects.toThrow("definition was preserved");
    expect(readFileSync(file, "utf8")).toBe("recovery configuration");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("judges a command by its exit code, not by how much it prints", async () => {
  // `launchctl print gui/<uid>` lists every job of the login session and easily
  // exceeds a small exec buffer; a long listing must not read as a failure.
  const chatty = ["-e", "process.stdout.write('x'.repeat(1024 * 1024))"];
  expect(await commandSucceeds(process.execPath, chatty)).toBe(true);
  expect(await commandSucceeds(process.execPath, ["-e", "process.exit(3)"])).toBe(false);
  expect(await commandSucceeds(join(tmpdir(), "no-such-command"), [])).toBe(false);
});
