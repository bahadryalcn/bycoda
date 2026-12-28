import { afterEach, expect, it, vi } from "vitest";
import { hostGitExec, withGitDeadline } from "./git-exec-pool";
import { readGit } from "./git-read-retry";

vi.mock("../diagnostics/logger", () => ({ createLogger: () => ({ warn: vi.fn() }) }));
afterEach(() => void vi.restoreAllMocks());

const killedAtDeadline = () =>
  Object.assign(new Error("Command timed out: git"), {
    killed: true,
    code: null,
    signal: "SIGTERM",
  });
const neverStarted = () =>
  Object.assign(new Error("Command timed out before launch"), { killed: false, code: "ETIMEDOUT" });
const options = { timeout: 60_000, encoding: "utf8" } as const;

/** Answers with each of `results` in turn and returns the timeouts that were asked for. */
function answers(...results: Array<Error | string>) {
  const timeouts: number[] = [];
  vi.spyOn(hostGitExec, "exec").mockImplementation((async (
    _file: string,
    _args: readonly string[],
    { timeout }: { timeout: number },
  ) => {
    timeouts.push(timeout);
    const result = results.shift();
    if (typeof result !== "string") throw result ?? new Error("Unexpected Git command");
    return { stdout: result, stderr: "" };
  }) as never);
  return timeouts;
}

it("gives up a hung lookup early and asks once more with the whole timeout", async () => {
  for (const failure of [killedAtDeadline, neverStarted]) {
    const timeouts = answers(failure(), "value");
    expect((await readGit(["config", "-z"], options, true)).stdout).toBe("value");
    expect(timeouts).toEqual([10_000, 60_000]);
    vi.restoreAllMocks();
  }
});

it("reports the second deadline instead of trying on", async () => {
  const timeouts = answers(killedAtDeadline(), killedAtDeadline(), "too late");
  await expect(readGit(["status"], options)).rejects.toThrow("Command timed out");
  expect(timeouts).toHaveLength(2);
});

it("never repeats an answer, a stop or a closed pool", async () => {
  for (const error of [
    Object.assign(new Error("exit 1"), { killed: false, code: 1 }),
    Object.assign(new Error("stopped"), { killed: true, code: "ABORT_ERR" }),
    Object.assign(new Error("closed"), { killed: true, code: "ECANCELED" }),
  ]) {
    const timeouts = answers(error, "second");
    await expect(readGit(["config"], options, true)).rejects.toBe(error);
    expect(timeouts).toHaveLength(1);
    vi.restoreAllMocks();
  }
});

it("bounds all commands of one piece of work, but not work taken out of it", async () => {
  const wait = ["-c", "alias.wait=!sleep 20", "wait"];
  const startedAt = performance.now();
  await withGitDeadline(1_000, async () => {
    await expect(hostGitExec.exec("git", wait, options)).rejects.toMatchObject({ killed: true });
    // Nothing is left for the next one.
    await expect(hostGitExec.exec("git", ["--version"], options)).rejects.toThrow("timed out");
    await withGitDeadline(undefined, () => hostGitExec.exec("git", ["--version"], options));
  });
  expect(performance.now() - startedAt).toBeLessThan(15_000);
}, 30_000);
