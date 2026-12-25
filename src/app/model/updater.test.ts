import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  approveHosts: vi.fn(),
  ask: vi.fn(),
  announce: vi.fn(),
  check: vi.fn(),
  downloadAndInstall: vi.fn(),
  getIdentifier: vi.fn(),
  getVersion: vi.fn(),
  message: vi.fn(),
  toastShow: vi.fn(),
  relaunch: vi.fn(),
  download: vi.fn(),
  install: vi.fn(),
  listen: vi.fn(),
  isWindows: false,
  updaterEnabled: false,
}));

vi.mock("../../platform/tauri/platform", () => ({
  get IS_WIN() {
    return mocks.isWindows;
  },
}));
vi.mock("../../platform/tauri/listenWindow", () => ({ listenWindowAsync: mocks.listen }));
vi.mock("../../features/connections/model/machineUpdates", () => ({
  approveHostUpdates: mocks.approveHosts,
}));

vi.mock("@tauri-apps/api/app", () => ({
  getIdentifier: mocks.getIdentifier,
  getVersion: mocks.getVersion,
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  message: mocks.message,
}));
vi.mock("../../shared/ui/ToastRegion", () => ({ toast: { show: mocks.toastShow } }));
vi.mock("../../shared/model/appConfirm", () => ({ confirmInApp: mocks.ask }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.relaunch }));
vi.mock("../../features/settings/model/updateChannel", () => ({ checkForAppUpdate: mocks.check }));
vi.mock("../../features/settings/model/sounds", () => ({
  announceUpdateAvailable: mocks.announce,
}));
vi.mock("../shell/UpdateReleaseNotes", () => ({ AppUpdateConfirmBody: () => null }));
vi.mock("../../shared/lib/productIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/lib/productIdentity")>();
  return {
    ...actual,
    PRODUCT_IDENTITY: {
      ...actual.PRODUCT_IDENTITY,
      get updaterEnabled() {
        return mocks.updaterEnabled;
      },
    },
  };
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.resetModules();
  mocks.updaterEnabled = false;
  mocks.isWindows = false;
  mocks.listen.mockResolvedValue(() => {});
  mocks.getIdentifier.mockResolvedValue("com.bycoda.desktop");
  mocks.getVersion.mockResolvedValue("0.1.22");
  mocks.relaunch.mockResolvedValue(undefined);
  mocks.message.mockResolvedValue(undefined);
  mocks.ask.mockResolvedValue(true);
  mocks.approveHosts.mockResolvedValue(undefined);
});

it("does not turn failed build reads into disabled updates or a fake version", async () => {
  mocks.updaterEnabled = true;
  mocks.getIdentifier.mockRejectedValueOnce(new Error("identifier unavailable"));
  mocks.getVersion.mockRejectedValueOnce(new Error("version unavailable"));
  const updater = await import("./updater");
  await expect(updater.isUpdaterEnabled()).rejects.toThrow("identifier unavailable");
  await expect(updater.readAppVersion()).rejects.toThrow("version unavailable");
  expect(updater.knownUpdaterEnabledState()).toBeUndefined();
  expect(updater.knownAppVersionState()).toBeUndefined();
  await expect(updater.isUpdaterEnabled()).resolves.toBe(true);
  await expect(updater.readAppVersion()).resolves.toBe("0.1.22");
});

async function updaterWithPendingUpdate(body?: string) {
  mocks.updaterEnabled = true;
  mocks.getIdentifier.mockResolvedValue("com.bycoda.desktop");
  const update = {
    version: "0.1.23",
    ...(body ? { body } : {}),
    downloadAndInstall: mocks.downloadAndInstall,
    download: mocks.download,
    install: mocks.install,
  };
  mocks.check.mockResolvedValue(update);
  const updater = await import("./updater");
  await updater.probeForUpdate();
  return updater;
}

