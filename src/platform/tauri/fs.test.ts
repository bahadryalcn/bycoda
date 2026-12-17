import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import "../../app/model/fileUiAdapters";
import {
  gitCommit,
  gitFetch,
  gitPull,
  gitStash,
  gitHeadMessage,
  isCheckoutBlockedByChanges,
  listProjectFiles,
  listSkills,
  pickNativeFolders as pickFolders,
  pickCodeWorkspaceFile,
  pickFiles,
  pickImageFiles,
  pickFolders as pickProjectFolders,
  resolveProjectLocation,
  readProjectImage,
  prepareLocalFileCopy,
  setRemoteCommandRunner,
  statFilesSettled,
} from "./fs";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));
vi.mock("../../shared/i18n/core", () => ({ t: (text: string) => `translated:${text}` }));

const picker = vi.hoisted(() => ({ openFolderPicker: vi.fn() }));
vi.mock("../../features/projects/ui/openFolderPicker", () => picker);

it("shares a snapshot across callers while allowing either caller to cancel", async () => {
  const path = "remote://machine/project/video.mp4";
  const cancel = new AbortController();
  const progress = vi.fn();
  let completeRead!: () => void;
  const waiting = new Promise<void>((resolve) => {
    completeRead = resolve;
  });
  const read = vi.fn(async (command: string) => {
    if (command === "read_file_info") return { size: 1, version: "one" };
    await waiting;
    return { offset: 0, length: 1, data: "AA==" };
  });
  setRemoteCommandRunner(read);
  const native = vi.mocked(invoke);
  native.mockReset().mockImplementation(async (command) => {
    if (command === "begin_remote_file_copy") return "id";
    if (command === "finish_remote_file_copy") return "video.mp4";
    return null;
  });
  const closed = prepareLocalFileCopy(path, { signal: cancel.signal });
  const opened = prepareLocalFileCopy(path, { onProgress: progress });
  await vi.waitFor(() => expect(progress).toHaveBeenCalledWith(0, 1));
  cancel.abort();
  await expect(closed).rejects.toMatchObject({ name: "AbortError" });
  completeRead();
  await expect(opened).resolves.toBe("video.mp4");
  expect(read.mock.calls.filter(([command]) => command === "read_file_chunk")).toHaveLength(1);
  expect(
    native.mock.calls.filter(([command]) => command === "begin_remote_file_copy"),
  ).toHaveLength(1);
  expect(native).not.toHaveBeenCalledWith("cancel_remote_file_copy", expect.anything());
});

it("starts a separate transfer for a changed version and cancels the last subscriber", async () => {
  const path = "remote://machine/project/video.mp4";
  const old = new AbortController();
  const current = new AbortController();
  let version = "one";
  const read = vi.fn((command: string, _args: unknown) =>
    command === "read_file_info" ? Promise.resolve({ size: 1, version }) : new Promise(() => {}),
  );
  setRemoteCommandRunner(read);
  const native = vi.mocked(invoke);
  native
    .mockReset()
    .mockImplementation(async (command, args) =>
      command === "begin_remote_file_copy" ? (args as { key: string }).key : null,
    );
  const first = prepareLocalFileCopy(path, { signal: old.signal });
  await vi.waitFor(() =>
    expect(read).toHaveBeenCalledWith(
      "read_file_chunk",
      expect.objectContaining({ version: "one" }),
    ),
  );
  version = "two";
  const second = prepareLocalFileCopy(path, { signal: current.signal });
  await vi.waitFor(() =>
    expect(read).toHaveBeenCalledWith(
      "read_file_chunk",
      expect.objectContaining({ version: "two" }),
    ),
  );
  old.abort();
  current.abort();
  await expect(first).rejects.toMatchObject({ name: "AbortError" });
  await expect(second).rejects.toMatchObject({ name: "AbortError" });
  await vi.waitFor(() => {
    for (const version of ["one", "two"]) {
      expect(native).toHaveBeenCalledWith("cancel_remote_file_copy", {
        id: JSON.stringify([path, version]),
      });
    }
  });
});

