import { beforeEach, expect, it, vi } from "vitest";
import { getLanguagePreference, setLanguagePreference } from "../../../shared/i18n";
import { createCodeTerminal } from "./codeTerminalController";

const mocks = vi.hoisted(() => ({
  host: vi.fn(),
  request: vi.fn(),
  profiles: vi.fn(),
  queue: vi.fn(),
  discard: vi.fn(),
  stop: vi.fn(async (_id: string) => {}),
}));
vi.mock("../../connections/public/hostFeatureClient", () => ({ featureHost: mocks.host }));
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  remoteRequest: mocks.request,
}));
vi.mock("../../../platform/tauri/pty", () => ({ stopPtyCommand: mocks.stop }));
vi.mock("../model/terminalProfiles", () => ({
  listTerminalProfiles: mocks.profiles,
  loadTerminalProfile: () => "bash",
}));
vi.mock("../model/terminalLaunchCommand", () => ({
  queueTerminalRun: mocks.queue,
  discardTerminalRun: mocks.discard,
}));

const options = {
  cwd: "C:/project/tree",
  projectCwd: "remote://environment/C:/project",
  native: false,
  command: "Write-Output 'hello'",
  shellKind: "powershell" as const,
  isCurrent: () => true,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.host.mockResolvedValue({
    machine: { id: "machine", environmentId: "environment" },
    projectId: "project",
  });
});

it.each(["~", "C:/project"])(
  "never runs a conversation of another computer on this one (%s)",
  async (projectCwd) => {
    const controller = createCodeTerminal({ ...options, projectCwd });
    await controller.start();
    expect(controller.snapshot().error).toContain(
      "Commands cannot run on this conversation's computer.",
    );
    for (const call of [mocks.host, mocks.request, mocks.queue, mocks.profiles])
      expect(call).not.toHaveBeenCalled();
  },
);

it("waits for final output page after exit and pins reads to original machine", async () => {
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [{ id: "pwsh", kind: "pwsh" }] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockResolvedValueOnce({
      output: "first",
      cursor: 5,
      truncated: false,
      hasMore: true,
      terminal: { state: "exited", exitCode: 7 },
    })
    .mockResolvedValueOnce({
      output: "last",
      cursor: 9,
      truncated: false,
      hasMore: false,
      terminal: { state: "exited", exitCode: 7 },
    });
  const controller = createCodeTerminal(options);
  await controller.start();
  expect(controller.snapshot().phase).toBe("running");
  await controller.refresh();
  expect(controller.snapshot()).toMatchObject({
    phase: "exited",
    output: "firstlast",
    exitCode: 7,
  });
  expect(mocks.host).toHaveBeenCalledTimes(1);
  expect(
    mocks.request.mock.calls.every((args) => args[0] === "machine" && args[5] === "environment"),
  ).toBe(true);
  await controller.start();
  expect(mocks.request.mock.calls.filter((args) => args[1] === "terminals.create")).toHaveLength(1);
});

it("shares the initial output read with polling so chunks are never duplicated", async () => {
  let finishRead!: (value: unknown) => void;
  const pending = new Promise((resolve) => {
    finishRead = resolve;
  });
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockReturnValueOnce(pending);
  const controller = createCodeTerminal(options);
  const start = controller.start();
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(3));
  const poll = controller.refresh();
  expect(mocks.request).toHaveBeenCalledTimes(3);
  finishRead({
    output: "once",
    cursor: 4,
    truncated: false,
    hasMore: false,
    terminal: { state: "exited", exitCode: 0 },
  });
  await Promise.all([start, poll]);
  expect(controller.snapshot().output).toBe("once");
});

it("stops the original Host process and drains the retained output before dismissal", async () => {
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "zsh" })
    .mockResolvedValueOnce({
      output: "",
      cursor: 0,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    })
    .mockResolvedValueOnce({ accepted: true })
    .mockResolvedValueOnce({
      output: "final",
      cursor: 5,
      truncated: false,
      hasMore: false,
      terminal: { state: "exited", exitCode: 130 },
    });
  const controller = createCodeTerminal(options);
  await controller.start();
  expect(controller.canDismiss()).toBe(false);
  await controller.stop();
  expect(mocks.request.mock.calls.map(([, method]) => method)).toEqual([
    "terminals.list",
    "terminals.create",
    "terminals.read",
    "terminals.interrupt",
    "terminals.read",
  ]);
  // The Host's code for a stopped process is not the command's own.
  expect(controller.snapshot()).toMatchObject({ phase: "exited", output: "final", exitCode: null });
  expect(controller.canDismiss()).toBe(true);
});

it("keeps a refused Host stop running and never trusts a later exit code", async () => {
  const running = {
    output: "",
    cursor: 0,
    truncated: false,
    hasMore: false,
    terminal: { state: "running", exitCode: null },
  };
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "zsh" })
    .mockResolvedValueOnce(running)
    .mockRejectedValueOnce(new Error("Terminal stop was not confirmed"))
    .mockResolvedValueOnce({ ...running, terminal: { state: "exited", exitCode: 1 } });
  const controller = createCodeTerminal(options);
  await controller.start();
  await controller.stop();
  expect(controller.snapshot().phase).toBe("running");
  expect(controller.snapshot().error).toContain("Terminal stop was not confirmed");
  await controller.refresh();
  expect(controller.snapshot()).toMatchObject({ phase: "exited", exitCode: null });
});