describe("installPendingUpdate", () => {
  it("requires interruption approval for direct installs before downloading", async () => {
    const updater = await updaterWithPendingUpdate();
    mocks.ask.mockResolvedValue(false);
    const result = await updater.installPendingUpdate();
    expect(result.phase).toBe("available");
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.downloadAndInstall).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("skips a second confirmation when the caller already confirmed in an update dialog", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithPendingUpdate("### Added\n\n- Formatted release notes");
    const result = await updater.installPendingUpdate(undefined, { confirmed: true });
    expect(result.phase).toBe("available");
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledWith("request_app_restart");
    // One approval covers the Hosts too, so it is recorded before the app goes away.
    expect(mocks.approveHosts).toHaveBeenCalledExactlyOnceWith("0.1.23");
    expect(mocks.approveHosts.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.relaunch.mock.invocationCallOrder[0],
    );
  });

  it("reports download progress to shared listeners even without a caller callback", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithPendingUpdate();
    const heard: string[] = [];
    const stop = updater.subscribeInstallProgress((snapshot) => heard.push(snapshot.phase));
    await updater.installPendingUpdate(undefined, { confirmed: true });
    stop();
    expect(heard).toContain("downloading");
  });

  it("keeps markdown release notes out of the plain confirmation message and sizes the modal for them", async () => {
    const notes = "### Added\n\n- Bundled `read` helper";
    const updater = await updaterWithPendingUpdate(notes);
    mocks.ask.mockResolvedValue(false);
    await updater.installPendingUpdate();
    expect(mocks.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Update available",
        message: "bycoda 0.1.23 is available (you have 0.1.22).",
        size: "md",
        height: "tall",
        confirmLabel: "Install and restart",
        tone: "danger",
      }),
    );
    const request = mocks.ask.mock.calls[0]?.[0] as {
      message: string;
      body?: { props?: { notes?: string } };
    };
    expect(request.message).not.toContain("### Added");
    expect(request.body?.props?.notes).toBe(notes);
  });
  it("coalesces installs before version preflight resolves", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithPendingUpdate();
    let finish!: (version: string) => void;
    mocks.getVersion.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const first = updater.installPendingUpdate();
    const nextProgress = vi.fn();
    const second = updater.installPendingUpdate(nextProgress);
    finish("0.1.22");
    await Promise.all([first, second]);
    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(nextProgress).toHaveBeenLastCalledWith(expect.objectContaining({ phase: "available" }));
  });

  it("keeps the installed update one restart away when the user cancels the quit run", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithPendingUpdate();
    const heard: unknown[] = [];
    const stop = updater.subscribeInstallProgress((snapshot) => heard.push(snapshot));
    // request_app_restart returns once the run started; the user then cancels at its prompt.
    const result = await updater.installPendingUpdate(undefined, { confirmed: true });
    const pending = { phase: "available", currentVersion: "0.1.22", availableVersion: "0.1.23" };
    expect(result).toEqual(pending);
    expect(heard.at(-1)).toEqual(pending);

    // Restarting again needs neither another confirmation nor another download.
    expect(await updater.installPendingUpdate()).toEqual(pending);
    stop();
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledTimes(2);
    expect(mocks.relaunch).toHaveBeenLastCalledWith("request_app_restart");
  });

  it("installs on Windows only after the save-and-confirm quit run hands over", async () => {
    mocks.isWindows = true;
    mocks.download.mockResolvedValue(undefined);
    let handOver!: () => void;
    mocks.listen.mockImplementation(async (event: string, handler: () => void) => {
      expect(event).toBe("app_update_install");
      handOver = handler;
      return () => {};
    });
    const updater = await updaterWithPendingUpdate();
    const result = await updater.installPendingUpdate(undefined, { confirmed: true });

    // The plugin's Windows install exits the process, so nothing installs before the run ends.
    expect(result.phase).toBe("available");
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.downloadAndInstall).not.toHaveBeenCalled();
    expect(mocks.install).not.toHaveBeenCalled();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledWith("request_app_update_install");
    expect(mocks.listen.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.relaunch.mock.invocationCallOrder[0]!,
    );

    mocks.install.mockRejectedValueOnce(new Error("installer blocked"));
    handOver();
    expect(mocks.install).toHaveBeenCalledOnce();
    await vi.waitFor(() =>
      expect(mocks.relaunch).toHaveBeenLastCalledWith("abandon_update_install"),
    );

    // A cancelled run asks again without a second download or listener.
    await updater.installPendingUpdate();
    expect(mocks.download).toHaveBeenCalledOnce();
    expect(mocks.listen).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenLastCalledWith("request_app_update_install");
  });

  it("reports installed state with manual restart recovery when relaunch fails", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    mocks.relaunch.mockRejectedValueOnce(new Error("restart unavailable"));
    const updater = await updaterWithPendingUpdate();
    const result = await updater.installPendingUpdate();
    expect(result).toEqual(
      expect.objectContaining({
        phase: "error",
        currentVersion: "0.1.23",
        error: expect.stringContaining("Restart the app manually"),
      }),
    );
    expect(result.availableVersion).toBeUndefined();
    expect(mocks.message).toHaveBeenCalledWith(
      expect.stringContaining("The update was installed"),
      expect.anything(),
    );
    // Retrying restarts into the installed update without downloading it again.
    expect((await updater.installPendingUpdate()).phase).toBe("available");
    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledTimes(2);
  });
  it("relaunches after a successful installation", async () => {
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    const updater = await updaterWithPendingUpdate();

    await updater.installPendingUpdate();

    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });

  it("does not relaunch after installation fails", async () => {
    mocks.downloadAndInstall.mockRejectedValue(new Error("install failed"));
    const updater = await updaterWithPendingUpdate();

    const result = await updater.installPendingUpdate();

    expect(result.phase).toBe("error");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });

  it("does not relaunch when no update is pending", async () => {
    mocks.updaterEnabled = true;
    mocks.getIdentifier.mockResolvedValue("com.bycoda.desktop");
    const updater = await import("./updater");

    expect((await updater.installPendingUpdate()).phase).toBe("idle");
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });
});

