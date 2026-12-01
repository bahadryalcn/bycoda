import { expect, it, vi } from "vitest";
import {
  admitFirstRequest,
  confirmFirstRequest,
  firstRequestMark,
  handedOverRequest,
  handOverFirstRequest,
  refuseFirstRequest,
  refuseUnsavedFirstRequest,
  type FirstRequest,
} from "./firstRequest";

let next = 0;
const request = (admit = async () => {}): FirstRequest => ({
  commandId: `request-${(next += 1)}`,
  text: "Check the shop",
  draft: false,
  admit,
});
/** A pane whose attempt ends when the test says so. */
const pane = () => {
  let end = () => {};
  const attempt = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { submit: () => attempt, end: () => end() };
};
const current = () => true;

it("keeps nothing when the pane cannot take the request", () => {
  const first = request();
  expect(handOverFirstRequest(first, () => undefined)).toBeUndefined();
  expect(
    handOverFirstRequest(first, () => {
      throw new Error("pane failed");
    }),
  ).toBeUndefined();
  expect(handedOverRequest(first.commandId)).toBeUndefined();
});

it("is a refusal when the pane ends before it could save the message", async () => {
  const { submit, end } = pane();
  const entry = handOverFirstRequest(request(), submit)!;
  expect(handedOverRequest(entry.commandId)).toBe(entry);
  end();
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  expect(entry.refusal).toContain("stopped");
  expect(handedOverRequest(entry.commandId)).toBeUndefined();
});

it("refuses before the save when the authority is lost or the pane moved on", async () => {
  const lost = handOverFirstRequest(
    request(async () => {
      throw new Error("authority lost");
    }),
    pane().submit,
  )!;
  await expect(admitFirstRequest(lost.commandId, current)).rejects.toThrow("authority lost");
  expect(lost).toMatchObject({ offered: false, refusal: "authority lost" });

  const stopped = handOverFirstRequest(request(), pane().submit)!;
  await expect(admitFirstRequest(stopped.commandId, () => false)).rejects.toThrow("changed");
  expect(stopped).toMatchObject({ offered: false });
  expect(stopped.refusal).toContain("changed");
});

it("is not a refusal when the authority is lost after the save", async () => {
  const admit = vi.fn(async () => {});
  const { submit, end } = pane();
  const entry = handOverFirstRequest(request(admit), submit)!;
  await admitFirstRequest(entry.commandId, current);
  admit.mockRejectedValueOnce(new Error("authority lost"));
  await expect(admitFirstRequest(entry.commandId, current)).rejects.toThrow("authority lost");
  end();
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  expect(entry.refusal).toBeUndefined();
  // It stays known until its record is read, so no second attempt starts.
  expect(handedOverRequest(entry.commandId)).toBe(entry);
  confirmFirstRequest(entry.commandId);
  expect(handedOverRequest(entry.commandId)).toBeUndefined();
});

it("is a refusal when the Host definitely refused it", async () => {
  const marked = request();
  expect(firstRequestMark(marked.commandId)).toEqual({});
  handOverFirstRequest({ ...marked, agentText: true }, pane().submit);
  expect(firstRequestMark(marked.commandId)).toEqual({ appRequest: true });

  const { submit, end } = pane();
  const entry = handOverFirstRequest(request(), submit)!;
  await admitFirstRequest(entry.commandId, current);
  refuseFirstRequest(entry.commandId, "Host rejected request: no model");
  end();
  await vi.waitFor(() => expect(entry.finished).toBe(true));
  expect(entry.refusal).toContain("no model");
  expect(handedOverRequest(entry.commandId)).toBeUndefined();
});

it("is a refusal when the save failed and nothing is stored, and unknown otherwise", async () => {
  // A failed save with nothing stored is certain, so a retry can send it.
  const unsaved = pane();
  const first = request();
  const entry = handOverFirstRequest(first, unsaved.submit)!;
  await admitFirstRequest(first.commandId, current);
  await refuseUnsavedFirstRequest(first.commandId, "disk full", async () => undefined);
  unsaved.end();
  await vi.waitFor(() => expect(handedOverRequest(first.commandId)).toBeUndefined());
  expect(entry.refusal).toBe("disk full");
  expect(handOverFirstRequest(first, pane().submit)).toBeDefined();

  // This window's or another window's saved create, or a failed read, can still be sent.
  for (const readPending of [
    async () => ({ type: "create" }),
    async () => {
      throw new Error("database closed");
    },
  ]) {
    const saved = pane();
    const kept = handOverFirstRequest(request(), saved.submit)!;
    await admitFirstRequest(kept.commandId, current);
    await refuseUnsavedFirstRequest(kept.commandId, "disk full", readPending);
    saved.end();
    await vi.waitFor(() => expect(kept.finished).toBe(true));
    expect(kept.refusal).toBeUndefined();
    expect(handedOverRequest(kept.commandId)).toBe(kept);
  }
});

it("gives every other turn no refusal and no mark", async () => {
  await refuseUnsavedFirstRequest("other", "disk full", async () => undefined);
  expect(firstRequestMark("other")).toEqual({});
  expect(firstRequestMark(undefined)).toEqual({});
  await expect(admitFirstRequest("other", () => false)).resolves.toBeUndefined();
  await expect(admitFirstRequest(undefined, () => false)).resolves.toBeUndefined();
  expect(() => refuseFirstRequest("other", "refused")).not.toThrow();
});
