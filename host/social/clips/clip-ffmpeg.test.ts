import { expect, it, vi } from "vitest";
import { assertClipFfmpeg } from "./clip-ffmpeg";
import type { ClipCommandRunner } from "./clip-process";

it("asks an incomplete FFmpeg again, so an installed full build works without a restart", async () => {
  let names = ["libx264", "aac"];
  const run = vi.fn<ClipCommandRunner>(async ({ onLine }) => {
    for (const name of names) onLine?.(` V....D ${name}   description`);
  });
  const check = (captions: boolean) =>
    assertClipFfmpeg("C:/tools/ffmpeg.exe", run, {
      captions,
      cwd: ".",
      signal: new AbortController().signal,
    });
  await expect(check(true)).rejects.toThrow("ass is missing");
  await expect(check(false)).resolves.toBeUndefined();
  names = [...names, "ass"];
  await expect(check(true)).resolves.toBeUndefined();
  const asked = run.mock.calls.length;
  await check(true);
  expect(run).toHaveBeenCalledTimes(asked);
});
