import { expect, it, vi } from "vitest";
import { voiceJobReceipt } from "./voiceJobReceipt";

const jobs = [
  { id: "a", title: "A", status: "running" },
  { id: "b", title: "B", status: "queued" },
];

it("reports started and the hold reason with a spoken next hint", async () => {
  const request = vi.fn(async () => ({ snapshot: { jobHolds: { b: "report" as const } } }));
  const receipt = await voiceJobReceipt(jobs, request);
  expect(request).toHaveBeenCalledWith({ op: "snapshot", limit: 100 });
  expect(receipt.jobs).toEqual([
    { id: "a", title: "A", status: "running", started: true },
    { id: "b", title: "B", status: "queued", started: false, holdReason: "report" },
  ]);
  expect(receipt.next).toContain("report mode");
});

it("still returns a receipt when the hold read fails", async () => {
  const receipt = await voiceJobReceipt(jobs.slice(1), async () => {
    throw new Error("offline");
  });
  expect(receipt.jobs[0]).toMatchObject({ started: false });
  expect(receipt.jobs[0]).not.toHaveProperty("holdReason");
});

it.each([
  ["limits", "at its limit"],
  ["noModel", "no model in the pool"],
] as const)("explains the %s model-pool hold", async (reason, text) => {
  const receipt = await voiceJobReceipt(jobs, async () => ({
    snapshot: { jobHolds: { b: reason } },
  }));
  expect(receipt.next).toContain(text);
});

it.each(["planning", "running", "stalled", "waiting", "done"])(
  "counts a %s job as started",
  async (status) => {
    const receipt = await voiceJobReceipt([{ id: "a", title: "A", status }], async () => ({}));
    expect(receipt.jobs[0]).toMatchObject({ started: true });
    expect(receipt.next).toBe("Jobs started.");
  },
);

it("does not promise that a failed, cancelled or paused job starts by itself", async () => {
  for (const [status, text] of [
    ["failed", "A job failed"],
    ["cancelled", "A job was cancelled"],
    ["paused", "paused"],
  ]) {
    const receipt = await voiceJobReceipt([{ id: "a", title: "A", status }], async () => ({}));
    expect(receipt.jobs[0]).not.toHaveProperty("started");
    expect(receipt.next).toContain(text);
    expect(receipt.next).not.toContain("start as soon");
    expect(receipt.next).not.toContain("before it started");
  }
});

it("names every distinct hold reason, not only the first waiting job", async () => {
  const receipt = await voiceJobReceipt(
    [
      { id: "a", title: "A", status: "queued" },
      { id: "b", title: "B", status: "queued" },
      { id: "c", title: "C", status: "queued" },
    ],
    async () => ({ snapshot: { jobHolds: { a: "report", b: "hours", c: "report" } } }),
  );
  expect(receipt.next).toContain("report mode");
  expect(receipt.next).toContain("working hours");
  expect(receipt.next.split("report mode")).toHaveLength(2);
});

it("reports unresolved proposals next to confirmed jobs", async () => {
  const receipt = await voiceJobReceipt(jobs.slice(0, 1), async () => ({}), [
    { title: "Refused", reason: "refused" },
    { title: "Unsure", reason: "unconfirmed" },
    { title: "Held", reason: "dependency" },
  ]);
  expect(receipt.status).toBe("partial");
  expect(receipt.jobs).toHaveLength(1);
  expect(receipt.unresolved).toEqual([
    { title: "Refused", reason: "refused" },
    { title: "Unsure", reason: "unconfirmed" },
    { title: "Held", reason: "dependency" },
  ]);
  expect(receipt.next).toContain("Jobs started.");
  expect(receipt.next).toContain("Refused");
  expect(receipt.next).toContain("refused before the job was sent");
  expect(receipt.next).toContain("check the Room before proposing it again");
  expect(await voiceJobReceipt(jobs, async () => ({}))).not.toHaveProperty("unresolved");
});

it("reports an unknown outcome when no acceptance receipt came back", async () => {
  const receipt = await voiceJobReceipt([], async () => ({}), [
    { title: "Unsure", reason: "unconfirmed" },
  ]);
  expect(receipt.status).toBe("uncertain");
  expect(receipt.next).toContain("whether it was saved is unconfirmed");
  expect(receipt.next).not.toMatch(/no job was created|not created:/i);
});
