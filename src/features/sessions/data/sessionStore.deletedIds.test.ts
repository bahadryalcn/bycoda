import { expect, it, vi } from "vitest";
import { ensureLocalHost } from "../../connections/public/localHost";
import { remoteRequest } from "../../connections/public/connections";
import { listDeletedSessionIds } from "./sessionStore";

vi.mock("../../connections/public/localHost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/localHost")>()),
  ensureLocalHost: vi.fn(async () => {
    throw new Error("This computer's Host is unavailable.");
  }),
}));
vi.mock("../../connections/public/connections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../connections/public/connections")>()),
  remoteRequest: vi.fn(),
}));

it("needs no Host when the saved layout names no conversation", async () => {
  await expect(listDeletedSessionIds([])).resolves.toEqual([]);
  expect(ensureLocalHost).not.toHaveBeenCalled();
});

it("stays unknown for saved conversations while the Host cannot be asked", async () => {
  await expect(listDeletedSessionIds(["saved"])).rejects.toThrow("Host is unavailable");
  expect(remoteRequest).not.toHaveBeenCalled();
});
