import { beforeEach, expect, it, vi } from "vitest";
import { crossVolumeMove, moveWithRecovery } from "./cross-volume-move";
import { loadBundledGuardedMove } from "../host-notes-admission";
import { renameWithRetry } from "../storage/rename-retry";

vi.mock("../host-notes-admission", () => ({ loadBundledGuardedMove: vi.fn() }));
vi.mock("../storage/rename-retry", () => ({ renameWithRetry: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

it("returns the native worker's recovery outcome", async () => {
  const result = {
    path: "/dst/file",
    recoveryPath: "/src/recovery/source",
    receiptPath: "/src/recovery/receipt.json",
  };
  const worker = vi.fn().mockResolvedValue(result);
  vi.mocked(loadBundledGuardedMove).mockReturnValue(worker);
  await expect(crossVolumeMove("/src/file", "/dst/file")).resolves.toEqual(result);
  expect(worker).toHaveBeenCalledWith("/src/file", "/dst/file");
});

it("reports a recovery copy only when the native move kept one", async () => {
  vi.mocked(renameWithRetry).mockRejectedValue(Object.assign(new Error("x"), { code: "EXDEV" }));
  const base = { path: "/dst/file", recoveryPath: "/r", receiptPath: "/r/receipt.json" };
  const worker = vi
    .fn()
    .mockResolvedValueOnce({ ...base, recoveryRetained: false })
    .mockResolvedValueOnce({ ...base, recoveryRetained: true });
  vi.mocked(loadBundledGuardedMove).mockReturnValue(worker);
  await expect(moveWithRecovery("/src/file", "/dst/file")).resolves.toBeUndefined();
  await expect(moveWithRecovery("/src/file", "/dst/file")).resolves.toMatchObject({
    recoveryPath: "/r",
  });
});

it("fails before a move when the verified addon lacks the capability", async () => {
  vi.mocked(loadBundledGuardedMove).mockImplementation(() => {
    throw new Error("unsupported");
  });
  await expect(crossVolumeMove("/src/file", "/dst/file")).rejects.toThrow("unsupported");
});