async function nativeRun() {
  mocks.profiles.mockResolvedValue({
    profiles: [{ id: "pwsh", name: "PowerShell", kind: "pwsh" }],
  });
  const controller = createCodeTerminal({ ...options, native: true });
  await controller.start();
  return { controller, run: mocks.queue.mock.calls[0][1] };
}

it("finishes a stopped local command once, with its last output and an unknown code", async () => {
  const { controller, run } = await nativeRun();
  run.onOutput("first ");
  mocks.stop.mockImplementationOnce(async () => {
    run.onOutput("last");
    run.onExit(1);
  });
  await controller.stop();
  const finished = controller.snapshot();
  expect(finished).toMatchObject({ phase: "exited", exitCode: null, output: "first last" });
  run.onError("late");
  run.onExit(0);
  await controller.stop();
  expect(controller.snapshot()).toBe(finished);
  expect(mocks.stop).toHaveBeenCalledExactlyOnceWith(finished.id);
});

it.each(["without an exit event", "when the last output was not confirmed"])(
  "finishes a confirmed local stop %s",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const { controller, run } = await nativeRun();
      run.onOutput("so far");
      if (kind.startsWith("when"))
        mocks.stop.mockImplementationOnce(async () => run.onError("Output not confirmed"));
      const stopped = controller.stop();
      await vi.advanceTimersByTimeAsync(1_000);
      await stopped;
      expect(controller.snapshot()).toMatchObject({
        phase: "exited",
        exitCode: null,
        output: "so far",
        error: undefined,
      });
    } finally {
      vi.useRealTimers();
    }
  },
);

it("never finishes a local command whose stop failed, and can stop it again", async () => {
  vi.useFakeTimers();
  try {
    const { controller } = await nativeRun();
    mocks.stop.mockRejectedValueOnce(new Error("Stopping the command was not confirmed."));
    const failed = controller.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await failed;
    expect(controller.snapshot()).toMatchObject({
      phase: "unknown",
      error: "Stopping the command was not confirmed.",
    });
    const stopped = controller.stop();
    await vi.advanceTimersByTimeAsync(1_000);
    await stopped;
    expect(controller.snapshot()).toMatchObject({ phase: "exited", error: undefined });
  } finally {
    vi.useRealTimers();
  }
});

it("never falls back to native or repeats an unknown Host creation", async () => {
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [{ id: "pwsh", kind: "pwsh" }] })
    .mockRejectedValueOnce(new Error("Connection lost"));
  const controller = createCodeTerminal(options);
  await controller.start();
  await controller.start();
  await controller.refresh();
  expect(controller.snapshot()).toMatchObject({ phase: "unknown", error: "Connection lost" });
  expect(mocks.queue).not.toHaveBeenCalled();
  expect(mocks.request.mock.calls.filter((args) => args[1] === "terminals.create")).toHaveLength(1);
  await controller.stop();
  expect(controller.snapshot().error).toContain("Terminal identity is unknown");
});

it.each([
  ["RPC_WS_OVERLOAD", true],
  ["RPC_WS_INTERRUPTED", false],
] as const)("classifies %s without resending terminal creation", async (code, deferred) => {
  const reason = Object.assign(new Error("Could not start terminal"), { code });
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockRejectedValueOnce(reason);
  const controller = createCodeTerminal(options);
  await controller.start();
  await controller.start();
  if (deferred)
    expect(controller.snapshot()).toMatchObject({ phase: "not-started", actionError: reason });
  else {
    expect(controller.snapshot().error).toMatch(/outcome is unknown/i);
    expect(controller.snapshot().actionError).toBeUndefined();
  }
  expect(
    mocks.request.mock.calls.filter(([, method]) => method === "terminals.create"),
  ).toHaveLength(1);
});

it("refuses stale conversation after asynchronous shell discovery", async () => {
  mocks.profiles.mockResolvedValue({
    profiles: [{ id: "pwsh", name: "PowerShell", kind: "pwsh" }],
  });
  const isCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  const controller = createCodeTerminal({ ...options, native: true, isCurrent });
  await controller.start();
  expect(mocks.queue).not.toHaveBeenCalled();
  expect(controller.snapshot().phase).toBe("unknown");
});

