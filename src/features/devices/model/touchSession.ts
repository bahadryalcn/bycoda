/** A pointer position as a fraction of the preview, 0 to 1 on both axes. */
export interface TouchPoint {
  x: number;
  y: number;
}
export type TouchPhase = "down" | "move" | "up" | "cancel";

export interface TouchSession {
  /** Latest position; only the newest one is sent while another request is in flight. */
  move(point: TouchPoint): void;
  /** Finishes the gesture. The first call wins; later calls and moves are ignored. */
  end(phase: "up" | "cancel", point?: TouchPoint): void;
  /** True once the gesture ended or failed, so nothing more can be added. */
  readonly closed: boolean;
  /** Settles after the last request, never rejects. True when the Host accepted down and up. */
  readonly done: Promise<boolean>;
}

export interface TouchSessionOptions {
  start: TouchPoint;
  /** Earlier queued input; this gesture starts after it settles. */
  after: Promise<unknown>;
  /** Checked just before `down`. False sends nothing for this gesture. */
  gate: () => boolean | Promise<boolean>;
  send: (phase: TouchPhase, point: TouchPoint) => Promise<void>;
  /** Called once for the first rejected request, with the phase that failed. */
  onFailure: (cause: unknown, phase: TouchPhase) => void;
}

export interface SocketTouchSession extends TouchSession {
  /** Reports a Host `inputFailed` for a message belonging to this gesture. */
  fail(cause: unknown, seq?: number): void;
  /** Ends the gesture immediately because the media socket closed; never writes to it. */
  abort(cause: unknown): void;
}

export interface SocketTouchSessionOptions {
  start: TouchPoint;
  /** Earlier queued input; omit when nothing is ahead so `down` sends at once. */
  after?: Promise<unknown>;
  /** Checked just before `down`. Sync `true` sends `down` at once; `false` sends nothing. */
  gate: () => boolean | Promise<boolean>;
  /** Sends one touch phase immediately over the socket and returns its `seq`. */
  send: (phase: TouchPhase, point: TouchPoint) => number | undefined;
  /** Called once for the first send, Host `inputFailed`, or mid-drag socket failure. */
  onFailure: (cause: unknown, phase: TouchPhase) => void;
  scheduleFrame?: (callback: () => void) => number;
  cancelFrame?: (handle: number) => void;
}

/**
 * One live touch over the device media socket: `down`, `move` and `up` go out immediately without
 * awaiting a Host reply, and consecutive moves merge so at most the newest position is sent per
 * animation frame. Socket loss or `inputFailed` closes the gesture without replaying it.
 */
