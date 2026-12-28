import { expect, it } from "vitest";
import type { Block } from "../../src/features/sessions/model/session";
import { TOO_MANY_FILES_FOR_TURN_HISTORY } from "./session-file-revert";
import { unprotectedTurnNotice } from "./unprotected-turn";

const row = (text: string): Block => ({ id: "row", role: "system", notice: "info", text });

it("says that Git did not answer instead of printing its command line", () => {
  const text = unprotectedTurnNotice("Command timed out: git --no-pager config -z", []);
  expect(text).toContain("Git did not answer in time.");
  expect(text).not.toContain("--no-pager");
});

it("gives Git's own reason instead of its command line", () => {
  const failed =
    "Command failed: git status --porcelain=v1 -z\nwarning: slow disk\nfatal: index file corrupt\n";
  const text = unprotectedTurnNotice(failed, []);
  expect(text).toMatch(/fatal: index file corrupt$/);
  expect(text).not.toContain("--porcelain");
  expect(unprotectedTurnNotice("Command failed: git status\n", [])).not.toContain("git status");
});

it("repeats a failure for every turn, but a lasting state of the folder only once", () => {
  const failed = unprotectedTurnNotice("disk full", [])!;
  expect(unprotectedTurnNotice("disk full", [row(failed)])).toBe(failed);
  for (const lasting of [
    TOO_MANY_FILES_FOR_TURN_HISTORY,
    "Command failed: git status\nfatal: detected dubious ownership in repository at 'C:/work'",
  ]) {
    const shown = unprotectedTurnNotice(lasting, [])!;
    expect(unprotectedTurnNotice(lasting, [row(shown)])).toBeUndefined();
  }
});
