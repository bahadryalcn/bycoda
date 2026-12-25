import { afterEach, describe, expect, it, vi } from "vitest";
import {
  holdRemoteStopping,
  isRemoteTurnStopping,
  observeRemoteStop,
  requestRemoteStop,
  resetRemoteStopsForTests,
  stopRunEnded,
  StopUnconfirmedError,
  subscribeRemoteStopping,
  type RemoteStopRequest,
  type StopRunState,
} from "./remoteTurnStop";

afterEach(() => {
  resetRemoteStopsForTests();
  vi.useRealTimers();
});

const RUN = "run-1";
const state = (patch: Partial<StopRunState> = {}): StopRunState => ({
  status: "running",
  runId: RUN,
  revision: 5,
  ...patch,
});

function request(patch: Partial<RemoteStopRequest> = {}): RemoteStopRequest {
  return {
    viewId: "view",
    runId: RUN,
    runKey: "env:session:run-1",
    dispatch: vi.fn(async () => ({ revision: 6 })),
    read: vi.fn(async () => state()),
    onUnconfirmed: vi.fn(),
    ...patch,
  };
}

describe("stopRunEnded", () => {
  it("is over when its own run settled, and not while it runs", () => {
    expect(stopRunEnded(state({ status: "idle" }), RUN)).toBe(true);
    expect(stopRunEnded(state(), RUN)).toBe(false);
  });

  it("is over when another run replaced it, but a background snapshot must be newer than the Stop", () => {
    expect(stopRunEnded(state({ runId: "run-2" }), RUN)).toBe(true);
    expect(stopRunEnded(state({ runId: "run-2", revision: 5 }), RUN, 6)).toBe(false);
    expect(stopRunEnded(state({ runId: "run-2", revision: 7 }), RUN, 6)).toBe(true);
    expect(stopRunEnded({ status: "idle" }, RUN)).toBe(false);
  });
});

describe("requestRemoteStop", () => {
  it("sends one Stop for a run however often it is requested", async () => {
    const first = request();
    await Promise.all([
      requestRemoteStop(first),
      requestRemoteStop(request({ dispatch: first.dispatch })),
      requestRemoteStop(request({ dispatch: first.dispatch })),
    ]);
    expect(first.dispatch).toHaveBeenCalledTimes(1);
    expect(isRemoteTurnStopping("view")).toBe(true);
    // Another run is another Stop.
    await requestRemoteStop(request({ runId: "run-2", runKey: "env:session:run-2" }));
    expect(first.dispatch).toHaveBeenCalledTimes(1);
  });

  it("does not read the Host in a later test once the shared state was reset", async () => {
    vi.useFakeTimers();
    const left = request({ confirmMs: 1_000 });
    await requestRemoteStop(left);
    resetRemoteStopsForTests();
    await vi.advanceTimersByTimeAsync(1_001);
    expect(left.read).not.toHaveBeenCalled();
    expect(left.onUnconfirmed).not.toHaveBeenCalled();
  });

  it("keeps the loading state until the Host's snapshot shows the run ended", async () => {
    const notified = vi.fn();
    subscribeRemoteStopping(notified);
    await requestRemoteStop(request());
    expect(isRemoteTurnStopping("view")).toBe(true);
    observeRemoteStop("other-view", state({ status: "idle" }));
    observeRemoteStop("view", state());
    expect(isRemoteTurnStopping("view")).toBe(true);
    observeRemoteStop("view", state({ status: "idle" }));
    await vi.waitFor(() => expect(isRemoteTurnStopping("view")).toBe(false));
    expect(notified).toHaveBeenCalled();
  });

  it("does not take a stale snapshot of an older run for the end of this one", async () => {
    await requestRemoteStop(request());
    // Receipt revision 6: a snapshot of another run at revision 5 predates the Stop.
    observeRemoteStop("view", state({ runId: "run-0", revision: 5 }));
    expect(isRemoteTurnStopping("view")).toBe(true);
    observeRemoteStop("view", state({ runId: "run-2", revision: 8 }));
    await vi.waitFor(() => expect(isRemoteTurnStopping("view")).toBe(false));
  });

  it("is no failure when the dispatch fails but the exact run is over", async () => {
    const failing = request({
      dispatch: vi.fn(async () => {
        throw new Error("could not be confirmed");
      }),
      read: vi.fn(async () => state({ status: "idle" })),
    });
    await expect(requestRemoteStop(failing)).resolves.toBeUndefined();
    expect(failing.onUnconfirmed).not.toHaveBeenCalled();
    expect(isRemoteTurnStopping("view")).toBe(false);
  });

  it("is no failure when a newer run replaced the one Stop named", async () => {
    const failing = request({
      dispatch: vi.fn(async () => {
        throw new Error("could not be confirmed");
      }),
      read: vi.fn(async () => state({ runId: "run-2" })),
    });
    await expect(requestRemoteStop(failing)).resolves.toBeUndefined();
  });

  it("fails, and frees Stop, when the run may still be going or the Host cannot be asked", async () => {
    const cause = new Error("could not be confirmed");
    const dispatch = vi.fn(async () => {
      throw cause;
    });
    await expect(
      requestRemoteStop(request({ dispatch, read: vi.fn(async () => state()) })),
    ).rejects.toBe(cause);
    expect(isRemoteTurnStopping("view")).toBe(false);
    await expect(
      requestRemoteStop(
        request({
          dispatch,
          read: vi.fn(async () => {
            throw new Error("offline");
          }),
        }),
      ),
    ).rejects.toBe(cause);
    // Used again: a new attempt reached the Host.
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("tells when an accepted Stop never ended the turn, and frees Stop", async () => {
    vi.useFakeTimers();
    const stalled = request({ confirmMs: 1_000 });
    await requestRemoteStop(stalled);
    expect(isRemoteTurnStopping("view")).toBe(true);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(stalled.onUnconfirmed).toHaveBeenCalledWith(expect.any(StopUnconfirmedError));
    expect(isRemoteTurnStopping("view")).toBe(false);
  });

  it("stays quiet when the turn ended without the snapshot saying so in time", async () => {
    vi.useFakeTimers();
    const ended = request({ confirmMs: 1_000, read: vi.fn(async () => state({ status: "idle" })) });
    await requestRemoteStop(ended);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(ended.onUnconfirmed).not.toHaveBeenCalled();
    expect(isRemoteTurnStopping("view")).toBe(false);
  });
});

describe("holdRemoteStopping", () => {
  it("shows the loading state until released, and never longer than its limit", () => {
    vi.useFakeTimers();
    const release = holdRemoteStopping("view", 1_000);
    expect(isRemoteTurnStopping("view")).toBe(true);
    release();
    expect(isRemoteTurnStopping("view")).toBe(false);
    holdRemoteStopping("view", 1_000);
    vi.advanceTimersByTime(1_001);
    expect(isRemoteTurnStopping("view")).toBe(false);
  });
});