export function createSocketTouchSession(options: SocketTouchSessionOptions): SocketTouchSession {
  const scheduleFrame =
    options.scheduleFrame ?? ((callback: () => void) => requestAnimationFrame(callback));
  const cancelFrame = options.cancelFrame ?? ((handle: number) => cancelAnimationFrame(handle));
  let last = options.start;
  let pendingMove: TouchPoint | undefined;
  const state: { ending?: { phase: "up" | "cancel"; point: TouchPoint } } = {};
  let started = false;
  let moved = false;
  let closed = false;
  let failureReported = false;
  let frameHandle: number | undefined;
  let lastPhase: TouchPhase = "down";
  const sentPhases = new Map<number, TouchPhase>();
  let resolveDone!: (value: boolean) => void;
  const done = new Promise<boolean>((resolve) => {
    resolveDone = resolve;
  });

  const cancelScheduledFrame = () => {
    if (frameHandle === undefined) return;
    cancelFrame(frameHandle);
    frameHandle = undefined;
  };
  const finish = (completed: boolean) => {
    cancelScheduledFrame();
    closed = true;
    resolveDone(completed);
  };
  const reportOnce = (cause: unknown, phase: TouchPhase) => {
    if (failureReported) return;
    failureReported = true;
    options.onFailure(cause, phase);
  };
  const dispatch = (phase: TouchPhase, point: TouchPoint): boolean => {
    lastPhase = phase;
    try {
      const seq = options.send(phase, point);
      if (seq !== undefined) sentPhases.set(seq, phase);
      return true;
    } catch (cause) {
      reportOnce(cause, phase);
      finish(false);
      return false;
    }
  };
  const flushMove = () => {
    frameHandle = undefined;
    if (closed || !started || !pendingMove) return;
    const point = pendingMove;
    pendingMove = undefined;
    moved = true;
    dispatch("move", point);
  };
  const scheduleMove = () => {
    if (frameHandle !== undefined || closed || !started) return;
    frameHandle = scheduleFrame(flushMove);
  };
  const endingPhase = () => state.ending?.phase;
  const begin = () => {
    if (closed || endingPhase() === "cancel") {
      finish(false);
      return;
    }
    if (!dispatch("down", options.start)) return;
    started = true;
    if (state.ending) {
      const { phase, point } = state.ending;
      if (phase === "cancel") {
        try {
          options.send("cancel", point);
        } catch {
          // Best-effort cancel.
        }
        finish(false);
        return;
      }
      if (pendingMove) {
        const movePoint = pendingMove;
        pendingMove = undefined;
        moved = true;
        if (!dispatch("move", movePoint)) return;
      }
      finish(dispatch("up", point));
      return;
    }
    if (pendingMove) scheduleMove();
  };

  if (!options.after) {
    let allowed: boolean | Promise<boolean>;
    try {
      allowed = options.gate();
    } catch (cause) {
      reportOnce(cause, "down");
      finish(false);
      allowed = false;
    }
    if (allowed === true) begin();
    else if (allowed === false) finish(false);
    else {
      void allowed.then(
        (ok) => {
          if (!ok) finish(false);
          else begin();
        },
        (cause) => {
          reportOnce(cause, "down");
          finish(false);
        },
      );
    }
  } else {
    void options.after
      .catch(() => {})
      .then(async () => {
        if (closed || endingPhase() === "cancel") {
          finish(false);
          return;
        }
        const ok = await options.gate();
        if (!ok || closed || endingPhase() === "cancel") {
          finish(false);
          return;
        }
        begin();
      })
      .catch((cause) => {
        reportOnce(cause, "down");
        finish(false);
      });
  }

  return {
    move(point) {
      if (closed || state.ending) return;
      last = point;
      pendingMove = point;
      if (started) scheduleMove();
    },
    end(phase, point) {
      if (closed || state.ending) return;
      const finalPoint = point ?? last;
      state.ending = { phase, point: finalPoint };
      cancelScheduledFrame();
      if (!started) {
        if (phase === "cancel") finish(false);
        return;
      }
      if (phase === "cancel") {
        try {
          options.send("cancel", finalPoint);
        } catch {
          // Best-effort cancel.
        }
        finish(false);
        return;
      }
      // Fast swipe finished before the first animation frame: keep the latest move so Android and
      // iOS register a drag instead of a stationary tap.
      if (!moved && pendingMove) {
        const movePoint = pendingMove;
        pendingMove = undefined;
        moved = true;
        if (!dispatch("move", movePoint)) return;
      } else {
        pendingMove = undefined;
      }
      finish(dispatch("up", finalPoint));
    },
    fail(cause, seq) {
      if (closed) return;
      const phase = (seq !== undefined ? sentPhases.get(seq) : undefined) ?? lastPhase;
      reportOnce(cause, phase);
      cancelScheduledFrame();
      closed = true;
      if (started) {
        try {
          options.send("cancel", last);
        } catch {
          // Socket may already be closed.
        }
      }
      resolveDone(false);
    },
    abort(cause) {
      if (closed) return;
      cancelScheduledFrame();
      closed = true;
      if (started) reportOnce(cause, lastPhase);
      resolveDone(false);
    },
    get closed() {
      return closed || !!state.ending;
    },
    done,
  };
}

/**
 * One live touch: `down` at once, at most one `move` in flight with newer ones merged, then an
 * ordered `up` or `cancel`. After a rejected request the Host may still hold the touch, so one
 * best-effort `cancel` follows and the gesture is never replayed another way.
 */
export function createTouchSession(options: TouchSessionOptions): TouchSession {
  let last = options.start;
  let latest: TouchPoint | undefined;
  const state: { ending?: { phase: "up" | "cancel"; point: TouchPoint } } = {};
  let failed = false;
  let wake: (() => void) | undefined;
  const signal = () => {
    const resume = wake;
    wake = undefined;
    resume?.();
  };
  const endingPhase = () => state.ending?.phase;
  const run = async (): Promise<boolean> => {
    await options.after.catch(() => {});
    // A cancel before `down` leaves the Host untouched.
    if (endingPhase() === "cancel" || !(await options.gate()) || endingPhase() === "cancel")
      return false;
    const request = async (phase: TouchPhase, point: TouchPoint) => {
      try {
        await options.send(phase, point);
        return true;
      } catch (cause) {
        failed = true;
        options.onFailure(cause, phase);
        await options.send("cancel", point).catch(() => {});
        return false;
      }
    };
    if (!(await request("down", options.start))) return false;
    // The whole swipe can finish during connection setup. Android needs a move
    // before up to start scrolling, even when all intermediate samples merged.
    if (endingPhase() === "up" && latest && !(await request("move", latest))) return false;
    for (;;) {
      const pending = state.ending;
      if (pending) {
        const { phase, point } = pending;
        if (phase === "cancel") {
          await options.send("cancel", point).catch(() => {});
          return false;
        }
        return request("up", point);
      }
      if (latest) {
        const point = latest;
        latest = undefined;
        if (!(await request("move", point))) return false;
        continue;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
  };
  const done = run().finally(() => {
    failed = true;
    wake = undefined;
  });
  return {
    move(point) {
      if (state.ending || failed) return;
      last = point;
      latest = point;
      signal();
    },
    end(phase, point) {
      if (state.ending || failed) return;
      state.ending = { phase, point: point ?? last };
      signal();
    },
    get closed() {
      return !!state.ending || failed;
    },
    done,
  };
}