it("checks remote image metadata before a read and rejects growth in a base64 reply", async () => {
  const cap = 20 * 1024 * 1024;
  const root = "remote://machine/project";
  const path = `${root}/image.png`;
  const read = vi.fn().mockResolvedValueOnce({ size: cap + 1 });
  setRemoteCommandRunner(read);

  await expect(readProjectImage(root, "image.png")).rejects.toThrow("Document image exceeds 20 MB");
  expect(read.mock.calls).toEqual([["read_file_info", { path }]]);

  read.mockClear();
  read
    .mockResolvedValueOnce({ size: cap })
    .mockResolvedValueOnce(Buffer.alloc(cap + 1).toString("base64"));
  await expect(readProjectImage(root, "image.png")).rejects.toThrow("Document image exceeds 20 MB");
  expect(read.mock.calls).toEqual([
    ["read_file_info", { path }],
    ["read_binary_file", { path }],
  ]);
});

it("routes project and session folder requests through the in-app browser", async () => {
  picker.openFolderPicker.mockResolvedValueOnce(["/work/project"]);
  await expect(pickProjectFolders("Choose session project", false)).resolves.toEqual([
    "/work/project",
  ]);
  expect(picker.openFolderPicker).toHaveBeenCalledWith({
    title: "Choose session project",
    multiple: false,
  });
});

it("requires native approval before returning an in-app selected project", async () => {
  vi.mocked(invoke).mockReset();
  picker.openFolderPicker.mockResolvedValueOnce(["/work/project"]);
  vi.mocked(invoke).mockRejectedValueOnce(new Error("File access was not approved"));
  await expect(pickProjectFolders()).rejects.toThrow("File access was not approved");
  expect(invoke).toHaveBeenCalledWith("authorize_project_path", { path: "/work/project" });
});

it("does not request native approval when the in-app picker is cancelled", async () => {
  vi.mocked(invoke).mockReset();
  picker.openFolderPicker.mockResolvedValueOnce([]);
  await expect(pickProjectFolders()).resolves.toEqual([]);
  expect(invoke).not.toHaveBeenCalled();
});

describe("pickFolders", () => {
  it("translates default native titles without changing picker selection modes", async () => {
    for (const [pick, title, directory, multiple] of [
      [pickFolders, "Open projects", true, true],
      [pickCodeWorkspaceFile, "Choose workspace", false, false],
      [pickFiles, "Attach files", false, true],
      [pickImageFiles, "Insert images", false, true],
    ] as const) {
      vi.mocked(open).mockResolvedValueOnce(null);
      await pick();
      expect(open).toHaveBeenLastCalledWith(
        expect.objectContaining({ title: `translated:${title}`, directory, multiple }),
      );
    }
  });
  it("can request a single project folder", async () => {
    vi.mocked(open).mockResolvedValueOnce("/a/project");
    await expect(pickFolders("Choose session project", false)).resolves.toEqual(["/a/project"]);
    expect(vi.mocked(open).mock.lastCall?.[0]).toMatchObject({
      directory: true,
      multiple: false,
      title: "Choose session project",
    });
  });
  it("returns every folder chosen in one pass", async () => {
    vi.mocked(open).mockResolvedValueOnce(["/a/one", "/a/two"]);
    await expect(pickFolders()).resolves.toEqual(["/a/one", "/a/two"]);
    expect(vi.mocked(open).mock.lastCall?.[0]).toMatchObject({
      directory: true,
      multiple: true,
    });
  });

  it("handles the dialog returning a bare string for a single folder", async () => {
    vi.mocked(open).mockResolvedValueOnce("/a/only");
    await expect(pickFolders()).resolves.toEqual(["/a/only"]);
  });

  it("returns nothing when the dialog is dismissed", async () => {
    vi.mocked(open).mockResolvedValueOnce(null);
    await expect(pickFolders()).resolves.toEqual([]);
  });
});

describe("isCheckoutBlockedByChanges", () => {
  it("detects git's tracked-file checkout error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.",
      ),
    ).toBe(true);
  });

  it("detects git's untracked-file checkout error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them before you switch branches.",
      ),
    ).toBe(true);
  });

  it("detects the mapped app error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "Your local changes would be overwritten. Commit or stash them first.",
      ),
    ).toBe(true);
  });

  it("ignores unrelated git errors", () => {
    expect(isCheckoutBlockedByChanges("Branch missing not found")).toBe(false);
    expect(isCheckoutBlockedByChanges("Not a git repository")).toBe(false);
  });
});

describe("listSkills", () => {
  it("invokes list_skills with cwd and disabledPaths", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listSkills("/repo", ["/repo/.agents/skills/review/SKILL.md"]);
    expect(invoke).toHaveBeenCalledWith("list_skills", {
      cwd: "/repo",
      disabledPaths: ["/repo/.agents/skills/review/SKILL.md"],
    });
  });

  it("passes null when disabledPaths is omitted", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listSkills("/repo");
    expect(invoke).toHaveBeenCalledWith("list_skills", {
      cwd: "/repo",
      disabledPaths: null,
    });
  });
});

