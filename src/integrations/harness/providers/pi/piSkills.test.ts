import { processConstructions } from "../processConstruction.testSupport";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  acquireHarnessBridge: vi.fn(),
  close: vi.fn(),
  frames: [] as Array<(record: Record<string, unknown>) => void>,
  killChild: vi.fn(),
  onExit: undefined as ((code: number | null) => void) | undefined,
  pushLine: vi.fn(),
  releaseBridge: vi.fn(),
  request: vi.fn(),
  resolveBinary: vi.fn(),
  resolveOmpBinary: vi.fn(),
  spawnChild: vi.fn(),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(),
}));

beforeEach(() => processConstructions.reset());
vi.mock("../../core/child", () => {
  const child = processConstructions.mock({
    acquireHarnessBridge: mocks.acquireHarnessBridge,
    killChild: mocks.killChild,
    resolveOmpBinary: mocks.resolveOmpBinary,
    resolvePiBinary: mocks.resolveBinary,
    spawnChild: mocks.spawnChild,
    unwatchChild: mocks.unwatchChild,
    watchChild: mocks.watchChild,
    writeChild: mocks.writeChild,
  });
  return {
    ...child,
    killChild: (original: import("../../core/child").ChildProcessHandle) => {
      Reflect.apply(child.unwatchChild, undefined, [original]);
      return Reflect.apply(child.killChild, undefined, [original]) as Promise<void>;
    },
  };
});

vi.mock("./piClient", () => ({
  PiRpc: class {
    pushLine = mocks.pushLine;
    request = mocks.request;
    close = mocks.close;

    constructor(
      handle: import("../../core/child").ChildProcessHandle,
      onFrame: (record: Record<string, unknown>) => void,
    ) {
      processConstructions.client(handle);
      mocks.frames.push(onFrame);
    }
  },
}));

import {
  discoverPiSkills,
  discoverOmpCommands,
  ompCommandsFromRpcData,
  piSkillsFromRpcData,
  allowedPiSkillPathsFromData,
  allowedPiSkillPaths,
} from "./piSkills";
import { OMP_FLAVOR, PI_FLAVOR } from "./piFlavor";

it("keeps enabled native/package skills and refuses an incomplete restricted catalog", () => {
  const policy = { disabledNames: ["good-css"], disabledPaths: [] };
  expect(
    allowedPiSkillPathsFromData(
      {
        commands: [
          { source: "extension", name: "review" },
          {
            source: "skill",
            name: "skill:good-css",
            sourceInfo: { path: "/skills/good-css/SKILL.md" },
          },
          {
            source: "skill",
            name: "skill:review",
            sourceInfo: { path: "/package/review/SKILL.md" },
          },
        ],
      },
      policy,
    ),
  ).toEqual(["/package/review/SKILL.md"]);
  expect(() =>
    allowedPiSkillPathsFromData({ commands: [{ source: "skill", name: "skill:review" }] }, policy),
  ).toThrow("does not report skill paths");
  expect(() => allowedPiSkillPathsFromData({}, policy)).toThrow("cannot apply");
});

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  for (const value of Object.values(mocks)) {
    if (typeof value === "function" && "mockReset" in value) {
      value.mockReset();
    }
  }
  mocks.frames.length = 0;
  mocks.onExit = undefined;
  mocks.acquireHarnessBridge.mockResolvedValue(mocks.releaseBridge);
  mocks.resolveBinary.mockResolvedValue({ path: "/bin/pi" });
  mocks.resolveOmpBinary.mockResolvedValue({ path: "/bin/omp" });
  mocks.spawnChild.mockResolvedValue(undefined);
  mocks.killChild.mockResolvedValue(undefined);
  mocks.writeChild.mockResolvedValue(undefined);
  mocks.request.mockResolvedValue({ data: { commands: [] } });
  mocks.watchChild.mockImplementation(
    (_id: string, _onLine: (line: string) => void, onExit: (code: number | null) => void) => {
      mocks.onExit = onExit;
    },
  );
});

