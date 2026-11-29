import { expect, it, vi } from "vitest";
import { boundDraftSessionIds, createRemoteDraftReporter } from "./remoteDraftPresence";

it("maps local tabs holding drafts to the Host sessions they are bound to", () => {
  const bound: Record<string, string[]> = { tabA: ["host-1"], tabB: ["host-2", "host-1"] };
  expect(boundDraftSessionIds(["tabB", "local", "tabA"], (id) => bound[id] ?? [])).toEqual([
    "host-1",
    "host-2",
  ]);
});

it("reports to connected Hosts only, again on change, and retries a refused one", async () => {
  let now = 0;
  const send = vi.fn(
    async (machineId: string, _report: { clientId: string; sessionIds: string[] }) => {
      if (machineId === "flaky" && send.mock.calls.length === 2) throw new Error("busy");
    },
  );
  const report = createRemoteDraftReporter({
    machines: () => [{ id: "win" }, { id: "flaky" }, { id: "off" }],
    reachable: ({ id }) => id !== "off",
    send,
    now: () => now,
  });
  await report("desktop:main", ["b", "a"]);
  expect(send.mock.calls.map(([id, body]) => [id, body.sessionIds])).toEqual([
    ["win", ["a", "b"]],
    ["flaky", ["a", "b"]],
  ]);
  send.mockClear();
  await report("desktop:main", ["a", "b"]);
  // `flaky` refused the first report, so only it is asked again; `win` already has it.
  expect(send.mock.calls.map(([id]) => id)).toEqual(["flaky"]);
  send.mockClear();
  await report("desktop:main", []);
  expect(send.mock.calls.map(([id, body]) => [id, body.sessionIds])).toEqual([
    ["win", []],
    ["flaky", []],
  ]);
  send.mockClear();
  now = 31_000;
  await report("desktop:main", []);
  expect(send).toHaveBeenCalledTimes(2);
});
