import { it, expect, vi } from "vitest";
import { jumpMatches } from "./inboxQuickJump";
it("searches all terms before limiting results and never executes a match", () => {
  const open = vi.fn();
  const rows = Array.from({ length: 90 }, (_, i) => ({ id: String(i), label: "Repo #" + i, open }));
  expect(jumpMatches(rows, " #85  REPO ")).toEqual([rows[85]]);
  expect(jumpMatches(rows, "secret")).toEqual([]);
  expect(open).not.toHaveBeenCalled();
});