it("localizes oversized command, read-only Host, and missing profile reasons in non-English locales", async () => {
  const previous = getLanguagePreference();
  await setLanguagePreference("tr");
  try {
    const oversized = createCodeTerminal({
      ...options,
      command: "a".repeat(10_001),
    });
    await oversized.start();
    expect(oversized.snapshot().error).toBe(
      "Komut 1 ile 10000 karakter arasında olmalı ve NUL baytı içermemelidir.",
    );

    mocks.request.mockResolvedValueOnce({ writable: false, profiles: [] });
    const readOnly = createCodeTerminal(options);
    await readOnly.start();
    expect(readOnly.snapshot().error).toBe("Bu terminal salt okunurdur.");

    mocks.profiles.mockResolvedValueOnce({
      profiles: [{ id: "bash", name: "Bash", kind: "bash" }],
    });
    const missingProfile = createCodeTerminal({
      ...options,
      native: true,
      shellKind: "powershell",
    });
    await missingProfile.start();
    expect(missingProfile.snapshot().error).toBe(
      "powershell ile eşleşen yüklü bir kabuk bulunamadı.",
    );
  } finally {
    await setLanguagePreference(previous);
  }
});

it("uses matching native shell and captures bounded output plus real exit", async () => {
  mocks.profiles.mockResolvedValue({
    profiles: [
      { id: "bash", name: "Bash", kind: "git-bash" },
      { id: "pwsh", name: "PowerShell", kind: "pwsh" },
    ],
  });
  const controller = createCodeTerminal({ ...options, native: true });
  await controller.start();
  const run = mocks.queue.mock.calls[0][1];
  expect(controller.snapshot().profile).toBe("pwsh");
  run.onOutput("x".repeat(40_000));
  run.onExit(2);
  expect(controller.snapshot()).toMatchObject({ phase: "exited", exitCode: 2, truncated: true });
  expect(controller.snapshot().output).toHaveLength(30_000);
  run.onOutput("🚀".repeat(20_000));
  expect(controller.snapshot().output).toBe("🚀".repeat(15_000));
  run.onOutput("a" + "\u0301".repeat(30_000));
  expect(controller.snapshot().output).toBe("");
});

it("does not notify listeners for an empty read with unchanged phase and error", async () => {
  const empty = {
    output: "",
    cursor: 0,
    truncated: false,
    hasMore: false,
    terminal: { state: "running", exitCode: null },
  };
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ ...empty, output: "next", cursor: 4 });
  const controller = createCodeTerminal(options);
  await controller.start();
  const listener = vi.fn();
  controller.subscribe(listener);
  const before = controller.snapshot();
  await expect(controller.refresh()).resolves.toBe("idle");
  expect(controller.snapshot()).toBe(before);
  expect(listener).not.toHaveBeenCalled();
  await expect(controller.refresh()).resolves.toBe("progress");
  expect(controller.snapshot().output).toBe("next");
  expect(listener).toHaveBeenCalledTimes(1);
});

it("reports failed reads once per distinct error and recovers in one notification", async () => {
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockResolvedValueOnce({
      output: "a",
      cursor: 1,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    })
    .mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({
      output: "b",
      cursor: 2,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    });
  const controller = createCodeTerminal(options);
  await controller.start();
  const listener = vi.fn();
  controller.subscribe(listener);
  await expect(controller.refresh()).resolves.toBe("failed");
  await expect(controller.refresh()).resolves.toBe("failed");
  expect(listener).toHaveBeenCalledTimes(1);
  expect(controller.snapshot()).toMatchObject({ phase: "unknown", error: "offline" });
  await expect(controller.refresh()).resolves.toBe("progress");
  expect(listener).toHaveBeenCalledTimes(2);
  expect(controller.snapshot()).toMatchObject({ phase: "running", output: "ab", error: undefined });
});

it("retains output through a transient read failure and never launches the command again", async () => {
  const outage = Object.assign(new Error("Host is stopping."), { code: "HOST_STOPPING" });
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockResolvedValueOnce({
      output: "a",
      cursor: 1,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    })
    .mockRejectedValueOnce(outage)
    .mockResolvedValueOnce({
      output: "b",
      cursor: 2,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    });
  const controller = createCodeTerminal(options);
  await controller.start();
  await expect(controller.refresh()).resolves.toBe("failed");
  expect(controller.snapshot()).toMatchObject({ phase: "running", output: "a", readError: outage });
  await expect(controller.refresh()).resolves.toBe("progress");
  expect(controller.snapshot()).toMatchObject({
    phase: "running",
    output: "ab",
    readError: undefined,
  });
  expect(
    mocks.request.mock.calls.filter(([, method]) => method === "terminals.create"),
  ).toHaveLength(1);
});

it("trims remote output at a grapheme boundary without losing order", async () => {
  mocks.request
    .mockResolvedValueOnce({ writable: true, profiles: [] })
    .mockResolvedValueOnce({ id: "terminal", shell: "PowerShell" })
    .mockResolvedValueOnce({
      output: "x".repeat(29_999) + "é" + "tail",
      cursor: 1,
      truncated: false,
      hasMore: false,
      terminal: { state: "running", exitCode: null },
    });
  const controller = createCodeTerminal(options);
  await controller.start();
  const { output, truncated } = controller.snapshot();
  expect(truncated).toBe(true);
  expect(output.length).toBeLessThanOrEqual(30_000);
  expect(output.endsWith("étail")).toBe(true);
});
