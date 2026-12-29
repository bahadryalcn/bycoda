import { expect, it, vi } from "vitest";

const execFileAsync = vi.hoisted(() => vi.fn());
vi.mock("../../src/shared/lib/processExecution.node", () => ({ execFileAsync }));

import { adbDependencies } from "./pinned-scrcpy";

it("sends the server to a phone whose adb shell always exits with 0", async () => {
  // Android 6 and older: the missing file is reported by silence, not by the exit code.
  execFileAsync.mockResolvedValue({ stdout: "", stderr: "" });
  const { runAdb } = adbDependencies("adb");
  const probe = () => runAdb("PHONE", ["shell", "test", "-f", "/x.jar"], { timeoutMs: 1000 });
  expect((await probe()).status).toBe(1);
  execFileAsync.mockResolvedValue({ stdout: "present\r\n", stderr: "" });
  expect((await probe()).status).toBe(0);
  execFileAsync.mockResolvedValue({ stdout: "", stderr: "" });
  expect((await runAdb("PHONE", ["shell", "rm", "/x.jar"], { timeoutMs: 1000 })).status).toBe(0);
});
