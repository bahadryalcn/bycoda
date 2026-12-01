import { expect, it, vi } from "vitest";
import { sessionCheckpointStatus } from "./checkpoint";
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