describe("disabled updater", () => {
  it("coalesces a manual flow throughout delayed preflight and installation", async () => {
    mocks.updaterEnabled = true;
    let finish!: (version: string) => void;
    let installed!: () => void;
    mocks.getVersion.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    mocks.downloadAndInstall.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          installed = resolve;
        }),
    );
    mocks.check.mockResolvedValue({
      version: "0.1.23",
      downloadAndInstall: mocks.downloadAndInstall,
    });
    const updater = await import("./updater");
    const first = updater.runUpdateFlow(true);
    const second = updater.runUpdateFlow(true);
    finish("0.1.22");
    await vi.waitFor(() => expect(mocks.downloadAndInstall).toHaveBeenCalledOnce());
    const third = updater.runUpdateFlow(true);
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Update available",
        confirmLabel: "Install and restart",
        tone: "danger",
        message: expect.stringContaining("0.1.23 is available (you have 0.1.22)."),
      }),
    );
    expect(mocks.check).toHaveBeenCalledOnce();
    installed();
    await Promise.all([first, second, third]);
    expect(mocks.relaunch).toHaveBeenCalledOnce();
  });
  it("ships with the signed release feed enabled", async () => {
    const actual = await vi.importActual<typeof import("../../shared/lib/productIdentity")>(
      "../../shared/lib/productIdentity",
    );
    expect(actual.PRODUCT_IDENTITY.updaterEnabled).toBe(true);
  });

  it("does not check, install, or relaunch when updates are disabled", async () => {
    // Even an otherwise eligible identity must respect a disabled build flag.
    mocks.getIdentifier.mockResolvedValue("com.bycoda.desktop");
    const updater = await import("./updater");

    expect(await updater.isUpdaterEnabled()).toBe(false);
    expect(await updater.probeForUpdate()).toBeNull();
    expect((await updater.runUpdateFlow(true)).phase).toBe("idle");
    expect((await updater.installPendingUpdate()).phase).toBe("idle");

    expect(mocks.toastShow).toHaveBeenCalledWith({
      tone: "info",
      message: updater.updatesDisabledMessage(),
    });
    expect(mocks.check).not.toHaveBeenCalled();
    expect(mocks.downloadAndInstall).not.toHaveBeenCalled();
    expect(mocks.relaunch).not.toHaveBeenCalled();
  });
});

