// @vitest-environment happy-dom
import { it, expect, vi } from "vitest";
import { remoteRequest } from "../../connections/model/connections";
import { ATTACHMENT_OWNERSHIP_CAPABILITY } from "../../connections/model/attachmentOwnership";
import type { RemoteMachine } from "../../connections/model/protocol";
import { withWorkFiles } from "./workFiles";

vi.mock("../../connections/model/connections", () => ({ remoteRequest: vi.fn() }));
const host = { id: "local", environmentId: "env", localHost: true } as RemoteMachine;
const capabilities = ["work.attachments.v1", ATTACHMENT_OWNERSHIP_CAPABILITY];
const file = {
  id: crypto.randomUUID(),
  kind: "image" as const,
  mimeType: "image/png",
  name: "proof.png",
  size: 3,
  data: "YWJj",
};
const methods = () => vi.mocked(remoteRequest).mock.calls.map((call) => call[1]);

it("releases incomplete uploads, keeps uncertain saves and releases after the retry succeeds", async () => {
  const request = vi.mocked(remoteRequest);
  request.mockImplementation(async (_, method) => {
    if (method === "attachments.upload") throw new Error("Upload interrupted");
  });
  const save = vi.fn(async () => true);
  await expect(withWorkFiles(host, [file], save, [], capabilities)).rejects.toThrow(
    "Upload interrupted",
  );
  expect(save).not.toHaveBeenCalled();
  expect(methods()).toEqual(["attachments.claim", "attachments.upload", "attachments.release"]);
  request.mockClear();
  request.mockImplementation(async (_, method) =>
    method === "attachments.upload" ? { offset: 3 } : undefined,
  );
  save.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  await expect(withWorkFiles(host, [file], save, [], capabilities)).rejects.toThrow(
    "Lost acknowledgement",
  );
  expect(methods()).not.toContain("attachments.release");
  await withWorkFiles(host, [file], save, [], capabilities);
  expect(methods().at(-1)).toBe("attachments.release");
});

it("never copies Host-only references to another computer or re-uploads retained files", async () => {
  vi.mocked(remoteRequest).mockClear();
  const save = vi.fn(async () => true);
  await expect(
    withWorkFiles(host, [{ ...file, hostEnvironmentId: "another" }], save, [], capabilities),
  ).rejects.toThrow();
  expect(save).not.toHaveBeenCalled();
  await withWorkFiles(host, [file], save, [file], capabilities);
  expect(save).toHaveBeenCalledOnce();
  expect(remoteRequest).not.toHaveBeenCalled();
});