describe("resolveProjectLocation", () => {
  it("passes the saved filesystem identity to the backend", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      path: "/repo-renamed",
      identity: "unix:1:2",
    });

    await expect(resolveProjectLocation("/repo", "unix:1:2")).resolves.toEqual({
      path: "/repo-renamed",
      identity: "unix:1:2",
    });
    expect(invoke).toHaveBeenCalledWith("resolve_project_location", {
      path: "/repo",
      identity: "unix:1:2",
    });
  });

  it("uses null until the project has a saved identity", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await resolveProjectLocation("/repo");
    expect(invoke).toHaveBeenCalledWith("resolve_project_location", {
      path: "/repo",
      identity: null,
    });
  });
});

describe("gitCommit", () => {
  it("invokes git_commit without amend by default", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await gitCommit("/repo", "Add feature");
    expect(invoke).toHaveBeenCalledWith("git_commit", {
      cwd: "/repo",
      message: "Add feature",
      amend: false,
    });
  });

  it("passes amend when requested", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await gitCommit("/repo", "Fix feature", true);
    expect(invoke).toHaveBeenCalledWith("git_commit", {
      cwd: "/repo",
      message: "Fix feature",
      amend: true,
    });
  });
});

describe("git option flags", () => {
  it("sends signoff, rebase, and prune only when asked for", async () => {
    vi.mocked(invoke).mockResolvedValue(undefined);
    await gitCommit("/repo", "Msg", false, true);
    expect(invoke).toHaveBeenLastCalledWith("git_commit", {
      cwd: "/repo",
      message: "Msg",
      amend: false,
      signoff: true,
    });
    await gitPull("/repo");
    expect(invoke).toHaveBeenLastCalledWith("git_pull", { cwd: "/repo" });
    await gitPull("/repo", true);
    expect(invoke).toHaveBeenLastCalledWith("git_pull", {
      cwd: "/repo",
      rebase: true,
    });
    await gitFetch("/repo");
    expect(invoke).toHaveBeenLastCalledWith("git_fetch", { cwd: "/repo" });
    await gitFetch("/repo", true);
    expect(invoke).toHaveBeenLastCalledWith("git_fetch", {
      cwd: "/repo",
      prune: true,
    });
    await gitStash("/repo", undefined, "staged");
    expect(invoke).toHaveBeenLastCalledWith("git_stash", {
      cwd: "/repo",
      message: null,
      mode: "staged",
    });
  });
});

describe("gitHeadMessage", () => {
  it("invokes git_head_message with cwd", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("Subject\n\nBody");
    await expect(gitHeadMessage("/repo")).resolves.toBe("Subject\n\nBody");
    expect(invoke).toHaveBeenCalledWith("git_head_message", { cwd: "/repo" });
  });
});

describe("listProjectFiles", () => {
  const entries = [
    { name: "a.ts", relative: "src/a.ts" },
    { name: "README.md", relative: "README.md" },
  ];

  it("rebuilds absolute paths from a Windows-style root", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      root: "C:/Users/me/proj",
      files: entries,
    });
    await expect(listProjectFiles("C:\\Users\\me\\proj")).resolves.toEqual([
      { name: "a.ts", path: "C:/Users/me/proj/src/a.ts", relative: "src/a.ts" },
      {
        name: "README.md",
        path: "C:/Users/me/proj/README.md",
        relative: "README.md",
      },
    ]);
  });

  it("rebuilds absolute paths from POSIX roots, including a bare slash", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      root: "/home/me/proj",
      files: entries,
    });
    const posix = await listProjectFiles("/home/me/proj");
    expect(posix[0]).toEqual({
      name: "a.ts",
      path: "/home/me/proj/src/a.ts",
      relative: "src/a.ts",
    });
    vi.mocked(invoke).mockResolvedValueOnce({ root: "/", files: entries });
    expect((await listProjectFiles("/"))[1]?.path).toBe("/README.md");
  });

  it("passes a remote host's full entries through untouched", async () => {
    const full = [{ name: "a.ts", path: "remote://m/p/a.ts", relative: "a.ts" }];
    vi.mocked(invoke).mockResolvedValueOnce(full);
    await expect(listProjectFiles("/p")).resolves.toBe(full);
  });
});

