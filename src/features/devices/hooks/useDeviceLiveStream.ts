import { useCallback, useEffect, useRef, useState } from "react";
import { decodeBase64 } from "../../../shared/lib/base64";
import { errorText } from "../../../shared/lib/errors";
import { withTimeout } from "../../../shared/lib/withTimeout";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import { DEVICE_STREAM_MAX_CHUNK_BYTES } from "../../../shared/model/host-contracts/native-devices";
import {
  encodeDeviceMediaKeyframe,
  encodeDeviceMediaLease,
  encodeDeviceMediaTouch,
  parseDeviceMediaPacket,
} from "../model/deviceMediaPacket";
import { H264AccessUnits } from "../model/h264";
import {
  DECODE_POLL_MS,
  DECODE_QUEUE_LIMIT,
  DECODE_STALL_MS,
  isFatalStreamFailure,
  STREAM_HEALTHY_MS,
  STREAM_RETRY_DELAYS_MS,
  STREAM_SLOW_RETRY_MS,
} from "../model/liveStreamRecovery";
import type { TouchPhase } from "../model/touchSession";
import type {
  DeviceFrame,
  DeviceMediaConnection,
  DevicePanelApi,
  DeviceStreamChunk,
} from "../types";

type Size = { width: number; height: number };
type LivePicture = Size & { aspect: number };

export interface DeviceMediaTouchTransport {
  readonly deviceId: string;
  sendLease(leaseId: string): void;
  sendTouch(phase: TouchPhase, x: number, y: number): number | undefined;
}

// Bound data waiting behind the decoder, including when a Host catches up in a burst.
const PUSH_QUEUE_LIMIT = 8;
const PUSH_FRAGMENT_LIMIT = 64;
const PUSH_BASE64_LIMIT =
  Math.ceil(DEVICE_STREAM_MAX_CHUNK_BYTES / 3) * 4 + PUSH_FRAGMENT_LIMIT * 4;
const RESTART_PUSH = Symbol("restart device stream");
// A picture reported complete continued in the next chunk, so it was decoded truncated.
const LOST_PICTURE = Symbol("device stream picture cut short");
/** Longest wait for a picture whose data is already in the decoder; a loaded GPU starts slowly. */
const DECODE_FRAME_MS = 2000;
/** Silence after an input before the recorder is asked whether it has a newer picture. */
const INPUT_PROBE_MS = 500;
const QUIET_STREAM_MS = 6000;
/** Lets the subscription deliver a picture that the independent probe read first. */
const PUSH_GRACE_MS = 500;
/** Minimum gap between keyframe requests while the decoder waits to recover from lag. */
const KEYFRAME_REQUEST_COOLDOWN_MS = 1000;

function canFallBackToPolling(cause: unknown, setupFailed: boolean | undefined) {
  return (
    /unsupported (?:host method|remote operation)|RPC_WS_UNSUPPORTED/i.test(errorText(cause)) ||
    (setupFailed && !isFatalStreamFailure(cause))
  );
}

function canFallBackFromBinary(cause: unknown) {
  return /DEVICE_MEDIA_UNSUPPORTED|unsupported (?:host method|remote operation)/i.test(
    errorText(cause),
  );
}

type BinaryOutcome =
  | { kind: "closed"; cause: unknown }
  | { kind: "ended"; code: string; retry: boolean }
  | { kind: "decoderError"; cause: Error }
  | { kind: "hidden" };

/**
 * Follows the device screen as video: prefers the framed binary media socket
 * (`devices.media.binary.v1`), decoding each Annex-B access unit directly with WebCodecs
 * (`optimizeForLatency`, hardware when available) and painting only the newest picture on the next
 * animation frame with no React state updates per picture. Falls back to `subscribeStream` /
 * `stream` on older Hosts and SSH device sources.
 *
 * A decoder that falls behind drops its backlog and asks the Host for a fresh key picture.
 * Transient failures retain the last frame and retry with backoff; fatal failures stop video so
 * still captures take over.
 */
