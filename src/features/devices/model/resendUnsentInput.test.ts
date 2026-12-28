import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resendUnsentInput, UNSENT_INPUT_RETRY_MS } from "./resendUnsentInput";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const run = async (causes: unknown[], stillWanted = () => true) => {
  const send = vi.fn<() => Promise<string>>();
  for (const cause of causes) send.mockRejectedValueOnce(cause);
  send.mockResolvedValue("Done");
  const settled = resendUnsentInput(send, stillWanted).then(
    (value) => ({ value }),
    (cause: unknown) => ({ cause }),
  );
  await vi.advanceTimersByTimeAsync(10_000);
  return { send, outcome: await settled };
};

it.each([
  "Machine is unreachable right now: a connection attempt is in progress.",
  "Machine is unreachable. No active SSH tunnel.",
  "Machine is unreachable. Check the host and SSH tunnel, then reconnect.",
  "RPC_WS_UNAVAILABLE: Host connection is not ready",
  "Machine is unreachable. bycoda Host on this computer is not answering; it may still be starting or it is stopped.",
  "The host request did not complete [RPC_HOST_UNAVAILABLE] (environment.describe). The host connection closed or refused the request. The host may be restarting or the SSH tunnel may be down. Reconnect before retrying an action; its outcome is unknown.",
])("sends input again once the connection is back after %s", async (cause) => {
  const { send, outcome } = await run([cause, cause]);
  expect(outcome).toEqual({ value: "Done" });
  expect(send).toHaveBeenCalledTimes(3);
});

// Each of these can follow a delivered tap, so a second send could press twice.
it.each([
  "RPC_WS_INTERRUPTED: Host connection ended before the result was known. The operation outcome is unknown; refresh state before retrying.",
  "RPC_WS_DEADLINE: Host request deadline elapsed. The operation outcome is unknown; refresh state before retrying.",
  "The device operation may have completed [RPC_DEVICE_OUTCOME_UNKNOWN] (devices.action). Its outcome is unknown. Do not repeat the request; inspect its original device or preview status and reconnect the selected machine if access changed.",
  "Host is not running on the machine. Start bycoda Host there, then reconnect. The request may have reached it before it stopped; its outcome is unknown.",
  "Host rejected request: DEVICE_CONTROL_LEASE_INVALID",
  "RPC_WS_DEADLINE: Host request deadline elapsed",
])("never sends input again after %s", async (cause) => {
  const { send, outcome } = await run([cause]);
  expect(outcome).toEqual({ cause });
  expect(send).toHaveBeenCalledOnce();
});

it("gives up with the last failure when the connection stays down", async () => {
  const cause = "Machine is unreachable. No active SSH tunnel.";
  const { send, outcome } = await run(Array(20).fill(cause));
  expect(outcome).toEqual({ cause });
  expect(send).toHaveBeenCalledTimes(UNSENT_INPUT_RETRY_MS.length + 1);
});

it("drops the waiting input when it is no longer wanted", async () => {
  const cause = "Machine is unreachable. No active SSH tunnel.";
  const { send, outcome } = await run([cause], () => false);
  expect(outcome).toEqual({ cause });
  expect(send).toHaveBeenCalledOnce();
});