describe("manual check during a background flow", () => {
  it("answers a manual check that joined a background flow with the install prompt", async () => {
    mocks.updaterEnabled = true;
    mocks.downloadAndInstall.mockResolvedValue(undefined);
    mocks.check.mockResolvedValue({
      version: "0.1.23",
      downloadAndInstall: mocks.downloadAndInstall,
    });
    let finish!: (version: string) => void;
    mocks.getVersion.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const updater = await import("./updater");
    const background = updater.runUpdateFlow(false);
    const manual = updater.runUpdateFlow(true);
    finish("0.1.22");
    const [, result] = await Promise.all([background, manual]);
    expect(mocks.ask).toHaveBeenCalledOnce();
    expect(mocks.downloadAndInstall).toHaveBeenCalledOnce();
    expect(mocks.relaunch).toHaveBeenCalledOnce();
    expect(result.phase).toBe("available");
  });

  it("shows the latest-version toast when a manual check joined a background flow that found nothing", async () => {
    mocks.updaterEnabled = true;
    mocks.check.mockResolvedValue(null);
    let finish!: (version: string) => void;
    mocks.getVersion.mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    const updater = await import("./updater");
    const background = updater.runUpdateFlow(false);
    const manual = updater.runUpdateFlow(true);
    finish("0.1.22");
    await Promise.all([background, manual]);
    expect(mocks.ask).not.toHaveBeenCalled();
    expect(mocks.check).toHaveBeenCalledTimes(2);
    expect(mocks.toastShow).toHaveBeenCalledWith({
      tone: "info",
      message: "You're on the latest version.",
    });
  });

  it("leaves the result to a caller that shows it, without a second toast", async () => {
    mocks.updaterEnabled = true;
    const updater = await import("./updater");
    const phases: string[] = [];
    mocks.check.mockResolvedValue(null);
    await updater.runUpdateFlow(true, (snapshot) => phases.push(snapshot.phase));
    mocks.check.mockRejectedValue(new Error("offline"));
    await updater.runUpdateFlow(true, (snapshot) => phases.push(snapshot.phase));
    expect(phases).toEqual(["checking", "current", "checking", "error"]);
    expect(mocks.toastShow).not.toHaveBeenCalled();
  });

  it("keeps the update a running flow prompted with when a background probe finds a newer one", async () => {
    mocks.updaterEnabled = true;
    const flowInstall = vi.fn().mockResolvedValue(undefined);
    const newerInstall = vi.fn().mockResolvedValue(undefined);
    mocks.check
      .mockResolvedValueOnce({ version: "0.1.23", downloadAndInstall: flowInstall })
      .mockResolvedValueOnce({ version: "0.1.24", downloadAndInstall: newerInstall });
    let answer!: (approved: boolean) => void;
    mocks.ask.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          answer = resolve;
        }),
    );
    const updater = await import("./updater");
    const flow = updater.runUpdateFlow(true);
    await vi.waitFor(() => expect(mocks.ask).toHaveBeenCalledOnce());
    await expect(updater.probeForUpdate()).resolves.toMatchObject({ version: "0.1.24" });
    answer(true);
    await flow;
    expect(flowInstall).toHaveBeenCalledOnce();
    expect(newerInstall).not.toHaveBeenCalled();
  });

  it("keeps the newest probe's update when an older probe from another channel settles last", async () => {
    mocks.updaterEnabled = true;
    const staleInstall = vi.fn().mockResolvedValue(undefined);
    const freshInstall = vi.fn().mockResolvedValue(undefined);
    let settleStale!: (update: unknown) => void;
    mocks.check
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            settleStale = resolve;
          }),
      )
      .mockResolvedValueOnce({ version: "0.2.0", downloadAndInstall: freshInstall });
    const updater = await import("./updater");
    const stale = updater.probeForUpdate();
    await vi.waitFor(() => expect(mocks.check).toHaveBeenCalledOnce());
    // The channel switch: a newer probe answers first, then the old feed's result arrives.
    await expect(updater.probeForUpdate(true)).resolves.toMatchObject({ version: "0.2.0" });
    settleStale({ version: "0.1.23", downloadAndInstall: staleInstall });
    await stale;
    await updater.installPendingUpdate();
    expect(freshInstall).toHaveBeenCalledOnce();
    expect(staleInstall).not.toHaveBeenCalled();
  });
});

describe("background probe back-off", () => {
  const MINUTE = 60 * 1000;

  async function failingFeed() {
    mocks.updaterEnabled = true;
    mocks.check.mockRejectedValue(
      new Error("update endpoint did not respond with a successful status code"),
    );
    const updater = await import("./updater");
    const backoff = await import("./updateProbeBackoff");
    return { updater, backoff };
  }

  it("lengthens the background wait while the feed fails and restores it on success", async () => {
    const { updater, backoff } = await failingFeed();
    await expect(updater.probeForUpdate()).rejects.toThrow();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(10 * MINUTE);
    await expect(updater.probeForUpdate()).rejects.toThrow();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(20 * MINUTE);

    mocks.check.mockResolvedValue(null);
    await expect(updater.probeForUpdate()).resolves.toBeNull();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(5 * MINUTE);
  });

  it("always reaches the feed for an explicit check, which starts the wait again", async () => {
    const { updater, backoff } = await failingFeed();
    for (let streak = 0; streak < 7; streak++)
      await expect(updater.probeForUpdate()).rejects.toThrow();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(480 * MINUTE);

    mocks.check.mockClear();
    expect((await updater.runUpdateFlow(true)).phase).toBe("error");
    expect(mocks.check).toHaveBeenCalledOnce();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(5 * MINUTE);

    await expect(updater.probeForUpdate()).rejects.toThrow();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(10 * MINUTE);
    await expect(updater.probeForUpdate(true)).rejects.toThrow();
    expect(backoff.nextUpdateProbeDelayMs()).toBe(5 * MINUTE);
  });
});