describe("OMP native commands", () => {
  it("queries OMP in the project with config, skills and extensions enabled", async () => {
    mocks.request.mockResolvedValue({
      data: {
        commands: [
          {
            name: "orchestrate",
            source: "custom",
            description: "Select agents",
          },
        ],
      },
    });
    await expect(discoverOmpCommands("/repo-worktree")).resolves.toMatchObject([
      {
        name: "orchestrate",
        invocation: "orchestrate",
        source: "omp",
        origin: "custom",
      },
    ]);
    expect(mocks.spawnChild).toHaveBeenCalledWith(
      expect.stringMatching(/^bycoda-omp-skills-/),
      "/bin/omp",
      ["--mode", "rpc", "--no-session"],
      "/repo-worktree",
      undefined,
      "omp",
    );
    expect(mocks.request).toHaveBeenCalledWith({ type: "get_available_commands" }, 45_000);
    expect(mocks.releaseBridge).toHaveBeenCalledOnce();
  });

  it("preserves metadata from all command origins and escapes reserved Bycoda commands", () => {
    expect(
      ompCommandsFromRpcData({
        commands: [
          { name: "plan", source: "builtin" },
          { name: "compact", source: "builtin" },
          { name: "new", source: "builtin" },
          { name: "new-session", source: "builtin" },
          { name: "add-to-folder", source: "builtin" },
          {
            name: "Review_Code",
            source: "custom",
            aliases: ["review", null],
            description: "Choose reviewer",
            input: { hint: "<reviewer> [path]" },
            subcommands: [
              {
                name: "list",
                description: "List reviewers",
                usage: "list --all",
              },
              null,
            ],
          },
          { name: "Review_Code", description: "duplicate" },
          { name: "skill:design", source: "skill" },
          { name: "mcp:search", source: "mcp" },
          { name: "file", source: "file" },
          { name: "extension", source: "extension" },
          { name: "" },
          { name: "bad command" },
          null,
        ],
      }),
    ).toEqual([
      {
        name: "plan",
        invocation: "omp:plan",
        description: "",
        source: "omp",
        origin: "builtin",
      },
      {
        name: "compact",
        invocation: "omp:compact",
        description: "",
        source: "omp",
        origin: "builtin",
      },
      {
        name: "new",
        invocation: "new",
        description: "",
        source: "omp",
        origin: "builtin",
      },
      {
        name: "new-session",
        invocation: "new-session",
        description: "",
        source: "omp",
        origin: "builtin",
      },
      {
        name: "add-to-folder",
        invocation: "omp:add-to-folder",
        description: "",
        source: "omp",
        origin: "builtin",
      },
      {
        name: "Review_Code",
        invocation: "Review_Code",
        source: "omp",
        origin: "custom",
        description: "Choose reviewer",
        aliases: ["review"],
        inputHint: "<reviewer> [path]",
        subcommands: [{ name: "list", description: "List reviewers", usage: "list --all" }],
      },
      {
        name: "skill:design",
        invocation: "skill:design",
        description: "",
        source: "omp",
        origin: "skill",
      },
      {
        name: "mcp:search",
        invocation: "mcp:search",
        description: "",
        source: "omp",
        origin: "mcp",
      },
      {
        name: "file",
        invocation: "file",
        description: "",
        source: "omp",
        origin: "file",
      },
      {
        name: "extension",
        invocation: "extension",
        description: "",
        source: "omp",
        origin: "extension",
      },
    ]);
  });

  it.each([undefined, {}, { commands: null }])("rejects malformed inventories: %j", (value) => {
    expect(() => ompCommandsFromRpcData(value)).toThrow(/commands/);
  });
});