export function useDeviceLiveStream({
  openMedia,
  stream,
  subscribeStream,
  deviceId,
  enabled,
  leaseId,
  onFrame,
  onInterrupted,
  onMediaInputFailed,
  onMediaSocketClosed,
}: {
  openMedia?: DevicePanelApi["openMedia"];
  stream: DevicePanelApi["stream"];
  subscribeStream?: DevicePanelApi["subscribeStream"];
  deviceId: string;
  enabled: boolean;
  leaseId?: string;
  onFrame: (deviceId: string) => void;
  onInterrupted: (deviceId: string, lastFrame?: DeviceFrame) => void;
  onMediaInputFailed?: (deviceId: string, seq: number, code: string) => void;
  onMediaSocketClosed?: (deviceId: string, cause: unknown) => void;
}) {
  const [live, setLive] = useState<{
    deviceId: string;
    openMedia: DevicePanelApi["openMedia"];
    stream: DevicePanelApi["stream"];
    subscribeStream: DevicePanelApi["subscribeStream"];
    picture: LivePicture;
  }>();
  const [touchReadyState, setTouchReadyState] = useState<{
    deviceId: string;
    openMedia: DevicePanelApi["openMedia"];
    ready: boolean;
  }>();
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const latest = useRef<VideoFrame | null>(null);
  const lastPainted = useRef<VideoFrame | null>(null);
  const expectFrame = useRef<((id: string) => void) | undefined>(undefined);
  const mediaTransportRef = useRef<DeviceMediaTouchTransport | undefined>(undefined);
  const deviceSize = useRef<Size>({ width: 0, height: 0 });
  const leaseIdRef = useRef(leaseId);
  leaseIdRef.current = leaseId;
  const onFrameRef = useRef(onFrame);
  onFrameRef.current = onFrame;
  const onInterruptedRef = useRef(onInterrupted);
  onInterruptedRef.current = onInterrupted;
  const onMediaInputFailedRef = useRef(onMediaInputFailed);
  onMediaInputFailedRef.current = onMediaInputFailed;
  const onMediaSocketClosedRef = useRef(onMediaSocketClosed);
  onMediaSocketClosedRef.current = onMediaSocketClosed;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the open binary device media socket's bound lease synchronized when the panel acquires or replaces a lease
  useEffect(() => {
    if (!leaseId || !enabled) return;
    const transport = mediaTransportRef.current;
    if (transport?.deviceId === deviceId) transport.sendLease(leaseId);
  }, [leaseId, enabled, deviceId]);

  const paint = useCallback(() => {
    const frame = latest.current;
    const node = canvas.current;
    if (!frame || !node || lastPainted.current === frame) return;
    if (node.width !== frame.displayWidth || node.height !== frame.displayHeight) {
      node.width = frame.displayWidth;
      node.height = frame.displayHeight;
    }
    node.getContext("2d")?.drawImage(frame, 0, 0);
    lastPainted.current = frame;
  }, []);

  /** The picture on screen now, at the device's own pixel size. */
  const snapshot = useCallback((): DeviceFrame | undefined => {
    const frame = latest.current;
    if (!frame) return undefined;
    const size = deviceSize.current;
    const rotated = frame.displayWidth > frame.displayHeight !== size.width > size.height;
    const still = document.createElement("canvas");
    still.width = (rotated ? size.height : size.width) || frame.displayWidth;
    still.height = (rotated ? size.width : size.height) || frame.displayHeight;
    const context = still.getContext("2d");
    if (!context) return undefined;
    context.drawImage(frame, 0, 0, still.width, still.height);
    const base64 = still.toDataURL("image/jpeg", 0.92).split(",")[1];
    return base64
      ? { mime: "image/jpeg", base64, capturedAt: new Date().toISOString() }
      : undefined;
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- synchronizes the selected device's video subscription, decoder and frame deadlines with panel visibility
  useEffect(() => {
    if (
      !enabled ||
      (!openMedia && !stream && !subscribeStream) ||
      !deviceId ||
      typeof VideoDecoder === "undefined"
    )
      return;
    let cancelled = false;
    let painting: number | undefined;
    let picture: LivePicture | undefined;
    // The device and the stream reader never change inside one session: a retry re-reads the
    // same device through the same authorized reader, and a changed device starts a new session.
    const id = deviceId;
    let configured: string | undefined;
    let awaitingKey = true;
    let preferHardware = true;
    let decodedWithHardware = false;
    let timestamp = 0;
    let failures = 0;
    let healthyAt: number | undefined;
    let decoderFailure: Error | undefined;
    let interruptPoll: (() => void) | undefined;
    let interruptBinary: ((outcome: BinaryOutcome) => void) | undefined;
    let frameTimer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    let push: ReturnType<typeof openPush> | undefined;
    const units = new H264AccessUnits();
    function clearFrameTimer() {
      clearTimeout(frameTimer);
      frameTimer = undefined;
    }
    // A decoder can accept data without producing a picture. Further compressed
    // data must not keep extending the same missing frame's deadline.
    function awaitPicture() {
      if (frameTimer !== undefined || cancelled || document.hidden) return;
      frameTimer = setTimeout(() => {
        frameTimer = undefined;
        if (cancelled || document.hidden) return;
        decoderFailure = new Error("Device video stopped updating");
        push?.interrupt();
        interruptPoll?.();
        interruptBinary?.({ kind: "decoderError", cause: decoderFailure });
      }, DECODE_FRAME_MS);
    }
    expectFrame.current = (target) => {
      if (target === id && picture) push?.check();
    };
    /** Resolves after `ms`, or at once when the session ends or visibility returns. */
    const pause = (ms: number) =>
      new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = undefined;
          resolve();
        };
        const timer = setTimeout(done, ms);
        wake = done;
      });
    function openPush(subscribe: NonNullable<DevicePanelApi["subscribeStream"]>) {
      let closed = false;
      let unsubscribe: (() => void) | undefined;
      let failure: { cause: unknown; setup: boolean } | undefined;
      let receive: (() => void) | undefined;
      let check: (() => void) | undefined;
      const queue: DeviceStreamChunk[] = [];
      let pictures = 0;
      let queuedChars = 0;
      const fail = (cause: unknown, setup = false) => {
        if (closed || failure) return;
        failure = { cause, setup };
        queue.length = 0;
        receive?.();
      };
      Promise.resolve()
        .then(() => {
          if (closed) return;
          return subscribe(
            id,
            (value) => {
              if (closed || failure) return;
              // Several transport fragments can belong to the same encoded picture.
              pictures += Number(value.boundary !== false);
              queuedChars += value.base64.length;
              if (
                pictures > PUSH_QUEUE_LIMIT ||
                queuedChars > PUSH_BASE64_LIMIT ||
                queue.length >= PUSH_FRAGMENT_LIMIT
              )
                return fail(RESTART_PUSH);
              queue.push(value);
              receive?.();
            },
            (cause) => fail(cause),
          );
        })
        .then((cleanup) => {
          if (closed) cleanup?.();
          else unsubscribe = cleanup;
        })
        .catch((cause) => fail(cause, true));
      return {
        get failure() {
          return failure;
        },
        async read(cursor: number | undefined) {
          if (!queue.length && !failure && !closed) {
            await new Promise<void>((resolve) => {
              let timer: ReturnType<typeof setTimeout> | undefined;
              let checking = false;
              // Static screens produce no push traffic. Restart only if the
              // recorder advanced past us or the independent read also failed.
              const probe = async () => {
                if (!stream || receive !== finish || document.hidden) return;
                checking = true;
                try {
                  const next = await withTimeout(stream(id, cursor), 3000, "Device video probe");
                  if (receive !== finish) return;
                  if (next.reset || next.cursor !== cursor || next.base64) {
                    timer = setTimeout(() => fail(RESTART_PUSH), PUSH_GRACE_MS);
                    return;
                  }
                  checking = false;
                  timer = setTimeout(() => void probe(), QUIET_STREAM_MS);
                } catch (cause) {
                  if (receive === finish) fail(cause);
                }
              };
              const finish = () => {
                clearTimeout(timer);
                receive = undefined;
                check = undefined;
                resolve();
              };
              receive = finish;
              // The decoder may deliver its first picture after this read starts.
              if (stream && cursor !== undefined) {
                timer = setTimeout(() => void probe(), QUIET_STREAM_MS);
                // Continuous input keeps the first check instead of postponing it.
                check = () => {
                  if (checking) return;
                  checking = true;
                  clearTimeout(timer);
                  timer = setTimeout(() => void probe(), INPUT_PROBE_MS);
                };
              }
            });
          }
          if (failure) throw failure.cause;
          const next = queue.shift();
          if (next) {
            pictures -= Number(next.boundary !== false);
            queuedChars -= next.base64.length;
          }
          return next;
        },
        interrupt() {
          receive?.();
        },
        /** An input was sent: asks the recorder soon whether the subscription missed a picture. */
        check() {
          check?.();
        },
        close() {
          closed = true;
          queue.length = 0;
          receive?.();
          unsubscribe?.();
        },
      };
    }
    function discardPicture() {
      clearFrameTimer();
      if (painting !== undefined) cancelAnimationFrame(painting);
      painting = undefined;
      lastPainted.current = null;
      latest.current?.close();
      latest.current = null;
    }
    function clearTouchTransport() {
      mediaTransportRef.current = undefined;
      setTouchReadyState(undefined);
    }
    function stop() {
      if (cancelled) return;
      cancelled = true;
      expectFrame.current = undefined;
      interruptPoll?.();
      interruptBinary?.({ kind: "closed", cause: new Error("Device media stream stopped") });
      document.removeEventListener("visibilitychange", onVisibilityChange);
      wake?.();
      push?.close();
      clearTouchTransport();
      discardPicture();
      if (decoder.state !== "closed") decoder.close();
      setLive(undefined);
    }
    function onVisibilityChange() {
      if (document.hidden) {
        clearFrameTimer();
        interruptBinary?.({ kind: "hidden" });
      } else {
        wake?.();
      }
      push?.interrupt();
    }
    function openDecoder(): VideoDecoder {
      const own: VideoDecoder = new VideoDecoder({
        output: (frame) => {
          if (cancelled || own !== decoder || push?.failure) return frame.close();
          clearFrameTimer();
          if (preferHardware) decodedWithHardware = true;
          latest.current?.close();
          latest.current = frame;
          healthyAt ??= monotonicNow();
          const aspect = frame.displayWidth / frame.displayHeight;
          const size = deviceSize.current;
          const rotated = aspect > 1 !== size.width > size.height;
          const width = (rotated ? size.height : size.width) || frame.displayWidth;
          const height = (rotated ? size.width : size.height) || frame.displayHeight;
          if (picture?.width !== width || picture.height !== height || picture.aspect !== aspect) {
            if (!picture) onFrameRef.current(id);
            picture = { width, height, aspect };
            setLive({ deviceId: id, openMedia, stream, subscribeStream, picture });
          }
          painting ??= requestAnimationFrame(() => {
            painting = undefined;
            paint();
          });
        },
        // A decoder that reports an error is closed for good; `run` replaces it.
        error: (cause) => {
          if (own !== decoder) return;
          decoderFailure = cause ?? new Error("Video decoder failed");
          push?.interrupt();
          interruptPoll?.();
          interruptBinary?.({ kind: "decoderError", cause: decoderFailure });
        },
      });
      return own;
    }
    let decoder: VideoDecoder = openDecoder();
    /** Drops everything of the failed attempt; the next attempt starts from a key picture. */
    function recover(keepPicture = false) {
      if (keepPicture && latest.current) {
        let lastFrame: DeviceFrame | undefined;
        try {
          lastFrame = snapshot();
        } catch {
          // A lost canvas can still recover through the next stream or still capture.
        }
        onInterruptedRef.current(id, lastFrame);
      }
      discardPicture();
      if (decoder.state !== "closed") decoder.close();
      decoder = openDecoder();
      decoderFailure = undefined;
      units.reset();
      configured = undefined;
      awaitingKey = true;
      picture = undefined;
      healthyAt = undefined;
      // Still captures take over while the video is down; a frozen picture would pass as live.
      setLive(undefined);
    }
    /**
     * Waits while the decoder is behind (legacy stream path). A queue that stays full is real
     * lag, not a burst, so its backlog is discarded and decoding resumes at the next key picture.
     */
    async function relieveDecoder() {
      for (let waited = 0; decoder.decodeQueueSize > DECODE_QUEUE_LIMIT; waited += DECODE_POLL_MS) {
        if (cancelled || decoderFailure || push?.failure) return;
        if (waited >= DECODE_STALL_MS) {
          if (push) throw RESTART_PUSH;
          decoder.reset();
          configured = undefined;
          awaitingKey = true;
          return;
        }
        await pause(DECODE_POLL_MS);
      }
    }
    // A pending cursor read may outlive its decoder. Ignore its eventual result
    // when a frame deadline, a decoder error or panel cleanup interrupted it.
    async function poll(cursor: number | undefined) {
      if (!stream) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const interrupted = new Promise<undefined>((resolve, reject) => {
        interruptPoll = () => resolve(undefined);
        timer = setTimeout(() => reject(new Error("Device video read timed out")), QUIET_STREAM_MS);
      });
      try {
        return await Promise.race([stream(id, cursor), interrupted]);
      } finally {
        clearTimeout(timer);
        interruptPoll = undefined;
      }
    }
    async function runBinaryAttempt(
      open: NonNullable<DevicePanelApi["openMedia"]>,
    ): Promise<BinaryOutcome> {
      let activeConn: DeviceMediaConnection | undefined;
      let attemptClosed = false;
      let earlyOutcome: BinaryOutcome | undefined;
      let resolveDone: ((outcome: BinaryOutcome) => void) | undefined;
      let inputReady = false;
      let nextSeq = 1;
      let lastSentLeaseId: string | undefined;
      let keyframeRequestedAt: number | undefined;
      let pendingKeyframeRequest = false;

      const finishAttempt = (outcome: BinaryOutcome) => {
        if (attemptClosed) return;
        attemptClosed = true;
        interruptBinary = undefined;
        const conn = activeConn;
        activeConn = undefined;
        clearTouchTransport();
        conn?.close();
        if (!cancelled) {
          const cause =
            outcome.kind === "ended"
              ? new Error(outcome.code)
              : outcome.kind === "closed"
                ? outcome.cause
                : outcome.kind === "decoderError"
                  ? outcome.cause
                  : new Error("Device panel hidden");
          onMediaSocketClosedRef.current?.(id, cause);
        }
        if (resolveDone) resolveDone(outcome);
        else earlyOutcome = outcome;
      };

      const sendOnSocket = (message: string) => {
        const conn = activeConn;
        if (!conn || attemptClosed) return false;
        void conn.send(message).catch((cause) => {
          finishAttempt({ kind: "closed", cause });
        });
        return true;
      };

      const requestKeyframe = () => {
        const now = monotonicNow();
        if (
          keyframeRequestedAt !== undefined &&
          elapsedSince(keyframeRequestedAt) < KEYFRAME_REQUEST_COOLDOWN_MS
        )
          return;
        keyframeRequestedAt = now;
        if (!sendOnSocket(encodeDeviceMediaKeyframe())) pendingKeyframeRequest = true;
      };

      const onPacket = (raw: Uint8Array) => {
        if (cancelled || attemptClosed || document.hidden) return;
        const packet = parseDeviceMediaPacket(raw);
        if (!packet) return;
        if (packet.kind === 2) {
          const message = packet.message;
          if (message.type === "input") {
            if (inputReady !== message.ready) {
              inputReady = message.ready;
              setTouchReadyState({ deviceId: id, openMedia, ready: inputReady });
            }
          } else if (message.type === "inputFailed") {
            onMediaInputFailedRef.current?.(id, message.seq, message.code);
          } else if (message.type === "ended") {
            finishAttempt({ kind: "ended", code: message.code, retry: message.retry });
          }
          return;
        }
        if (decoderFailure) {
          finishAttempt({ kind: "decoderError", cause: decoderFailure });
          return;
        }
        const displayWidth = packet.displayWidth || packet.videoWidth;
        const displayHeight = packet.displayHeight || packet.videoHeight;
        if (displayWidth > 0 && displayHeight > 0)
          deviceSize.current = { width: displayWidth, height: displayHeight };
        if (packet.reset) {
          clearFrameTimer();
          if (decoder.state !== "closed") decoder.reset();
          configured = undefined;
          awaitingKey = true;
          keyframeRequestedAt = undefined;
        }
        if (decoder.decodeQueueSize > DECODE_QUEUE_LIMIT) {
          clearFrameTimer();
          if (decoder.state !== "closed") decoder.reset();
          configured = undefined;
          awaitingKey = true;
          if (!packet.key || !packet.codec) {
            requestKeyframe();
            return;
          }
        }
        if (
          packet.key &&
          packet.codec &&
          (packet.codec !== configured || decoder.state === "unconfigured")
        ) {
          try {
            decoder.configure({
              codec: packet.codec,
              optimizeForLatency: true,
              hardwareAcceleration: preferHardware ? "prefer-hardware" : "no-preference",
            });
            configured = packet.codec;
          } catch (cause) {
            decoderFailure = cause instanceof Error ? cause : new Error(String(cause));
            finishAttempt({ kind: "decoderError", cause: decoderFailure });
            return;
          }
        }
        if (!configured || (awaitingKey && !packet.key)) return;
        awaitingKey = false;
        keyframeRequestedAt = undefined;
        awaitPicture();
        try {
          decoder.decode(
            new EncodedVideoChunk({
              type: packet.key ? "key" : "delta",
              timestamp: packet.ptsMicros,
              data: packet.data,
            }),
          );
        } catch (cause) {
          decoderFailure = cause instanceof Error ? cause : new Error(String(cause));
          finishAttempt({ kind: "decoderError", cause: decoderFailure });
        }
      };

      const onClose = () => {
        finishAttempt({ kind: "closed", cause: new Error("Device media stream closed.") });
      };

      interruptBinary = finishAttempt;
      const conn = await open(id, onPacket, onClose);
      if (cancelled || attemptClosed) {
        conn.close();
        return earlyOutcome ?? { kind: "closed", cause: new Error("Device media stream closed.") };
      }
      activeConn = conn;
      mediaTransportRef.current = {
        deviceId: id,
        sendLease(nextLeaseId) {
          if (!nextLeaseId || lastSentLeaseId === nextLeaseId) return;
          if (sendOnSocket(encodeDeviceMediaLease(nextLeaseId))) lastSentLeaseId = nextLeaseId;
        },
        sendTouch(phase, x, y) {
          if (attemptClosed || !activeConn) return undefined;
          const seq = nextSeq++;
          if (!sendOnSocket(encodeDeviceMediaTouch(seq, phase, x, y))) return undefined;
          return seq;
        },
      };
      if (leaseIdRef.current) mediaTransportRef.current.sendLease(leaseIdRef.current);
      if (pendingKeyframeRequest) {
        pendingKeyframeRequest = false;
        sendOnSocket(encodeDeviceMediaKeyframe());
      }
      if (earlyOutcome) return earlyOutcome;
      return new Promise<BinaryOutcome>((resolve) => {
        resolveDone = resolve;
      });
    }

    const run = async () => {
      let useBinary = !!openMedia;
      let cursor: number | undefined;
      let subscribe = subscribeStream;
      let splitBytes = 0;
      while (!cancelled) {
        try {
          if (document.hidden) {
            // The Host stops an unread stream; resume from a key picture when visible again.
            if (push) {
              push.close();
              push = undefined;
              recover(true);
            }
            cursor = undefined;
            splitBytes = 0;
            await pause(500);
            continue;
          }
          if (decoderFailure) throw decoderFailure;
          if (useBinary && openMedia) {
            const outcome = await runBinaryAttempt(openMedia);
            if (cancelled) return;
            if (outcome.kind === "hidden") {
              recover(true);
              continue;
            }
            if (outcome.kind === "ended") {
              // The Host may still record this device; that path reports its own refusal.
              if (outcome.code === "DEVICE_STREAM_UNSUPPORTED" && (subscribe || stream)) {
                useBinary = false;
                recover(true);
                continue;
              }
              if (!outcome.retry || isFatalStreamFailure(outcome.code)) return stop();
              if (healthyAt !== undefined && elapsedSince(healthyAt) >= STREAM_HEALTHY_MS)
                failures = 0;
              const delay = STREAM_RETRY_DELAYS_MS[failures++] ?? STREAM_SLOW_RETRY_MS;
              recover(true);
              await pause(delay);
              continue;
            }
            if (outcome.kind === "decoderError") {
              if (preferHardware && !decodedWithHardware) preferHardware = false;
              if (healthyAt !== undefined && elapsedSince(healthyAt) >= STREAM_HEALTHY_MS)
                failures = 0;
              const delay = STREAM_RETRY_DELAYS_MS[failures++] ?? STREAM_SLOW_RETRY_MS;
              recover(true);
              await pause(delay);
              continue;
            }
            if (healthyAt !== undefined && elapsedSince(healthyAt) >= STREAM_HEALTHY_MS)
              failures = 0;
            const delay = STREAM_RETRY_DELAYS_MS[failures++] ?? STREAM_SLOW_RETRY_MS;
            recover(true);
            await pause(delay);
            continue;
          }
          if (subscribe) push ??= openPush(subscribe);
          const value = push ? await push.read(cursor) : await poll(cursor);
          if (cancelled) return;
          if (push && document.hidden) continue;
          if (push?.failure) throw push.failure.cause;
          if (decoderFailure) throw decoderFailure;
          if (!value) continue;
          const bytes = value.base64 ? decodeBase64(value.base64) : undefined;
          if (
            push &&
            !value.reset &&
            cursor !== undefined &&
            value.cursor !== cursor + (bytes?.length ?? 0)
          ) {
            throw RESTART_PUSH;
          }
          cursor = value.cursor;
          deviceSize.current = { width: value.width, height: value.height };
          if (value.reset) {
            splitBytes = 0;
            // Only tear down the live canvas when the Host signaled a gap with no replacement
            // key frame yet. A reset chunk carrying a fresh GOP decodes in-place without flicker.
            if (push && configured && !bytes) {
              recover(true);
            } else {
              units.reset();
              decoder.reset();
              configured = undefined;
              awaitingKey = true;
            }
          }
          if (!bytes) continue;
          // Old Hosts use the size cap to indicate a split recorder write.
          const boundary = value.boundary ?? bytes.length < DEVICE_STREAM_MAX_CHUNK_BYTES;
          if (push) {
            splitBytes = boundary ? 0 : splitBytes + bytes.length;
            if (splitBytes > DEVICE_STREAM_MAX_CHUNK_BYTES) throw RESTART_PUSH;
          }
          const found = units.push(bytes, boundary);
          if (units.lost) throw LOST_PICTURE;
          for (const unit of found) {
            if (decoder.decodeQueueSize > DECODE_QUEUE_LIMIT) await relieveDecoder();
            if (cancelled) return;
            if (push?.failure) throw push.failure.cause;
            if (decoderFailure) throw decoderFailure;
            if (unit.key && unit.codec && unit.codec !== configured) {
              decoder.configure({
                codec: unit.codec,
                optimizeForLatency: true,
                hardwareAcceleration: preferHardware ? "prefer-hardware" : "no-preference",
              });
              configured = unit.codec;
            }
            if (!configured || (awaitingKey && !unit.key)) continue;
            awaitingKey = false;
            awaitPicture();
            decoder.decode(
              new EncodedVideoChunk({
                type: unit.key ? "key" : "delta",
                timestamp: timestamp++,
                data: unit.data,
              }),
            );
          }
        } catch (cause) {
          if (cancelled) return;
          if (useBinary) {
            interruptBinary = undefined;
            clearTouchTransport();
            if (canFallBackFromBinary(cause) && (subscribeStream || stream)) {
              useBinary = false;
              recover();
              continue;
            }
            if (isFatalStreamFailure(cause)) return stop();
            if (healthyAt !== undefined && elapsedSince(healthyAt) >= STREAM_HEALTHY_MS)
              failures = 0;
            const delay = STREAM_RETRY_DELAYS_MS[failures++] ?? STREAM_SLOW_RETRY_MS;
            recover(true);
            await pause(delay);
            continue;
          }
          const usePolling = push && stream && canFallBackToPolling(cause, push.failure?.setup);
          push?.close();
          push = undefined;
          cursor = undefined;
          splitBytes = 0;
          // Not a failure: without a cursor the Host replays from its latest key picture.
          if (cause === LOST_PICTURE) {
            recover(true);
            continue;
          }
          if (usePolling) {
            subscribe = undefined;
            recover();
            continue;
          }
          if (cause !== RESTART_PUSH && isFatalStreamFailure(cause)) return stop();
          if (healthyAt !== undefined && elapsedSince(healthyAt) >= STREAM_HEALTHY_MS) failures = 0;
          const delay = STREAM_RETRY_DELAYS_MS[failures++] ?? STREAM_SLOW_RETRY_MS;
          recover(true);
          // A cursor gap needs a fresh key frame. Reopen once immediately, then back off.
          if (cause !== RESTART_PUSH || failures > 1) await pause(delay);
        }
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    run().catch(stop);
    return stop;
  }, [enabled, openMedia, stream, subscribeStream, deviceId, paint, snapshot]);

  const canvasRef = useCallback(
    (node: HTMLCanvasElement | null) => {
      if (canvas.current !== node) lastPainted.current = null;
      canvas.current = node;
      paint();
    },
    [paint],
  );
  const socketTouchReady =
    enabled &&
    touchReadyState?.deviceId === deviceId &&
    touchReadyState.openMedia === openMedia &&
    touchReadyState.ready;
  return {
    picture:
      enabled &&
      live?.deviceId === deviceId &&
      live.openMedia === openMedia &&
      live.stream === stream &&
      live.subscribeStream === subscribeStream
        ? live.picture
        : undefined,
    canvasRef,
    expectFrame: (id: string) => expectFrame.current?.(id),
    snapshot,
    socketTouchReady,
    mediaTouch: () =>
      socketTouchReady && mediaTransportRef.current?.deviceId === deviceId
        ? mediaTransportRef.current
        : undefined,
  };
}