describe("statFilesSettled", () => {
  it("releases machine capacity after synchronous dispatch errors", async () => {
    const path = "remote://reconnected/work/a";
    setRemoteCommandRunner(() => {
      throw new Error("Unavailable");
    });
    for (let i = 0; i < 4; i++)
      expect((await statFilesSettled([path]))[0]).toHaveProperty("unavailable");
    const answer = [{ path, mtimeMs: 3 }];
    setRemoteCommandRunner(async () => answer);
    await expect(statFilesSettled([path])).resolves.toEqual(answer);
  }, 1000);

  it("chunks per machine to at most 64 unique paths, bounds concurrency, and marks omitted entries unverified", async () => {
    const sentLengths: number[] = [];
    let inFlight = 0;
    let maxInFlight = 0;
    const remote = vi.fn(async (command: string, args: Record<string, unknown>) => {
      expect(command).toBe("stat_files");
      const batch = args.paths as string[];
      sentLengths.push(batch.length);
      if (batch.length > 64) throw new Error("Host rejected request: Too many paths");
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      // Intentionally omit one path to verify it is treated as unverified rather than missing.
      return batch
        .filter((path) => !path.endsWith("/200"))
        .map((path) => ({ path, mtimeMs: 1, isDir: false }));
    });
    setRemoteCommandRunner(remote);
    const paths = [
      ...Array.from({ length: 300 }, (_, i) => `remote://box/work/${i}`),
      "remote://box/work/0",
    ];
    const outcomes = await statFilesSettled(paths);
    expect(outcomes).toHaveLength(301);
    expect(sentLengths.every((len) => len > 0 && len <= 64)).toBe(true);
    expect(sentLengths.reduce((sum, len) => sum + len, 0)).toBe(300);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(outcomes[0]).toEqual({ path: "remote://box/work/0", mtimeMs: 1, isDir: false });
    expect(outcomes[300]).toEqual({ path: "remote://box/work/0", mtimeMs: 1, isDir: false });
    expect(outcomes[200]).toEqual({
      path: "remote://box/work/200",
      mtimeMs: null,
      unverified: true,
    });
  });

  it("keeps malformed remote paths unverified without poisoning local or remote chunks", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([{ path: "/local/ok.ts", mtimeMs: 9, isDir: false }]);
    const remote = vi.fn(async (_command: string, args: Record<string, unknown>) =>
      (args.paths as string[]).map((path) => ({ path, mtimeMs: 4, isDir: false })),
    );
    setRemoteCommandRunner(remote);
    const outcomes = await statFilesSettled([
      "/local/ok.ts",
      "remote://",
      "remote:///missing-env",
      "remote://box",
      "remote://box/work/ok.ts",
    ]);
    expect(outcomes).toEqual([
      { path: "/local/ok.ts", mtimeMs: 9, isDir: false },
      { path: "remote://", mtimeMs: null, unverified: true },
      { path: "remote:///missing-env", mtimeMs: null, unverified: true },
      { path: "remote://box", mtimeMs: null, unverified: true },
      { path: "remote://box/work/ok.ts", mtimeMs: 4, isDir: false },
    ]);
    expect(remote).toHaveBeenCalledTimes(1);
    expect(remote).toHaveBeenCalledWith("stat_files", { paths: ["remote://box/work/ok.ts"] });
  });

  it("matches remote stat entries normalized to forward slashes back to the requested path", async () => {
    setRemoteCommandRunner(async () => [
      { path: "remote://box/C:/work/file.ts", mtimeMs: 12, isDir: false },
    ]);
    const outcomes = await statFilesSettled(["remote://box/C:\\work\\file.ts"]);
    expect(outcomes).toEqual([
      { path: "remote://box/C:\\work\\file.ts", mtimeMs: 12, isDir: false },
    ]);
  });

  it("aborts queued chunks for the same machine after a chunk fails", async () => {
    const remote = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      throw new Error("Machine is unreachable");
    });
    setRemoteCommandRunner(remote);
    // 400 unique paths = 7 chunks of <= 64; at most 4 in-flight start before failure aborts the queued 3.
    const paths = Array.from({ length: 400 }, (_, i) => `remote://down/work/${i}`);
    const outcomes = await statFilesSettled(paths);
    expect(outcomes).toHaveLength(400);
    expect(outcomes.every((entry) => "unavailable" in entry)).toBe(true);
    expect(remote.mock.calls.length).toBeLessThanOrEqual(4);
  });
});