describe("piSkillsFromRpcData", () => {
  it("keeps the first valid row for each Pi skill invocation", () => {
    expect(
      piSkillsFromRpcData({
        commands: [
          { name: "help", description: "Help", source: "builtin" },
          {
            name: "skill:architect",
            description: "Design before implementation.",
            source: "skill",
            sourceInfo: { path: "/tmp/architect/SKILL.md" },
          },
          {
            name: "skill:architect",
            description: "Duplicate",
            source: "skill",
          },
          { name: "skill:", source: "skill" },
          { name: 42, source: "skill" },
        ],
      }),
    ).toEqual([
      {
        name: "architect",
        description: "Design before implementation.",
        invocation: "skill:architect",
        source: "pi",
      },
    ]);
  });

  it.each([undefined, null, {}, { commands: null }])(
    "rejects a malformed commands envelope: %j",
    (data) => expect(() => piSkillsFromRpcData(data)).toThrow(/commands/),
  );
});

describe("discoverPiSkills", () => {
  it("gives Oh My Pi no native skill list, since it reports no paths and has no --skill flag", async () => {
    const spawned = mocks.spawnChild.mock.calls.length;
    await expect(
      allowedPiSkillPaths(OMP_FLAVOR, "/repo", { disabledNames: ["x"], disabledPaths: [] }),
    ).resolves.toBeUndefined();
    expect(mocks.spawnChild).toHaveBeenCalledTimes(spawned);
  });

  it("cancels a held restricted catalog RPC and cleans up its isolated child", async () => {
    const response = deferred<Record<string, unknown>>();
    const controller = new AbortController();
    mocks.request.mockReturnValue(response.promise);
    const discovery = allowedPiSkillPaths(
      PI_FLAVOR,
      "/repo",
      { disabledNames: ["fixture-disabled"], disabledPaths: [] },
      controller.signal,
    );
    const rejected = expect(discovery).rejects.toThrow("fixture probe cancelled");
    await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledTimes(1));
    const childId = mocks.spawnChild.mock.calls[0][0];
    controller.abort(new Error("fixture probe cancelled"));
    await rejected;
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.killChild).toHaveBeenCalledWith(childId);
    expect(mocks.releaseBridge).toHaveBeenCalledOnce();
    const original = processConstructions.created.find((handle) => handle.sessionId === childId)!;
    expect(original).toBeDefined();
    for (const kind of ["client", "watch", "spawn", "unwatch", "kill"] as const) {
      expect(
        processConstructions.operations
          .filter((operation) => operation.kind === kind && operation.handle.sessionId === childId)
          .map((operation) => operation.handle),
      ).toEqual([original]);
    }
    response.resolve({ data: { commands: [] } });
  });

  it("releases a bridge acquired after restricted discovery has been cancelled", async () => {
    const bridge = deferred<() => void>();
    const controller = new AbortController();
    mocks.acquireHarnessBridge.mockReturnValue(bridge.promise);
    const discovery = allowedPiSkillPaths(
      PI_FLAVOR,
      "/repo",
      { disabledNames: ["fixture-disabled"], disabledPaths: [] },
      controller.signal,
    );
    const rejected = expect(discovery).rejects.toThrow("fixture bridge cancelled");
    await vi.waitFor(() => expect(mocks.acquireHarnessBridge).toHaveBeenCalledOnce());
    controller.abort(new Error("fixture bridge cancelled"));
    await rejected;
    expect(mocks.spawnChild).not.toHaveBeenCalled();
    bridge.resolve(mocks.releaseBridge);
    await vi.waitFor(() => expect(mocks.releaseBridge).toHaveBeenCalledOnce());
  });

  it("does not issue a catalog request after a cancelled spawn finishes late", async () => {
    const launch = deferred<void>();
    const controller = new AbortController();
    mocks.spawnChild.mockReturnValue(launch.promise);
    const discovery = allowedPiSkillPaths(
      PI_FLAVOR,
      "/repo",
      { disabledNames: ["fixture-disabled"], disabledPaths: [] },
      controller.signal,
    );
    const rejected = expect(discovery).rejects.toThrow("fixture spawn cancelled");
    await vi.waitFor(() => expect(mocks.spawnChild).toHaveBeenCalledOnce());
    controller.abort(new Error("fixture spawn cancelled"));
    await rejected;
    launch.resolve();
    await Promise.resolve();
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.killChild).toHaveBeenCalledWith(mocks.spawnChild.mock.calls[0][0]);
    expect(mocks.releaseBridge).toHaveBeenCalledOnce();
  });

  it("loads skills through an isolated sessionless Pi probe", async () => {
    mocks.request.mockResolvedValue({
      data: {
        commands: [
          {
            name: "skill:architect",
            description: "Design first.",
            source: "skill",
          },
        ],
      },
    });

    await expect(discoverPiSkills("/repo")).resolves.toEqual([
      {
        name: "architect",
        description: "Design first.",
        invocation: "skill:architect",
        source: "pi",
      },
    ]);

    expect(mocks.acquireHarnessBridge).toHaveBeenCalledOnce();
    const [childId, command, args, cwd] = mocks.spawnChild.mock.calls[0]!;
    expect(childId).toMatch(/^bycoda-pi-skills-/);
    expect(command).toBe("/bin/pi");
    expect(args).toEqual(["--mode", "rpc", "--no-session"]);
    expect(cwd).toBe("/repo");
    expect(mocks.request).toHaveBeenCalledWith({ type: "get_commands" }, 45_000);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.unwatchChild).toHaveBeenCalledWith(childId);
    expect(mocks.killChild).toHaveBeenCalledWith(childId);
    expect(mocks.releaseBridge).toHaveBeenCalledOnce();
  });

  it("denies extension UI requests that require a reply", async () => {
    const response = deferred<Record<string, unknown>>();
    mocks.request.mockReturnValue(response.promise);
    const discovery = discoverPiSkills("/repo");
    await vi.waitFor(() => expect(mocks.frames).toHaveLength(1));
    const childId = mocks.spawnChild.mock.calls[0]![0] as string;

    mocks.frames[0]!({
      type: "extension_ui_request",
      id: "ui-1",
      method: "confirm",
      title: "Continue?",
    });
    await vi.waitFor(() => expect(mocks.writeChild).toHaveBeenCalledOnce());
    const original = processConstructions.created.find((handle) => handle.sessionId === childId)!;
    expect(original).toBeDefined();
    expect(
      processConstructions.operations
        .filter(
          (operation) => operation.kind === "client" && operation.handle.sessionId === childId,
        )
        .map((operation) => operation.handle),
    ).toEqual([original]);
    expect(
      processConstructions.operations
        .filter((operation) => operation.kind === "write" && operation.handle.sessionId === childId)
        .map((operation) => operation.handle),
    ).toEqual([original]);
    expect(mocks.writeChild).toHaveBeenCalledWith(
      childId,
      JSON.stringify({
        type: "extension_ui_response",
        id: "ui-1",
        cancelled: true,
      }),
    );

    response.resolve({ data: { commands: [] } });
    await discovery;
  });

  it("cleans up after request and response failures", async () => {
    mocks.request.mockRejectedValueOnce(new Error("rpc failed"));
    await expect(discoverPiSkills("/repo")).rejects.toThrow("rpc failed");
    expect(mocks.killChild).toHaveBeenCalledOnce();
    expect(mocks.releaseBridge).toHaveBeenCalledOnce();

    mocks.request.mockResolvedValueOnce({ data: {} });
    await expect(discoverPiSkills("/repo")).rejects.toThrow(/commands/);
    expect(mocks.killChild).toHaveBeenCalledTimes(2);
    expect(mocks.releaseBridge).toHaveBeenCalledTimes(2);
  });

  it("uses a unique child id for each probe", async () => {
    await discoverPiSkills("/repo");
    await discoverPiSkills("/repo");
    expect(mocks.spawnChild.mock.calls[0]![0]).not.toBe(mocks.spawnChild.mock.calls[1]![0]);
  });
});
