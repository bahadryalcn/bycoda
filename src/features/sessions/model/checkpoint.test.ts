import { expect, it, vi } from "vitest";
import { keepSessionChanges, notifyReviewChanged, sessionCheckpointStatus } from "./checkpoint";
import { classifyCheckpointFailure } from "./checkpointRecording";

const mocks = vi.hoisted(() => ({ local: vi.fn(), remote: vi.fn() }));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest: mocks.local }));
vi.mock("../../connections/public/connections", () => ({ remoteSessionFor: () => undefined }));
vi.mock("../../../platform/tauri/fs", () => ({ invokeWorkspace: mocks.remote }));

it.each([
  ["this computer", "/repo", mocks.local],
  ["a connected computer", "remote://machine/repo", mocks.remote],
])("turns the untrusted answer of %s into its own failure", async (_name, cwd, request) => {
  request.mockResolvedValueOnce({ files: [], failure: "untrusted" });
  const failure = await sessionCheckpointStatus("session", cwd).catch((error: unknown) => error);
  expect(classifyCheckpointFailure(failure)).toBe("untrusted");
});

it("coalesces concurrent identical status calls and re-reads after review invalidation or mutation", async () => {
  mocks.local.mockReset();
  let releaseFirst!: (value: { files: [] }) => void;
  mocks.local.mockImplementationOnce(
    () =>
      new Promise<{ files: [] }>((resolve) => {
        releaseFirst = resolve;
      }),
  );
  const first = sessionCheckpointStatus("coalesce-session", "/repo");
  const second = sessionCheckpointStatus("coalesce-session", "/repo");
  await vi.waitFor(() => expect(mocks.local).toHaveBeenCalledTimes(1));

  // A review invalidation while in flight forces the next caller to run a fresh status read.
  const prevWindow = globalThis.window;
  const fakeWindow = { dispatchEvent: vi.fn() } as unknown as Window & typeof globalThis;
  if (!prevWindow)
    Object.defineProperty(globalThis, "window", { value: fakeWindow, configurable: true });
  try {
    notifyReviewChanged("coalesce-session");
  } finally {
    if (!prevWindow) Reflect.deleteProperty(globalThis, "window");
  }
  mocks.local.mockResolvedValueOnce({ files: [] });
  const afterInvalidation = sessionCheckpointStatus("coalesce-session", "/repo");

  releaseFirst({ files: [] });
  await expect(Promise.all([first, second, afterInvalidation])).resolves.toEqual([
    { files: [] },
    { files: [] },
    { files: [] },
  ]);
  expect(mocks.local).toHaveBeenCalledTimes(2);

  // Mutations also do not share a preceding status read.
  mocks.local.mockResolvedValueOnce({ files: [] }).mockResolvedValueOnce({ files: [] });
  await keepSessionChanges("coalesce-session", "/repo");
  await sessionCheckpointStatus("coalesce-session", "/repo");
  expect(mocks.local).toHaveBeenCalledTimes(4);
});
