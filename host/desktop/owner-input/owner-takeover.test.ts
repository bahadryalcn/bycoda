import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DesktopNotDelivered } from "../desktop-not-delivered";
import type { OwnerInputMonitor, OwnerInputMonitorOptions } from "./monitor";
import { OwnerTakeover, duringOperatorApproval } from "./owner-takeover";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function fixture(starting?: Promise<"active">) {
  const monitors: { options: OwnerInputMonitorOptions; monitor: OwnerInputMonitor }[] = [];
  const onStop = vi.fn();
  const takeover = new OwnerTakeover({
    platform: "win32",
    onStop,
    createMonitor: (options) => {
      const monitor: OwnerInputMonitor = {
        start: vi.fn(),
        stop: vi.fn(),
        close: vi.fn(),
        state: starting ? "starting" : "active",
        unavailableReason: undefined,
        whenSettled: () => starting ?? Promise.resolve("active"),
      };
      monitors.push({ options, monitor });
      return monitor;
    },
  });
  const send = (type: "stop" | "takeover" | "rested") =>
    monitors.at(-1)!.options.onEvent({ type, at: 0 });
  return { takeover, onStop, monitors, send };
}
const done = async () => undefined;
it("excludes only the waiting batch from approval activity", async () => {
  const f = fixture();
  await f.takeover.batch("a", async (first) => {
    await duringOperatorApproval(async () => {
      await f.takeover.batch("b", async (other) => {
        f.monitors[0].options.onActivity?.();
        expect(first.aborted).toBe(false);
        expect(other.aborted).toBe(true);
      });
    });
    f.monitors[0].options.onActivity?.();
    expect(first.aborted).toBe(true);
  });
});
it("cancels a whole batch on hardware activity without waiting for double Escape", async () => {
  const f = fixture();
  await f.takeover.batch("thread", async (signal) => {
    f.monitors[0].options.onActivity?.();
    expect(signal.reason).toBe("owner_takeover");
    expect(f.onStop).not.toHaveBeenCalled();
  });
  await f.takeover.batch("thread", async (signal) => expect(signal.aborted).toBe(false));
});

it("still hears Esc between two steps and refuses only the next step of that conversation", async () => {
  const f = fixture();
  await f.takeover.watch("a", done);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(f.monitors[0].monitor.stop).not.toHaveBeenCalled();
  f.send("stop");
  expect(f.onStop).toHaveBeenCalledOnce();
  expect(f.takeover.takeRefusal("b")).toBe(false);
  expect(f.takeover.takeRefusal("a")).toBe(true);
  expect(f.takeover.takeRefusal("a")).toBe(false);
});

it("also refuses the next step when the running call finished before the stop reached it", async () => {
  const f = fixture();
  await f.takeover.watch("a", async () => f.send("stop"));
  expect(f.onStop).toHaveBeenCalledOnce();
  expect(f.takeover.takeRefusal("a")).toBe(true);
});

it("forgets an old stop, so a later request of the owner runs", async () => {
  const f = fixture();
  await f.takeover.watch("a", done);
  f.send("stop");
  await vi.advanceTimersByTimeAsync(20_001);
  expect(f.takeover.takeRefusal("a")).toBe(false);
});

it("does not refuse a conversation that finished long before the stop", async () => {
  const f = fixture();
  let finish = () => {};
  await f.takeover.watch("a", done);
  const b = f.takeover.watch("b", () => new Promise<void>((resolve) => (finish = resolve)));
  await vi.advanceTimersByTimeAsync(20_001);
  f.send("stop");
  expect(f.takeover.takeRefusal("a")).toBe(false);
  expect(f.takeover.takeRefusal("b")).toBe(true);
  finish();
  await b;
});

it("waits for a starting watcher before the first input, but not forever", async () => {
  const ready = Promise.withResolvers<"active">();
  const f = fixture(ready.promise);
  await f.takeover.watch("a", async () => {
    const sent = vi.fn();
    const first = f.takeover.rest(new AbortController().signal).then(sent);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).not.toHaveBeenCalled();
    ready.resolve("active");
    await first;
  });
  const stuck = fixture(new Promise(() => {}));
  await stuck.takeover.watch("a", async () => {
    const second = stuck.takeover.rest(new AbortController().signal);
    await vi.advanceTimersByTimeAsync(1_500);
    await second;
  });
});

it("stops watching after a quiet period, not while a call runs", async () => {
  const f = fixture();
  let finish = () => {};
  const long = f.takeover.watch("a", () => new Promise<void>((resolve) => (finish = resolve)));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.monitors[0].monitor.stop).not.toHaveBeenCalled();
  finish();
  await long;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(f.monitors[0].monitor.stop).toHaveBeenCalledOnce();
});

it("holds input while the mouse moves and continues when it rests", async () => {
  const f = fixture();
  await f.takeover.watch("a", async () => {
    f.send("takeover");
    const rested = vi.fn();
    const held = f.takeover.rest(new AbortController().signal).then(rested);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(rested).not.toHaveBeenCalled();
    f.send("rested");
    await held;
    expect(rested).toHaveBeenCalledOnce();
  });
});

it("sends nothing when the owner keeps the mouse or stops", async () => {
  const f = fixture();
  await f.takeover.watch("a", async () => {
    f.send("takeover");
    const kept = expect(f.takeover.rest(new AbortController().signal)).rejects.toBeInstanceOf(
      DesktopNotDelivered,
    );
    await vi.advanceTimersByTimeAsync(15_000);
    await kept;
    const command = new AbortController();
    const stopped = expect(f.takeover.rest(command.signal)).rejects.toBeInstanceOf(
      DesktopNotDelivered,
    );
    command.abort();
    await stopped;
  });
});

it("never holds input on a watcher that failed, and tries a new one later", async () => {
  const f = fixture();
  await f.takeover.watch("a", async () => {
    f.send("takeover");
    const held = f.takeover.rest(new AbortController().signal);
    f.monitors[0].options.onStateChange?.("unavailable", "watcher_exited");
    await held;
  });
  await f.takeover.watch("a", done);
  expect(f.monitors).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  await f.takeover.watch("a", done);
  expect(f.monitors).toHaveLength(2);
});
