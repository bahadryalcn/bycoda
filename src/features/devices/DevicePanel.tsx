import { toolPreferences } from "../host-tools/public/toolPreferences";
import type { CSSProperties, ReactNode } from "react";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { OutputBlock } from "../../shared/ui/OutputBlock";
import { Text } from "../../shared/ui/Text";
import { NumberField } from "../../shared/ui/NumberField";
import { DeviceBar } from "./ui/DeviceBar";
import { DevicePicker } from "./ui/DevicePicker";
import { DeviceSetupPanel } from "./ui/DeviceSetupPanel";
import { DeviceConnectState, DeviceWaitingState } from "./ui/DeviceStageStates";
import { DeviceFrameImage } from "./ui/DeviceFrameImage";
import { DeviceFrameState } from "./ui/DeviceFrameState";
import { DeviceOptionsMenu } from "./ui/DeviceOptionsMenu";
import { DeviceRail, type DeviceAppliedSettings } from "./ui/DeviceRail";
import { saveFileCopy } from "../../platform/tauri/fs";
import { framePng, screenshotName } from "./model/screenshot";
import { DeviceInspector } from "./ui/DeviceInspector";
import { isTransientTransportError, presentRemoteError } from "../connections/public/remoteFailure";
import { useGracedFailure } from "../connections/public/transientFailure";
import { recordUiLog } from "../diagnostics/public/uiLog";
import { useImageObjectUrl } from "../../shared/hooks/useImageObjectUrl";
import { useDeviceStatus } from "./hooks/useDeviceStatus";
import { useDeviceLiveStream } from "./hooks/useDeviceLiveStream";
import { useClearRecoveredOutage } from "./hooks/useClearRecoveredOutage";
import { useWaitForDevice } from "./hooks/useWaitForDevice";
import { kindLabel, platformVersionLabel, stateLabel } from "./model/deviceLabels";
import { deviceProblem, setupActionReasons, splitDiscoveryErrors } from "./model/deviceProblems";
import { createAnnotationDraftCache } from "./model/annotationDraftCache";
import {
  createSocketTouchSession,
  createTouchSession,
  type SocketTouchSession,
  type TouchPoint,
  type TouchSession,
} from "./model/touchSession";
import { isUnsentInput, resendUnsentInput } from "./model/resendUnsentInput";
import {
  peekToolsDraftPart,
  subscribeToolsDraftTransfer,
  writeToolsDraftPart,
  holdToolsDraftTransfer,
  type ToolsDraftScope,
} from "../host-tools/toolsDraftTransfer";
import { TextField } from "../../shared/ui/TextField";
import { TextareaField } from "../../shared/ui/TextareaField";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as technicalI18n from "../../shared/i18n/technical";
import { DeviceNotices } from "./ui/DeviceNotices";
import { DEVICE_STILL_MIN_GAP_MS } from "../../shared/model/host-contracts/native-devices";
import { LoadingText } from "../../shared/ui/LoadingText";
import { Button } from "../../shared/ui/Button";
import { ErrorNotice } from "../../shared/ui/ErrorNotice";
import { FailureState } from "../../shared/ui/FailureState";
import { useConnectionErrorShownCentrally } from "../../shared/ui/connectionErrorGate";
import { Progress } from "../../shared/ui/Progress";
import { Popover } from "../../shared/ui/Popover";
import { PanelHeader } from "../../shared/ui/PanelHeader";
import { MediaToolbarButton } from "../../shared/ui/MediaToolbar";
import {
  ImageAnnotationCanvas,
  ImageAnnotationToolbar,
  rasterizeImageAnnotations,
  type ImageAnnotationDocument,
} from "../../shared/ui/ImageAnnotationCanvas";
import { Check, MessageSquarePlus, MoreHorizontal, RotateCcw, Trash2 } from "../../shared/ui/icons";
import "./DevicePanel.css";
import { hitTestDeviceNodes } from "./deviceInspector";
import {
  DeviceImageDraftChangedError,
  DeviceImageDraftDeliveryUncertainError,
  DeviceImageDraftRejectedError,
  reconcileDeviceImageTransfer,
  type DeviceImageTransferOperation,
} from "./deviceImageComposer";
import type {
  DeviceAction,
  DeviceFrame,
  DeviceHostStatus,
  DevicePanelApi,
  DeviceSummary,
  DeviceControlStatus,
  DeviceControlLease,
  DeviceInspection,
} from "./types";
import { hostLifetimeDeadline, remainingUntil } from "../../shared/lib/time/hostLifetime";
import { monotonicNow } from "../../shared/lib/time/timestamps";
const { t, useLocale } = technicalI18n;
/** `deadline` is on this client's monotonic clock, so Host clock skew cannot end or extend control. */
type HeldLease = DeviceControlLease & { deadline: number };
/** `sentAt` is read before the request; a Host without `leaseTtlMs` only offers its wall-clock end. */
const heldLease = (lease: DeviceControlLease, sentAt: number): HeldLease => ({
  ...lease,
  deadline: hostLifetimeDeadline(lease.leaseTtlMs ?? lease.expiresAt - Date.now(), sentAt),
});
type DeviceOperation =
  | "status"
  | "connect"
  | "refresh"
  | "capture"
  | "add"
  | "addImage"
  | "reconcileImage"
  | "boot"
  | "setup"
  | "setupControl"
  | "start"
  | "stop"
  | "inspect"
  | DeviceAction["type"];
type AnnotationDraft = {
  frame: DeviceFrame;
  document: ImageAnnotationDocument;
  undo: ImageAnnotationDocument[];
  redo: ImageAnnotationDocument[];
  comment: string;
  transferOperation?: DeviceImageTransferOperation;
};
// Layout/tool switches unmount the surface. Keep unfinished image edits in the
// source conversation and machine scope, without retaining a device permission.
/** Consecutive failed control-status reads before the UI treats control as lost (10 s apart). */
const CONTROL_STATUS_MAX_FAILURES = 3;
/** Pointer position as a 0 to 1 fraction of the preview, clamped so a drag past the edge stays on screen. */
const touchPoint = (
  event: { clientX: number; clientY: number },
  bounds: { left: number; top: number; width: number; height: number },
): TouchPoint => ({
  x: Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width)),
  y: Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height)),
});

const annotationDraftCache = createAnnotationDraftCache<AnnotationDraft>();
type DeviceInputs = Record<string, { app: string; text: string }>;
const inputDraftCache = new Map<string, DeviceInputs>();
const unavailableTransport = (cause: unknown) =>
  /RPC_HOST_UNAVAILABLE|host unavailable|host connection.*(?:closed|refused)/i.test(String(cause));

function findRequestedDevice(
  list: readonly DeviceSummary[],
  requested: string,
): DeviceSummary | undefined {
  const exact = list.find((item) => item.id === requested);
  if (exact) return exact;
  const byName = list.filter((item) => item.name === requested);
  return byName.length === 1 ? byName[0] : undefined;
}

type DevicePanelProps = {
  transferScope?: ToolsDraftScope;
  active?: boolean;
  api: DevicePanelApi;
  /** One-shot device selection request (e.g. from conversation `devices.open` / `ui.tools.open`). */
  deviceRequest?: { id: string; deviceId: string };
  hostLabel?: string;
  machinePicker?: ReactNode;
  onAddDevice?: (device: DeviceSummary) => Promise<void>;
  onAddImage?: (
    device: DeviceSummary,
    frame: DeviceFrame,
    comment: string,
    operation?: DeviceImageTransferOperation,
    intent?: "review",
  ) => Promise<void>;
  draftScope?: string;
};

const apiKeys = new WeakMap<object, number>();
let nextApiKey = 0;
function apiKeyFor(api: DevicePanelApi): number {
  let key = apiKeys.get(api);
  if (key === undefined) {
    key = nextApiKey++;
    apiKeys.set(api, key);
  }
  return key;
}

/** A visible panel follows the selected device and acquires its control lease. */
export function DevicePanel(props: DevicePanelProps) {
  // A new Host API (conversation or machine switch) starts a fresh surface.
  return <DevicePanelSurface key={apiKeyFor(props.api)} {...props} />;
}

function DevicePanelSurface({
  active: visible = true,
  api,
  deviceRequest,
  hostLabel,
  machinePicker,
  onAddDevice,
  onAddImage,
  draftScope,
  transferScope,
}: DevicePanelProps) {
  useLocale();
  const saved = transferScope ? peekToolsDraftPart(transferScope, "device") : undefined;
  const [status, setStatus] = useState<DeviceHostStatus>();
  const [devices, setDevices] = useState<DeviceSummary[]>([]);
  const [devicesLoaded, setDevicesLoaded] = useState(false);
  const [selected, setSelected] = useState(saved?.selected ?? "");
  const [frame, setFrame] = useState<DeviceFrame | undefined>(
    saved?.annotations[saved.selected]?.frame,
  );
  /** Why a listed device cannot be used yet, by device ID. */
  const [deviceProblems, setDeviceProblems] = useState<Record<string, string>>({});
  const [connectionUnavailable, setConnectionUnavailable] = useState(false);
  const [discoveryUnavailable, setDiscoveryUnavailable] = useState(false);
  /** The Host answered before its slowest device source; the rest of the list follows. */
  const [discoveryPending, setDiscoveryPending] = useState(false);
  const [listFailure, setListFailure] = useState<{ cause: unknown; disconnected: boolean }>();
  const [listAttempt, setListAttempt] = useState(0);
  const [liveCaptureFailure, setLiveCaptureFailure] = useState<{
    deviceId: string;
    cause: unknown;
  }>();
  const [autoLive] = useState(() => toolPreferences.deviceAutoLive.load());
  // A panel restored from a retained draft (for example after moving the dock) keeps viewing that
  // device like a freshly opened one; a frozen annotation frame stays paused. An unbooted device
  // is corrected to paused when the device list loads.
  const [live, setLive] = useState(() => autoLive && !!saved?.selected && !saved.annotating);
  const [actionBusy, setBusy] = useState(false);
  const [operation, setOperation] = useState<DeviceOperation>();
  const [loadingDevices, setLoadingDevices] = useState(false);
  const [error, setError] = useState<string | undefined>(saved?.error);
  const showActionError = (cause: unknown) =>
    setError(presentRemoteError(cause, { explicit: true }));
  const [errorOperation, setErrorOperationState] = useState<DeviceOperation>(
    (saved?.errorOperation as DeviceOperation) ?? "status",
  );
  const errorOperationRef = useRef<DeviceOperation>(
    (saved?.errorOperation as DeviceOperation) ?? "status",
  );
  const retainedOutcome = useRef(Boolean(saved?.error || saved?.notice || saved?.actionCompleted));
  const setErrorOperation = useCallback((name: DeviceOperation) => {
    errorOperationRef.current = name;
    setErrorOperationState(name);
  }, []);
  const [control, setControl] = useState(false);
  const [controlStatus, setControlStatus] = useState<DeviceControlStatus>();
  const claimOnInput = useRef<(status: DeviceControlStatus) => Promise<void>>(async () => {});
  const [controlError, setControlError] = useState<string>();
  const [controlLease, setControlLease] = useState<HeldLease>();
  const controlLeaseRef = useRef(controlLease);
  controlLeaseRef.current = controlLease;
  const claimRequests = useRef<Record<string, string>>({});
  const [inspection, setInspection] = useState<DeviceInspection>();
  const [inspectionSearch, setInspectionSearch] = useState("");
  const [selectedNode, setSelectedNode] = useState("");
  const [hoveredNode, setHoveredNode] = useState("");
  const [imageSize, setImageSize] = useState({ width: 0, height: 0 });
  const [frameStale, setFrameStale] = useState(false);
  const inputDrafts = useRef<DeviceInputs>(
    saved?.inputs ?? (draftScope ? inputDraftCache.get(draftScope) : undefined) ?? {},
  );
  const [app, setApp] = useState(saved?.app ?? "");
  const [text, setText] = useState(saved?.text ?? "");
  const [output, setOutput] = useState(saved?.output ?? "");
  const [deviceNotice, setDeviceNotice] = useState<
    | {
        text: string;
        error: boolean;
      }
    | undefined
  >(saved?.notice);
  // Set when the device action itself succeeded but the follow-up frame read failed.
  const [actionCompleted, setActionCompleted] = useState(saved?.actionCompleted ?? false);
  const [x, setX] = useState(0);
  const [y, setY] = useState(0);
  const [endX, setEndX] = useState(0);
  const [endY, setEndY] = useState(0);
  const [surface, setSurface] = useState<
    "menu" | "app" | "text" | "coordinates" | "note" | "setup" | "output" | "inspector"
  >();
  const [surfaceAnchor, setSurfaceAnchor] = useState<HTMLElement | null>(null);
  const [annotating, setAnnotating] = useState(saved?.annotating ?? false);
  const [annotationTool, setAnnotationTool] = useState<"box" | "arrow" | "pen" | "pin">(
    saved?.annotationTool ?? "box",
  );
  const [zoom, setZoom] = useState(saved?.zoom ?? toolPreferences.devicePreviewScale.load());
  const [deviceFrame, setDeviceFrame] = useState(() => toolPreferences.deviceFrame.load());
  const changeDeviceFrame = (on: boolean) => {
    setDeviceFrame(on);
    toolPreferences.deviceFrame.save(on);
  };
  // What this panel last applied per device; the Host does not report these settings back.
  const [appliedSettings, setAppliedSettings] = useState<Record<string, DeviceAppliedSettings>>({});
  const [annotations, setAnnotationState] = useState<Record<string, AnnotationDraft>>(
    () => saved?.annotations ?? (draftScope ? (annotationDraftCache.get(draftScope) ?? {}) : {}),
  );
  const annotationsRef = useRef(annotations);
  // Pins this scope while the panel is mounted so the bounded draft cache never evicts a draft the user is editing.
  useEffect(() => (draftScope ? annotationDraftCache.pin(draftScope) : undefined), [draftScope]);
  useEffect(() => {
    if (!transferScope) return;
    return subscribeToolsDraftTransfer(transferScope, ({ device }) => {
      if (!device) return;
      setSelected(device.selected);
      // A moved panel keeps viewing the retained device like a freshly opened one; a frozen
      // annotation frame stays paused.
      setLive(autoLive && !!device.selected && !device.annotating);
      setApp(device.app);
      setText(device.text);
      inputDrafts.current = device.inputs ?? {};
      setZoom(device.zoom);
      setAnnotating(device.annotating ?? false);
      setAnnotationTool(device.annotationTool ?? "box");
      setFrame(device.annotations[device.selected]?.frame);
      setControl(false);
      setControlStatus(undefined);
      setControlLease(undefined);
      setInspection(undefined);
      setError(device.error);
      retainedOutcome.current = Boolean(device.error || device.notice || device.actionCompleted);
      setErrorOperationState((device.errorOperation as DeviceOperation) ?? "status");
      errorOperationRef.current = (device.errorOperation as DeviceOperation) ?? "status";
      setOutput(device.output ?? "");
      setDeviceNotice(device.notice);
      setActionCompleted(device.actionCompleted ?? false);
      annotationsRef.current = device.annotations;
      setAnnotationState(device.annotations);
      if (draftScope) annotationDraftCache.set(draftScope, device.annotations);
    });
  }, [transferScope?.cwd, transferScope?.sessionId, transferScope?.targetValue, draftScope]);
  // Draft text is scoped to its actual device. A draft never carries a control lease.
  useLayoutEffect(() => {
    if (!selected) return;
    const previous = inputDrafts.current[selected];
    if ((!previous && !app && !text) || (previous?.app === app && previous.text === text)) return;
    inputDrafts.current = { ...inputDrafts.current, [selected]: { app, text } };
    // Retain every unfinished device draft. Transfer's UTF-8 budget rejects an
    // oversized snapshot instead of silently evicting user-authored text.
    if (!app && !text) delete inputDrafts.current[selected];
    if (draftScope) {
      if (inputDraftCache.has(draftScope)) inputDraftCache.delete(draftScope);
      if (Object.keys(inputDrafts.current).length)
        inputDraftCache.set(draftScope, inputDrafts.current);
      while (inputDraftCache.size > 64)
        inputDraftCache.delete(inputDraftCache.keys().next().value!);
    }
  }, [selected, app, text, draftScope]);
  useEffect(() => {
    if (visible && transferScope)
      writeToolsDraftPart(transferScope, "device", {
        selected,
        app,
        text,
        inputs: inputDrafts.current,
        zoom,
        annotating,
        annotationTool,
        annotations,
        error,
        errorOperation,
        output,
        notice: deviceNotice,
        actionCompleted,
      });
  }, [
    visible,
    transferScope?.cwd,
    transferScope?.sessionId,
    transferScope?.targetValue,
    selected,
    app,
    text,
    zoom,
    annotating,
    annotationTool,
    annotations,
    error,
    errorOperation,
    output,
    deviceNotice,
    actionCompleted,
  ]);
  useLayoutEffect(() => {
    annotationsRef.current = annotations;
  }, [annotations]);
  const setAnnotations = (
    change:
      | Record<string, AnnotationDraft>
      | ((value: Record<string, AnnotationDraft>) => Record<string, AnnotationDraft>),
  ) => {
    // Compute from the latest drafts and retain them in the module cache here,
    // not inside a state updater that React may repeat or discard.
    const next = typeof change === "function" ? change(annotationsRef.current) : change;
    annotationsRef.current = next;
    if (draftScope) annotationDraftCache.set(draftScope, next);
    setAnnotationState(next);
  };
  const gesture = useRef<{
    x: number;
    y: number;
    clientX: number;
    clientY: number;
    pointerId: number;
    deviceId: string;
    leaseId: string | undefined;
    width: number;
    height: number;
  } | null>(null);
  // The one live touch in progress; it owns a pointer, a target and a lease until it ends.
  const liveTouch = useRef<{
    session: TouchSession | SocketTouchSession;
    pointerId: number;
    socket: boolean;
  } | null>(null);
  const recentSocketTouchSeqs = useRef(
    new Map<number, { session?: SocketTouchSession; deviceId: string; reported: boolean }>(),
  );
  const reportSocketInputFailure = useRef<(deviceId: string, seq: number, code: string) => void>(
    () => {},
  );
  const scope = useMemo(() => ({}), [api]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const pending = useRef<object | null>(null);
  const pendingDone = useRef<Promise<void>>(Promise.resolve());
  const inputQueue = useRef<Promise<void>>(Promise.resolve());
  const refreshAfterInput = useRef<(() => void) | undefined>(undefined);
  const typingTarget = useRef<HTMLButtonElement | null>(null);
  const queuedText = useRef<{
    command: Extract<DeviceAction, { type: "type" }>;
    leaseId?: string;
    deviceId: string;
    scope: object;
  } | null>(null);
  const queuedGestures = useRef(0);
  const capturePending = useRef<Promise<DeviceFrame> | null>(null);
  const inputRevision = useRef(0);
  // Gestures up to this revision were made while the connection was down and are not sent late.
  const undeliveredThrough = useRef(0);
  const mounted = useRef(true);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const deviceStatus = useDeviceStatus(
    api,
    visible,
    setStatus,
    connectionUnavailable || !!listFailure?.disconnected,
    deviceRequest?.id,
  );
  const busy = actionBusy || deviceStatus.loading;
  const discoveryFailure = useGracedFailure({
    error: visible && status?.running ? listFailure?.cause : undefined,
    loading: visible && (loadingDevices || operation === "refresh"),
    retry: () => setListAttempt((value) => value + 1),
    defer: true,
  });
  const liveCaptureCause =
    visible && live && liveCaptureFailure?.deviceId === selected
      ? liveCaptureFailure.cause
      : undefined;
  const liveCaptureUnavailable = unavailableTransport(liveCaptureCause);
  const captureFailure = useGracedFailure({
    error: liveCaptureCause,
    scope: selected,
    defer: true,
  });
  const execute = useCallback(
    async <T,>(
      name: DeviceOperation,
      work: (isCurrent: () => boolean) => Promise<T>,
      commit: (value: T) => void,
      isDeviceInput = false,
    ) => {
      if (pending.current || !visibleRef.current) return;
      const token = {};
      let finishPending!: () => void;
      pendingDone.current = new Promise<void>((resolve) => {
        finishPending = resolve;
      });
      retainedOutcome.current = false;
      const requestScope = scope;
      pending.current = token;
      const releaseTransfer = transferScope ? holdToolsDraftTransfer(transferScope) : undefined;
      const current = () => mounted.current && currentScope.current === requestScope;
      setBusy(true);
      setOperation(name);
      setError(undefined);
      setErrorOperation(name);
      if (name !== "addImage" && name !== "capture") setActionCompleted(false);
      try {
        // Lifecycle, inspection and explicit capture still wait for the current frame.
        if (isDeviceInput) inputRevision.current++;
        else await capturePending.current?.catch(() => {});
        await inputQueue.current;
        if (!current()) return;
        const value = await work(current);
        if (current()) commit(value);
      } catch (cause) {
        if (current()) {
          // A refresh is a repeatable read. Keep action failures immediate and never replay input.
          if (name !== "refresh" || !isTransientTransportError(cause))
            setError(presentRemoteError(cause, { explicit: true }));
          if (name === "status") setStatus(undefined);
          if (name === "refresh") {
            setDiscoveryUnavailable(true);
            setListFailure({ cause, disconnected: true });
          }
          if (/DEVICE_CONTROL_LEASE_INVALID/.test(String(cause))) {
            setControl(false);
            setControlLease(undefined);
            delete claimRequests.current[selectedRef.current];
          }
          if (/DEVICE_INSPECTION_STALE/.test(String(cause))) {
            setInspection(undefined);
            setSelectedNode("");
            setHoveredNode("");
          }
          if (
            name === "capture" ||
            name === "press" ||
            name === "swipe" ||
            name === "home" ||
            name === "type" ||
            name === "openApp"
          ) {
            setFrameStale(true);
            setInspection(undefined);
            setSelectedNode("");
          }
          if (name !== "refresh" && unavailableTransport(cause)) setConnectionUnavailable(true);
        }
      } finally {
        finishPending();
        releaseTransfer?.();
        if (current() && pending.current === token) {
          pending.current = null;
          setBusy(false);
          setOperation(undefined);
        }
      }
    },
    [scope, transferScope?.cwd, transferScope?.sessionId, transferScope?.targetValue],
  );
  const capture = useCallback(
    (deviceId: string, background = false) => {
      const requestScope = scope;
      const revision = inputRevision.current;
      const read = background && api.capturePreview ? api.capturePreview : api.capture;
      const operation = read(deviceId).then(
        (value) => {
          if (
            mounted.current &&
            currentScope.current === requestScope &&
            (!background || revision === inputRevision.current)
          ) {
            setConnectionUnavailable(false);
            if (selectedRef.current === deviceId) setLiveCaptureFailure(undefined);
          }
          return value;
        },
        (cause: unknown) => {
          if (
            !background &&
            mounted.current &&
            currentScope.current === requestScope &&
            unavailableTransport(cause)
          )
            setConnectionUnavailable(true);
          throw cause;
        },
      );
      capturePending.current = operation;
      void operation
        .finally(() => {
          if (capturePending.current === operation) capturePending.current = null;
        })
        .catch(() => {});
      return operation;
    },
    [api, scope],
  );
  const selectDevice = useCallback(
    (deviceId: string, booted = false, preserveDiscoveryError = false) => {
      if (controlLeaseRef.current) delete claimRequests.current[controlLeaseRef.current.deviceId];
      setSelected(deviceId);
      setApp(inputDrafts.current[deviceId]?.app ?? "");
      setFrame(undefined);
      setLive(booted && autoLive);
      setControl(false);
      setControlStatus(undefined);
      setControlError(undefined);
      setControlLease(undefined);
      setInspection(undefined);
      setSelectedNode("");
      setFrameStale(false);
      setText(inputDrafts.current[deviceId]?.text ?? "");
      setOutput("");
      setDeviceNotice(undefined);
      setActionCompleted(false);
      setConnectionUnavailable(false);
      setAnnotating(false);
      setSurface(undefined);
      // Host/discovery failures remain relevant across selections. Device action
      // and capture failures belong only to the device that produced them.
      if (
        !preserveDiscoveryError &&
        errorOperationRef.current !== "status" &&
        errorOperationRef.current !== "refresh"
      )
        setError(undefined);
    },
    [autoLive],
  );
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const appliedDeviceRequest = useRef<string | undefined>(undefined);
  const requestId = deviceRequest?.id;
  const requestedDevice = deviceRequest?.deviceId;
  const applyDevices = useCallback(
    (value: Awaited<ReturnType<DevicePanelApi["list"]>>) => {
      const { failures, devices: problems, pending: partial } = splitDiscoveryErrors(value.errors);
      setDeviceProblems(problems);
      setDiscoveryPending(partial);
      const warning = failures.length ? failures.join("\n") : undefined;
      if (warning)
        recordUiLog("warn", "devices.list", "Device discovery reported platform errors", {
          count: failures.length,
        });
      setListFailure(warning ? { cause: warning, disconnected: false } : undefined);
      setDiscoveryUnavailable(failures.length > 0);
      if (!warning && !retainedOutcome.current && errorOperationRef.current === "refresh") {
        setError(undefined);
      }
      // Failed or unfinished discovery cannot confirm that previously observed devices went away.
      if ((warning || partial) && !value.devices.length) return;
      setDevicesLoaded(true);
      setDevices(value.devices);
      // Follow the running device once per request. Never replace an annotation or
      // choose an unrelated phone while the requested device is still starting.
      if (requestId && requestedDevice && appliedDeviceRequest.current !== requestId) {
        if (annotating) return;
        const target = findRequestedDevice(value.devices, requestedDevice);
        if (!target) {
          if (!warning && !partial)
            setListFailure({
              cause: t("The device connection is unavailable. Refresh devices to reconnect."),
              disconnected: false,
            });
          return;
        }
        if (target.booted) appliedDeviceRequest.current = requestId;
        if (selectedRef.current !== target.id) selectDevice(target.id, target.booted, true);
        else if (target.booted && autoLive) setLive(true);
        return;
      }
      const current = value.devices.find((device) => device.id === selectedRef.current);
      if (!current) {
        // An emulator is listed by its AVD name while stopped and by its serial while running.
        // Follow it when it starts or stops outside the panel, together with its unsent text.
        const previousId = selectedRef.current;
        const previous = devicesRef.current.find((device) => device.id === previousId);
        const moved =
          previousId && !annotating && !previous?.physical
            ? findRequestedDevice(value.devices, previous?.name ?? previousId)
            : undefined;
        if (moved && !moved.physical) {
          const { [previousId]: unsent, ...others } = inputDrafts.current;
          if (unsent) inputDrafts.current = { [moved.id]: unsent, ...others };
          selectDevice(moved.id, moved.booted, true);
          return;
        }
        if (selectedRef.current && transferScope && peekToolsDraftPart(transferScope, "device"))
          return;
        // Prefer a connected phone. Opening the panel does not send input or boot a device.
        const preferred =
          value.devices.find((device) => device.booted && device.physical) ??
          value.devices.find((device) => device.booted) ??
          value.devices.find((device) => device.physical) ??
          value.devices[0];
        selectDevice(preferred?.id ?? "", !!preferred?.booted, true);
      } else if (!current.booted) {
        setFrame(undefined);
        setLive(false);
        setOutput("");
      } else if (
        autoLive &&
        current.physical &&
        devicesRef.current.some((device) => device.id === current.id && !device.booted)
      )
        // The phone was just approved or reconnected.
        setLive(true);
    },
    [
      selectDevice,
      requestId,
      requestedDevice,
      annotating,
      autoLive,
      transferScope?.cwd,
      transferScope?.sessionId,
      transferScope?.targetValue,
    ],
  );
  // Refresh the observed device list after opening, recovery or a background read failure.
  useEffect(() => {
    if (!visible) return;
    // An unread/failed status is not a confirmed stop; keep the retained target and frame.
    if (!status) return;
    if (!status.running) {
      setLoadingDevices(false);
      setListFailure(undefined);
      setDevicesLoaded(false);
      setLive(false);
      setSelected("");
      setFrame(undefined);
      setDevices([]);
      return;
    }
    let active = true;
    setLoadingDevices(true);
    void api
      .list()
      .then(
        (value) => {
          if (!active) return;
          applyDevices(value);
        },
        (cause: unknown) => {
          if (active) {
            setDiscoveryUnavailable(true);
            // Keep discovery failures independent of frame and action outcomes.
            setListFailure({ cause, disconnected: true });
          }
        },
      )
      .finally(() => {
        if (active) setLoadingDevices(false);
      });
    return () => {
      active = false;
    };
  }, [api, status?.running, applyDevices, visible, deviceStatus.reload, listAttempt]);
  // Video when the Host can stream this device; the still captures below are the fallback.
  const liveStream = useDeviceLiveStream({
    openMedia: api.openMedia,
    stream: api.stream,
    subscribeStream: api.subscribeStream,
    deviceId: selected,
    enabled: visible && live && !!selected && !!status?.running,
    leaseId: controlLease?.leaseId,
    onInterrupted: (deviceId, lastFrame) => {
      if (selectedRef.current !== deviceId) return;
      if (lastFrame) setFrame(lastFrame);
      setFrameStale(true);
    },
    onFrame: useCallback((deviceId: string) => {
      if (selectedRef.current !== deviceId) return;
      setLiveCaptureFailure(undefined);
      setFrameStale(false);
      setActionCompleted(false);
      if (errorOperationRef.current === "capture") setError(undefined);
    }, []),
    onMediaInputFailed: (deviceId, seq, code) =>
      reportSocketInputFailure.current(deviceId, seq, code),
    onMediaSocketClosed: (deviceId, cause) => {
      if (selectedRef.current !== deviceId) return;
      recentSocketTouchSeqs.current.clear();
      if (liveTouch.current?.socket && !liveTouch.current.session.closed) {
        (liveTouch.current.session as SocketTouchSession).abort(cause);
      }
    },
  });
  const streaming = !!liveStream.picture;
  const screenSize = liveStream.picture ?? imageSize;
  // A video frame proves the stream is alive. Recovery of control needs a
  // successful capture through the same Host request path as input.
  const skipStillCapture = streaming && !connectionUnavailable;
  useEffect(() => {
    if (!visible || !live || !selected || !status?.running || skipStillCapture) return;
    setLiveCaptureFailure(undefined);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    let listRefreshed = false;
    let refreshScheduled = false;
    let lastCaptureAt = -Infinity;
    const poll = async () => {
      refreshScheduled = false;
      if (cancelled) return;
      const started = performance.now();
      const revision = inputRevision.current;
      if (
        !document.hidden &&
        !pending.current &&
        !capturePending.current &&
        !queuedGestures.current
      ) {
        try {
          const value = await capture(selected, true);
          lastCaptureAt = performance.now();
          if (!cancelled && revision === inputRevision.current) {
            setFrame(value);
            setFrameStale(false);
            setInspection(undefined);
            setSelectedNode("");
            failures = 0;
            if (listRefreshed) {
              listRefreshed = false;
              setListAttempt((attempt) => attempt + 1);
            }
            if (errorOperationRef.current === "capture") setError(undefined);
            setActionCompleted(false);
          }
        } catch (cause) {
          if (!cancelled && revision === inputRevision.current) {
            // Capture retries already back off. Only their presentation needs a grace period.
            setLiveCaptureFailure({ deviceId: selected, cause });
            setFrameStale(true);
            failures++;
            // The device may have been turned off or unplugged. Read the list once per run of
            // failures, and again when the screen returns.
            if (failures === 2 && !isTransientTransportError(cause)) {
              listRefreshed = true;
              setListAttempt((attempt) => attempt + 1);
            }
          }
        }
      }
      if (!cancelled)
        timer = setTimeout(
          () => {
            void poll();
          },
          failures
            ? Math.min(8000, 1000 * 2 ** failures)
            : revision !== inputRevision.current
              ? DEVICE_STILL_MIN_GAP_MS
              : Math.max(DEVICE_STILL_MIN_GAP_MS, 333 - (performance.now() - started)),
        );
    };
    // Wake the fallback once after a burst, without running parallel captures.
    refreshAfterInput.current = () => {
      if (capturePending.current || failures || refreshScheduled) return;
      refreshScheduled = true;
      clearTimeout(timer);
      // Allow one display frame for the input to land, respecting the gap from
      // the last capture even when a burst of input arrives just after it.
      const remaining = DEVICE_STILL_MIN_GAP_MS - (performance.now() - lastCaptureAt);
      timer = setTimeout(() => void poll(), Math.max(16, remaining));
    };
    void poll();
    return () => {
      refreshAfterInput.current = undefined;
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [live, selected, capture, status?.running, visible, skipStillCapture]);
  // An agent can keep working while the panel is only watching. The first real
  // input claims the observed agent's device and continues with the returned lease.
  const agentControl =
    !control &&
    controlStatus?.deviceId === selected &&
    controlStatus.busy &&
    controlStatus.heldBy &&
    controlStatus.heldBy.kind !== "controller"
      ? controlStatus
      : undefined;
  const inputLease = async () => {
    if (!controlLeaseRef.current && agentControl) await claimOnInput.current(agentControl);
    const lease = controlLeaseRef.current;
    if (
      !lease ||
      lease.deviceId !== selected ||
      !remainingUntil(lease.deadline) ||
      (controlLease && controlLease.leaseId !== lease.leaseId) ||
      !visibleRef.current ||
      selectedRef.current !== selected ||
      currentScope.current !== scope
    )
      throw new Error("DEVICE_CONTROL_LEASE_INVALID");
    return lease;
  };
  /** Whether input that waits for the connection still belongs to this device, lease and view. */
  const inputWanted = (leaseId: string) =>
    mounted.current &&
    visibleRef.current &&
    currentScope.current === scope &&
    selectedRef.current === selected &&
    controlLeaseRef.current?.leaseId === leaseId &&
    remainingUntil(controlLeaseRef.current.deadline) > 0;
  const action = (command: DeviceAction) => {
    const deviceId = selected;
    void execute(
      command.type,
      async (isCurrent) => {
        const lease = await inputLease();
        if (!isCurrent()) throw new Error("DEVICE_CONTROL_LEASE_INVALID");
        setInspection(undefined);
        setSelectedNode("");
        if (command.type === "fold" || command.type === "rotate") {
          // Live video keeps showing the real screen while it turns; only a still goes stale.
          if (!streaming) setFrameStale(true);
          setImageSize({ width: 0, height: 0 });
        }
        liveStream.expectFrame(selected);
        const output = await resendUnsentInput(
          () => api.action(selected, command, lease.leaseId),
          () => inputWanted(lease.leaseId),
        );
        // The video stream already shows the result; a still capture would only delay input.
        if (!isCurrent() || streaming) return { output, frame: undefined, error: undefined };
        if (live && capturePending.current) return { output, frame: undefined, error: undefined };
        await capturePending.current?.catch(() => {});
        if (!isCurrent()) return { output, frame: undefined, error: undefined };
        try {
          return { output, frame: await capture(selected), error: undefined };
        } catch (cause) {
          return {
            output,
            frame: undefined,
            error: String(cause),
          };
        }
      },
      (value) => {
        setOutput(value.output);
        const setting =
          command.type === "rotate"
            ? { rotate: command.orientation }
            : command.type === "appearance"
              ? { appearance: command.mode }
              : command.type === "textSize"
                ? { textSize: command.size }
                : undefined;
        if (setting)
          setAppliedSettings((current) => ({
            ...current,
            [deviceId]: { ...current[deviceId], ...setting },
          }));
        if (command.type === "openApp") setApp(command.app);
        else if (command.type === "home" && device?.platform === "ios")
          setApp("com.apple.springboard");
        if (value.frame) {
          setFrame(value.frame);
          setFrameStale(false);
        }
        if (value.error) {
          setFrameStale(true);
          setErrorOperation("capture");
          setError(value.error);
          setActionCompleted(true);
        }
      },
      true,
    );
  };
  // Screen gestures reach the device like a remote screen: they never put the panel in its busy
  // state, so the stage, device bar and following taps stay live while earlier input is sent.
  // Gestures run one after another in the order the user made them.
  const reportGestureFailure = (
    cause: unknown,
    operation: "press" | "swipe" | "type" | "key",
    deviceId: string,
    current: () => boolean,
  ) => {
    if (!current()) return;
    setErrorOperation(operation);
    if (isUnsentInput(cause)) undeliveredThrough.current = inputRevision.current;
    const message = presentRemoteError(cause, { explicit: true });
    // Screen mapping fails before dispatch. Only this rejection has a known input outcome.
    const screenFailure = message.split("DEVICE_SCREEN_SIZE_UNAVAILABLE:")[1];
    setError(screenFailure?.split(" The operation outcome is unknown")[0]?.trim() || message);
    if (/DEVICE_CONTROL_LEASE_INVALID/.test(String(cause))) {
      setControl(false);
      setControlLease(undefined);
      delete claimRequests.current[deviceId];
    }
    if (unavailableTransport(cause)) setConnectionUnavailable(true);
  };
  // Coalesce paused refreshes outside the input queue. Only the last input needs a frame.
  const refreshPausedStill = async (deviceId: string, current: () => boolean) => {
    const revision = inputRevision.current;
    const relevant = () => current() && visibleRef.current && revision === inputRevision.current;
    if (capturePending.current) await capturePending.current.catch(() => {});
    if (!relevant() || pending.current) return;
    try {
      const value = await capture(deviceId, true);
      if (!relevant()) return;
      setFrame(value);
      setFrameStale(false);
    } catch (cause) {
      if (!relevant()) return;
      setFrameStale(true);
      setErrorOperation("capture");
      setError(String(cause));
      setActionCompleted(true);
    }
  };
  // Queues input behind earlier gestures; releasing control waits for all of it.
  const enqueueInput = (run: (undelivered: boolean) => Promise<void>) => {
    const revision = ++inputRevision.current;
    queuedText.current = null;
    queuedGestures.current++;
    const next = inputQueue.current
      .then(() => run(revision <= undeliveredThrough.current))
      .finally(() => {
        queuedGestures.current--;
        if (!queuedGestures.current) refreshAfterInput.current?.();
      })
      .catch(() => {});
    inputQueue.current = next;
    pendingDone.current = Promise.all([pendingDone.current, next]).then(() => {});
  };
  const sendGesture = (
    command: Extract<DeviceAction, { type: "press" | "swipe" | "type" | "key" }>,
  ) => {
    const deviceId = selected;
    const requestScope = scope;
    const leaseId = controlLeaseRef.current?.leaseId;
    if (!leaseId && !agentControl) return;
    // Merge only unsent consecutive characters. Never cross a tap, editing key or lease.
    const tail = queuedText.current;
    if (
      command.type === "type" &&
      tail &&
      tail.deviceId === deviceId &&
      tail.scope === requestScope &&
      tail.leaseId === leaseId &&
      tail.command.text.length + command.text.length <= 4096 &&
      !(tail.command.text.endsWith("%") && command.text === "s")
    ) {
      tail.command.text += command.text;
      return;
    }
    // iOS input uses screen points; the Host maps these frame pixels to them.
    const input =
      (command.type === "press" || command.type === "swipe") &&
      device?.platform === "ios" &&
      screenSize.width &&
      screenSize.height
        ? { ...command, frame: { width: screenSize.width, height: screenSize.height } }
        : command;
    const refreshStill = !streaming && !live;
    const current = () =>
      mounted.current && currentScope.current === requestScope && selectedRef.current === deviceId;
    setInspection(undefined);
    setSelectedNode("");
    enqueueInput(async (undelivered) => {
      if (queuedText.current?.command === command) queuedText.current = null;
      if (undelivered || !current() || !visibleRef.current) return;
      try {
        const lease = await inputLease();
        if (!current() || (leaseId && lease.leaseId !== leaseId)) return;
        liveStream.expectFrame(deviceId);
        const output = await resendUnsentInput(
          () => api.action(deviceId, input, lease.leaseId),
          () => inputWanted(lease.leaseId),
        );
        if (!current()) return;
        setOutput(output);
        if (
          errorOperationRef.current === command.type ||
          errorOperationRef.current === "press" ||
          errorOperationRef.current === "swipe"
        )
          setError(undefined);
      } catch (cause) {
        reportGestureFailure(cause, command.type, deviceId, current);
        return;
      }
      if (refreshStill && queuedGestures.current === 1) void refreshPausedStill(deviceId, current);
    });
    if (command.type === "type")
      queuedText.current = { command, leaseId, deviceId, scope: requestScope };
  };
  reportSocketInputFailure.current = (deviceId, seq, code) => {
    const entry = recentSocketTouchSeqs.current.get(seq);
    const cause = new Error(code);
    const currentFor = (targetDeviceId: string) => () =>
      mounted.current && currentScope.current === scope && selectedRef.current === targetDeviceId;
    if (entry) {
      if (entry.session && !entry.session.closed) {
        entry.reported = true;
        entry.session.fail(cause, seq);
      } else if (!entry.reported) {
        entry.reported = true;
        reportGestureFailure(cause, "press", entry.deviceId, currentFor(entry.deviceId));
      }
      return;
    }
    if (selectedRef.current === deviceId) {
      reportGestureFailure(cause, "press", deviceId, currentFor(deviceId));
    }
  };
  // Live touch over the binary device media socket: sends down, move and up without awaiting a
  // reply, keeping only the newest move per animation frame on both Android and iOS.
  const startSocketLiveTouch = (start: TouchPoint, pointerId: number, initialLeaseId?: string) => {
    const transport = liveStream.mediaTouch();
    if (!transport || transport.deviceId !== selected) return false;
    const revision = inputRevision.current + 1;
    const deviceId = selected;
    const requestScope = scope;
    const current = () =>
      mounted.current && currentScope.current === requestScope && selectedRef.current === deviceId;
    let activeLeaseId = initialLeaseId;
    const hasValidLeaseSync = () => {
      const lease = controlLeaseRef.current;
      return (
        !!lease &&
        lease.deviceId === deviceId &&
        remainingUntil(lease.deadline) > 0 &&
        (!activeLeaseId || lease.leaseId === activeLeaseId) &&
        visibleRef.current &&
        current()
      );
    };
    const pendingSeqEntries: Array<{
      session?: SocketTouchSession;
      deviceId: string;
      reported: boolean;
    }> = [];
    const session = createSocketTouchSession({
      start,
      after: queuedGestures.current > 0 ? inputQueue.current : undefined,
      gate: () => {
        if (revision <= undeliveredThrough.current || !current() || !visibleRef.current)
          return false;
        if (hasValidLeaseSync()) {
          const lease = controlLeaseRef.current!;
          activeLeaseId = lease.leaseId;
          transport.sendLease(lease.leaseId);
          return true;
        }
        return inputLease().then(
          (lease) => {
            if (!current() || (activeLeaseId && lease.leaseId !== activeLeaseId)) return false;
            activeLeaseId = lease.leaseId;
            transport.sendLease(lease.leaseId);
            return true;
          },
          (cause) => {
            reportGestureFailure(cause, "press", deviceId, current);
            return false;
          },
        );
      },
      send: (phase, point) => {
        const seq = transport.sendTouch(phase, point.x, point.y);
        if (seq !== undefined) {
          const record: { session?: SocketTouchSession; deviceId: string; reported: boolean } = {
            session:
              liveTouch.current?.pointerId === pointerId
                ? (liveTouch.current.session as SocketTouchSession)
                : undefined,
            deviceId,
            reported: false,
          };
          if (!record.session) pendingSeqEntries.push(record);
          recentSocketTouchSeqs.current.set(seq, record);
          if (recentSocketTouchSeqs.current.size > 64) {
            const oldest = recentSocketTouchSeqs.current.keys().next().value;
            if (oldest !== undefined) recentSocketTouchSeqs.current.delete(oldest);
          }
        }
        return seq;
      },
      onFailure: (cause) => reportGestureFailure(cause, "press", deviceId, current),
    });
    for (const record of pendingSeqEntries) record.session = session;
    const entry = { session, pointerId, socket: true };
    liveTouch.current = entry;
    enqueueInput(async () => {
      const completed = await session.done;
      if (liveTouch.current === entry) liveTouch.current = null;
      if (!completed || !current()) return;
      if (errorOperationRef.current === "press" || errorOperationRef.current === "swipe")
        setError(undefined);
    });
    return true;
  };
  // A Host that speaks the touch protocol follows the pointer while it moves, so scrolls and
  // drags track the finger. A failed live touch is reported, never replayed as press or swipe.
  const startLiveTouch = (start: TouchPoint, pointerId: number, leaseId?: string) => {
    const touch = api.touch;
    if (!touch) return;
    // The revision `enqueueInput` gives this touch below.
    const revision = inputRevision.current + 1;
    const deviceId = selected;
    const requestScope = scope;
    const refreshStill = !streaming && !live;
    const current = () =>
      mounted.current && currentScope.current === requestScope && selectedRef.current === deviceId;
    const session = createTouchSession({
      start,
      after: inputQueue.current,
      gate: async () => {
        if (revision <= undeliveredThrough.current || !current() || !visibleRef.current)
          return false;
        try {
          const lease = await inputLease();
          if (!current() || (leaseId && lease.leaseId !== leaseId)) return false;
          leaseId = lease.leaseId;
          return true;
        } catch (cause) {
          reportGestureFailure(cause, "press", deviceId, current);
          return false;
        }
      },
      send: (phase, point) => {
        if (phase === "move" || phase === "up") liveStream.expectFrame(deviceId);
        const send = () => touch(deviceId, { phase, x: point.x, y: point.y }, leaseId!);
        // Only the start may wait for the connection; a touch in progress never resumes late.
        return phase === "down" ? resendUnsentInput(send, () => inputWanted(leaseId!)) : send();
      },
      onFailure: (cause) => reportGestureFailure(cause, "press", deviceId, current),
    });
    const entry = { session, pointerId, socket: false };
    liveTouch.current = entry;
    // The queue holds later input until this touch has ended on the Host.
    enqueueInput(async () => {
      const completed = await session.done;
      if (liveTouch.current === entry) liveTouch.current = null;
      if (!completed || !current()) return;
      if (errorOperationRef.current === "press" || errorOperationRef.current === "swipe")
        setError(undefined);
      if (refreshStill && queuedGestures.current === 1) void refreshPausedStill(deviceId, current);
    });
  };
  const device = devices.find((item) => item.id === selected);
  useWaitForDevice(
    visible &&
      !!status?.running &&
      devicesLoaded &&
      !busy &&
      (device ? device.physical && !device.booted : !devices.length),
    // A failed list has its own retry.
    visible && !!status?.running && discoveryPending && !listFailure && !loadingDevices && !busy,
    api.list,
    applyDevices,
    (cause) => {
      setDiscoveryUnavailable(true);
      setListFailure({ cause, disconnected: true });
    },
  );
  const ownershipSupported =
    status?.controlProtocol === 1 && !!api.claimControl && !!api.releaseControl;
  const controlReady = visible && !!status?.running && !!device?.booted && ownershipSupported;
  useEffect(() => {
    if (!controlLease) return;
    const expiryTimer = setTimeout(
      () => {
        if (
          controlLeaseRef.current?.leaseId === controlLease.leaseId &&
          remainingUntil(controlLeaseRef.current.deadline) > 0
        )
          return;
        setControl(false);
        setControlLease(undefined);
        setInspection(undefined);
        delete claimRequests.current[controlLease.deviceId];
      },
      Math.min(2_147_483_647, remainingUntil(controlLease.deadline)),
    );
    return () => clearTimeout(expiryTimer);
  }, [controlLease]);
  useEffect(() => {
    if (!controlLease || !api.releaseControl) return;
    return () => {
      const waitForInput = pendingDone.current;
      const waitForCapture = capturePending.current;
      void Promise.allSettled([waitForInput, waitForCapture])
        .then(() => api.releaseControl!(controlLease.deviceId, controlLease.leaseId))
        .catch(() => {});
    };
  }, [api, controlLease?.leaseId]);
  useEffect(() => {
    if (!visible || !controlLease || !api.renewControl) return;
    const lease = controlLease;
    let current = true,
      renewing = false;
    const renew = () => {
      if (document.hidden) return void (timer = setTimeout(renew, 1000));
      if (renewing) return;
      renewing = true;
      const sentAt = monotonicNow();
      void api.renewControl!(lease.deviceId, lease.leaseId)
        .then(
          (value) => {
            if (current) {
              const renewed = heldLease(value, sentAt);
              controlLeaseRef.current = renewed;
              setControlLease(renewed);
            }
          },
          (cause: unknown) => {
            if (!current) return;
            // A dropped connection does not end the lease; only its expiry does.
            if (isTransientTransportError(cause) && remainingUntil(lease.deadline))
              timer = setTimeout(renew, Math.min(5000, delay));
            else {
              setControl(false);
              setControlLease(undefined);
              setInspection(undefined);
              setDeviceNotice({
                text: presentRemoteError(cause, { explicit: true }) ?? String(cause),
                error: true,
              });
            }
          },
        )
        .finally(() => {
          renewing = false;
        })
        .catch(() => {});
    };
    const delay = Math.max(100, Math.min(60000, remainingUntil(lease.deadline) / 2));
    let timer = setTimeout(renew, delay);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [api, visible, controlLease?.leaseId, controlLease?.deadline]);
  // Release the lease when the selected target can no longer accept control.
  useEffect(() => {
    if (!controlReady) {
      if (controlLeaseRef.current) delete claimRequests.current[controlLeaseRef.current.deviceId];
      setControl(false);
      setControlStatus(undefined);
      setControlError(undefined);
      setControlLease(undefined);
      setInspection(undefined);
    }
  }, [controlReady]);
  // Claim only the active, booted target and reconcile ownership while it remains visible.
  useEffect(() => {
    const { claimControl, releaseControl, controlStatus: readControl } = api;
    if (!controlReady || !claimControl || !releaseControl) return;
    let current = true;
    let reading: symbol | undefined;
    let claimingRequest: string | undefined;
    // A rejected read is "unknown", not "not held": only a run of failures drops control.
    let failures = 0;
    const refresh = async (manual?: DeviceControlStatus) => {
      if (document.hidden || (!manual && (pending.current || reading))) return;
      if (manual && (manual.deviceId !== selected || controlLeaseRef.current || claimingRequest))
        return;
      // A manual handoff supersedes an outstanding background status read.
      const attempt = (reading = Symbol());
      const leaseAtRead = controlLeaseRef.current;
      try {
        const value = manual ?? (await readControl?.(selected));
        if (!current || reading !== attempt || controlLeaseRef.current !== leaseAtRead) return;
        failures = 0;
        setControlStatus(value);
        if (leaseAtRead) {
          if (!value || value.busy) {
            if (remainingUntil(leaseAtRead.deadline)) setControl(true);
            return;
          }
          setControl(false);
          setControlLease(undefined);
          setInspection(undefined);
          delete claimRequests.current[selected];
        }
        // A previous claim can have reached the Host even if its reply was lost.
        if (annotating || (value?.busy && !manual && !claimRequests.current[selected])) return;
        const requestId = (claimRequests.current[selected] ??= crypto.randomUUID());
        claimingRequest = requestId;
        try {
          const sentAt = monotonicNow();
          const granted = manual?.heldBy
            ? await claimControl(selected, requestId, manual.heldBy)
            : await claimControl(selected, requestId);
          const lease = heldLease(granted, sentAt);
          if (!current || selectedRef.current !== selected || !visibleRef.current) {
            await releaseControl(selected, lease.leaseId).catch(() => {});
            return;
          }
          controlLeaseRef.current = lease;
          setControlLease(lease);
          setControlStatus({ deviceId: selected, busy: true });
          setControlError(undefined);
          setControl(true);
        } catch (cause) {
          if (!current) return;
          if (manual) {
            if (/DEVICE_CONTROL_BUSY|DEVICE_CONTROL_LEASE_INVALID/.test(String(cause)))
              delete claimRequests.current[selected];
            throw cause;
          }
          if (/DEVICE_CONTROL_BUSY|DEVICE_CONTROL_LEASE_INVALID/.test(String(cause))) {
            delete claimRequests.current[selected];
            setControlStatus({ deviceId: selected, busy: true });
            setControlError(undefined);
          } else setControlError(presentRemoteError(cause));
        } finally {
          claimingRequest = undefined;
        }
      } catch (cause) {
        if (manual) throw cause;
        if (!current || reading !== attempt || ++failures < CONTROL_STATUS_MAX_FAILURES) return;
        setControl(false);
        setControlStatus(undefined);
      } finally {
        if (reading === attempt) reading = undefined;
      }
    };
    claimOnInput.current = refresh;
    const poll = () => void refresh().catch(() => {});
    poll();
    const timer = setInterval(poll, 10000);
    return () => {
      current = false;
      claimOnInput.current = async () => {};
      if (claimingRequest && claimRequests.current[selected] === claimingRequest)
        delete claimRequests.current[selected];
      clearInterval(timer);
    };
  }, [api, selected, controlReady, annotating]);
  const canViewDevice = !!device?.booted && !loadingDevices;
  const canControlDevice =
    canViewDevice &&
    controlReady &&
    (!!agentControl ||
      (control &&
        !!controlLease?.leaseId &&
        controlLease.deviceId === selected &&
        remainingUntil(controlLease.deadline) > 0)) &&
    !!status?.agentInstalled &&
    !connectionUnavailable &&
    !liveCaptureUnavailable &&
    !listFailure?.disconnected;
  const canView = canViewDevice && !busy;
  const canControl = canControlDevice && !busy;
  const unavailable = (name: DeviceOperation, enabled = true) =>
    !enabled || (busy && operation !== name);
  const windowsAndroid = status?.platform === "win32" && device?.platform === "android";
  const textError =
    windowsAndroid && text && (!/^[\x20-\x7e]+$/.test(text) || text.includes("%s"))
      ? t(
          "This device input supports printable ASCII only and cannot send %s. Enter this text on the device; your draft is kept.",
        )
      : undefined;
  const coordinatesValid =
    Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= 20000 && y <= 20000;
  const sdkAvailable = !!status?.platforms.some((item) => item.available);
  const refreshDevices = () => void execute("refresh", api.list, (value) => applyDevices(value));
  const refreshStatus = () => {
    deviceStatus.clearFailure();
    void execute("status", api.status, setStatus);
  };
  // Input can fail while video keeps playing, so only an answer on its request path ends the
  // error: the device's own screen when one is selected, as it can sit behind another computer.
  useClearRecoveredOutage(
    error,
    visible,
    () =>
      status?.running && selected
        ? (capturePending.current ?? capture(selected, true))
        : api.status().then(setStatus),
    () => setError((shown) => (shown === error ? undefined : shown)),
  );
  const shownError =
    error ??
    deviceStatus.visibleError ??
    discoveryFailure.visibleError ??
    captureFailure.visibleError;
  const shownErrorOperation = error
    ? errorOperation
    : deviceStatus.visibleError
      ? "status"
      : discoveryFailure.visibleError
        ? "refresh"
        : "capture";
  const discoveryError = shownErrorOperation === "status" || shownErrorOperation === "refresh";
  // A machine connection failure while loading devices is explained once by the central notice.
  const discoveryShownCentrally = useConnectionErrorShownCentrally(
    discoveryError ? shownError : undefined,
  );
  const draft = annotations[selected];
  const updateDraft = (change: (value: AnnotationDraft) => AnnotationDraft) =>
    setAnnotations((values) =>
      values[selected] ? { ...values, [selected]: change(values[selected]) } : values,
    );
  const changeDocument = (document: ImageAnnotationDocument) =>
    updateDraft((value) => ({
      ...value,
      undo: [...value.undo.slice(-49), value.document],
      document,
      redo: [],
    }));
  const beginAnnotation = () => {
    if (busy) return;
    const current = liveStream.snapshot() ?? frame;
    if (!current) return;
    setFrame(current);
    setLive(false);
    setAnnotations((values) =>
      values[selected]
        ? values
        : {
            ...values,
            [selected]: {
              frame: current,
              document: { marks: [] },
              undo: [],
              redo: [],
              comment: "",
            },
          },
    );
    setAnnotating(true);
    setSurface(undefined);
  };
  const openSurface = (name: NonNullable<typeof surface>, anchor: HTMLElement) => {
    setSurfaceAnchor(anchor);
    setSurface((current) => (current === name ? undefined : name));
  };
  const addImage = (intent?: "review") => {
    if (!device || !onAddImage) return;
    const reviewScreen = intent === "review" && !annotating;
    const currentDraft = reviewScreen ? undefined : draft;
    let still: DeviceFrame | undefined;
    try {
      still = reviewScreen ? (liveStream.picture ? liveStream.snapshot() : frame) : draft?.frame;
    } catch {
      still = undefined;
    }
    if (!still) {
      setDeviceNotice({ text: t("Could not read image."), error: true });
      return;
    }
    void execute(
      "addImage",
      async (isCurrent) => {
        const image = currentDraft?.document.marks.length
          ? await rasterizeImageAnnotations(still, currentDraft.document)
          : still;
        if (!isCurrent()) return;
        try {
          await onAddImage(
            device,
            { mime: image.mime, base64: image.base64, capturedAt: still.capturedAt },
            currentDraft?.comment ?? "",
            draft?.transferOperation,
            intent,
          );
          if (isCurrent())
            updateDraft((value) => ({
              ...value,
              transferOperation: undefined,
            }));
        } catch (cause) {
          if (
            isCurrent() &&
            (cause instanceof DeviceImageDraftDeliveryUncertainError ||
              cause instanceof DeviceImageDraftChangedError)
          )
            setAnnotations((values) => ({
              ...values,
              [selected]: {
                ...(values[selected] ?? {
                  frame: still,
                  document: { marks: [] },
                  undo: [],
                  redo: [],
                  comment: "",
                }),
                transferOperation: cause.operation,
              },
            }));
          else if (isCurrent() && cause instanceof DeviceImageDraftRejectedError)
            updateDraft((value) => ({
              ...value,
              transferOperation: undefined,
            }));
          throw cause;
        }
      },
      () => {
        setSurface(undefined);
        setDeviceNotice({ text: t("Image added to draft."), error: false });
      },
    );
  };
  const controlEnabled = canControl && !annotating;
  useEffect(() => {
    if (!inspection) return;
    const timer = setTimeout(() => {
      setInspection(undefined);
      setHoveredNode("");
      setSelectedNode("");
      setDeviceNotice({
        text: t("Accessibility snapshot expired. Refresh inspection before selecting a node."),
        error: false,
      });
    }, 30000);
    return () => clearTimeout(timer);
  }, [inspection]);
  const inspectDevice = () => {
    if (!api.inspect || (!controlLease?.leaseId && !agentControl)) return;
    setLive(false);
    setInspection(undefined);
    setSelectedNode("");
    setHoveredNode("");
    void execute(
      "inspect",
      async () => api.inspect!(selected, (await inputLease()).leaseId),
      (value) => {
        setFrame(value.frame);
        setImageSize({ width: 0, height: 0 });
        setFrameStale(false);
        setInspection(value);
        setSelectedNode("");
        setHoveredNode("");
        setSurface("inspector");
      },
    );
  };
  const highlightedNode = inspection?.nodes.find(
    (value) => value.id === (hoveredNode || selectedNode),
  );
  const previewInspection =
    !!inspection &&
    inspection.coordinateSpace === "pixels" &&
    !!inspection.viewport &&
    frame === inspection.frame &&
    imageSize.width === inspection.viewport.width &&
    imageSize.height === inspection.viewport.height &&
    !annotating &&
    !frameStale;
  const pointNode = (image: HTMLImageElement, clientX: number, clientY: number) => {
    const bounds = image.getBoundingClientRect();
    if (
      !previewInspection ||
      !bounds.width ||
      !bounds.height ||
      !image.naturalWidth ||
      !image.naturalHeight
    )
      return undefined;
    return hitTestDeviceNodes(
      inspection!.nodes,
      ((clientX - bounds.left) * image.naturalWidth) / bounds.width,
      ((clientY - bounds.top) * image.naturalHeight) / bounds.height,
    );
  };
  const directionalSwipe = (direction: "up" | "down" | "left" | "right") => {
    if (!screenSize.width || !screenSize.height) return;
    const width = screenSize.width - 1,
      height = screenSize.height - 1;
    const starts = {
      up: [0.5, 0.75, 0.5, 0.25],
      down: [0.5, 0.25, 0.5, 0.75],
      left: [0.75, 0.5, 0.25, 0.5],
      right: [0.25, 0.5, 0.75, 0.5],
    } as const;
    const [x, y, endX, endY] = starts[direction];
    sendGesture({
      type: "swipe",
      x: Math.round(x * width),
      y: Math.round(y * height),
      endX: Math.round(endX * width),
      endY: Math.round(endY * height),
    });
  };
  const explicitCaptureFailed = !!error && errorOperation === "capture";
  const captureFailed = explicitCaptureFailed || !!liveCaptureCause;
  const [touchHost, setTouchHost] = useState<DevicePanelApi>();
  const probeTouch =
    visible &&
    status?.running &&
    status.touchProtocol !== 1 &&
    status.platforms.some((entry) => entry.platform === "android" && entry.available);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- probes the Host for optional touch support, independent of inventory and first-frame reads
  useEffect(() => {
    let current = true;
    setTouchHost(undefined);
    if (probeTouch && api.touchAvailable) {
      void api.touchAvailable().then(
        (available) => {
          if (current && available) setTouchHost(api);
        },
        () => {},
      );
    }
    return () => {
      current = false;
    };
  }, [api, probeTouch, deviceStatus.reload]);
  const liveTouchSupported =
    !!api.touch && (status?.touchProtocol === 1 || (probeTouch && touchHost === api));
  const probeFrameInput = visible && !!status?.running && device?.platform === "ios";
  const [frameInputHost, setFrameInputHost] = useState<DevicePanelApi>();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- probes whether the Host maps frame pixels to iOS points before iOS screens take pointer input
  useEffect(() => {
    let current = true;
    setFrameInputHost(undefined);
    if (probeFrameInput && api.frameInputAvailable) {
      void api.frameInputAvailable().then(
        (available) => {
          if (current && available) setFrameInputHost(api);
        },
        () => {},
      );
    }
    return () => {
      current = false;
    };
  }, [api, probeFrameInput, deviceStatus.reload]);
  // Android takes device pixels directly; iOS accepts pointer input over the media socket or when
  // the Host maps frame pixels to points.
  const pointerInput =
    device?.platform === "android" ||
    (device?.platform === "ios" && (liveStream.socketTouchReady || frameInputHost === api));
  const hasInspection = !!inspection;
  // A live touch belongs to one target, lease and fresh, controllable screen. Leaving any of them
  // (switch, hide, permission or lease loss, stale frame, annotation, inspection, resize) or
  // unmounting ends it with a cancel; the cancel still goes out under the touch's own lease.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Release the live pointer when its view or lease changes.
  useEffect(
    () => () => liveTouch.current?.session.end("cancel"),
    [
      api,
      selected,
      visible,
      controlEnabled,
      captureFailed,
      frameStale,
      hasInspection,
      liveTouchSupported,
      liveStream.socketTouchReady,
      screenSize.width,
      screenSize.height,
    ],
  );
  const bootDevice = () =>
    void execute(
      "boot",
      () => api.boot(selected),
      (value) => {
        setSelected(value.id);
        setLive(value.booted && autoLive);
        setDevices((items) => items.map((item) => (item.id === selected ? value : item)));
      },
    );
  const refreshFrame = () =>
    void execute(
      "capture",
      () => capture(selected),
      (value) => {
        setFrame(value);
        setFrameStale(false);
        setInspection(undefined);
        setSelectedNode("");
        setActionCompleted(false);
      },
    );
  const shownFrame = annotating ? draft?.frame : frame;
  const markedFrameUrl = useImageObjectUrl(annotating ? draft?.frame : undefined);
  // Saving waits on the native Save dialog, so it never holds the panel's device operation.
  const [savingScreenshot, setSavingScreenshot] = useState(false);
  const saveScreenshot = async () => {
    const still = (!annotating ? liveStream.snapshot() : undefined) ?? shownFrame;
    if (!still || !device || savingScreenshot) return;
    setSavingScreenshot(true);
    try {
      const saved = await saveFileCopy({
        name: screenshotName(device.name, still.capturedAt),
        data: await framePng(still),
      });
      if (saved && mounted.current) setDeviceNotice({ text: t("Screenshot saved."), error: false });
    } catch (cause) {
      if (mounted.current)
        setDeviceNotice({ text: presentRemoteError(cause) ?? String(cause), error: true });
    } finally {
      if (mounted.current) setSavingScreenshot(false);
    }
  };
  const toolbarReason =
    connectionUnavailable ||
    (liveCaptureUnavailable && captureFailure.visibleError) ||
    (listFailure?.disconnected &&
      (discoveryFailure.visibleError || (error && errorOperation === "refresh")))
      ? t("The device connection is unavailable. Refresh devices to reconnect.")
      : undefined;
  const occupied =
    controlReady &&
    !control &&
    !annotating &&
    !agentControl &&
    controlStatus?.busy &&
    controlStatus.deviceId === selected
      ? controlStatus
      : undefined;
  const controlReason =
    toolbarReason ??
    (annotating
      ? t("Finish marking to use control and capture.")
      : !ownershipSupported
        ? t(
            "This Host does not support device control ownership. Update the Host to control this device.",
          )
        : !status?.agentInstalled
          ? t("Set up device control")
          : !control
            ? (controlError ?? (controlStatus?.busy ? undefined : t("Connecting…")))
            : undefined);
  const inputReason = busy ? t("Wait for the current device operation to finish") : controlReason;
  const setupReasons = status && setupActionReasons(status, sdkAvailable);
  const surfaceTitle = surface
    ? t(
        {
          menu: "Device options",
          app: "Open app",
          text: "Type text",
          coordinates: "Press by coordinates",
          note: "Annotation note",
          setup: "Setup and access",
          output: "Last action output",
          inspector: "Device accessibility inspector",
        }[surface],
      )
    : "";
  // A completed action explains its own unreadable screen, so the failure is not shown twice.
  const actionScreenError = actionCompleted && shownErrorOperation === "capture";
  const problem = shownError ? deviceProblem(shownError) : undefined;
  const errorBanner = shownError && !discoveryShownCentrally && status && !actionScreenError && (
    <div className="device-panel-error">
      <ErrorNotice
        variant="banner"
        detail={shownError}
        title={
          problem?.title ??
          (discoveryError
            ? t("Could not load devices")
            : shownErrorOperation === "capture"
              ? t("Device screen unavailable")
              : t("Device action failed"))
        }
        message={problem?.message}
      />
    </div>
  );
  // In the header before a device is chosen, then at the end of the screen's control rail.
  const optionsButton = (side: "bottom" | "left") => (
    <Button
      variant="ghost"
      iconOnly
      label={t("Device options")}
      tooltipSide={side}
      aria-haspopup="dialog"
      aria-expanded={surface === "menu"}
      onClick={(event) => openSurface("menu", event.currentTarget)}
    >
      <MoreHorizontal className="icon-sm" aria-hidden />
    </Button>
  );
  return (
    <section
      className="host-tool-panel device-panel bycoda-arc"
      aria-label={t("Devices")}
      aria-busy={busy || loadingDevices || discoveryFailure.pending}
    >
      {!status?.running && errorBanner}
      {!status && !shownError && operation !== "status" && (
        <LoadingText size="caption" leading="inherit" inset="panel">
          {t("Checking device support…")}
        </LoadingText>
      )}
      {!status && ((shownError && !discoveryShownCentrally) || operation === "status") && (
        <FailureState
          context="panel"
          illustration="unreachable"
          title={
            problem?.title ??
            (discoveryError || operation === "status"
              ? t("Could not load devices")
              : t("Device action failed"))
          }
          description={
            hostLabel
              ? t("The device service on {p0} did not respond.", { p0: hostLabel })
              : t("The device service did not respond.")
          }
          error={discoveryShownCentrally ? "" : (shownError ?? "")}
          retrying={operation === "status"}
          onRetry={unavailable("status") ? undefined : refreshStatus}
        />
      )}
      {status && !status.running && (
        <DeviceConnectState
          installed={status.installed}
          toolsMissing={!sdkAvailable}
          checking={operation === "status"}
          onCheckAgain={refreshStatus}
          connecting={operation === "connect"}
          connectDisabled={unavailable("connect", sdkAvailable)}
          setupOpen={surface === "setup"}
          onSetup={(anchor) => openSurface("setup", anchor)}
          onConnect={() =>
            void execute(
              "connect",
              async (isCurrent) => {
                if (!status.installed) await api.setup(false);
                return isCurrent() ? api.start() : status;
              },
              setStatus,
            )
          }
        />
      )}
      {status?.running && (
        <>
          {!device && (
            <DeviceBar
              devices={devices}
              selected={selected}
              hostLabel={hostLabel}
              disabled={busy || loadingDevices}
              loading={loadingDevices || discoveryFailure.pending}
              discoveryFailed={discoveryUnavailable}
              refreshing={operation === "refresh" || loadingDevices}
              refreshDisabled={unavailable("refresh", !loadingDevices)}
              onSelect={selectDevice}
              onRefresh={refreshDevices}
            >
              {optionsButton("bottom")}
            </DeviceBar>
          )}
          <div
            {...surfaceAttributes({ variant: "canvas" }, "device-panel-stage")}
            data-rail={device ? true : undefined}
            data-device-frame={(device && deviceFrame) || undefined}
          >
            {/* Overlays the stage edge so press/swipe feedback never shifts the screen. */}
            {operation === "press" || operation === "swipe" ? (
              <Progress
                compact
                tone="neutral"
                className="device-panel-progress"
                aria-label={t("Working on the host…")}
              />
            ) : null}
            <div
              {...surfaceAttributes(
                {
                  variant: "floating",
                  frame: "pane",
                  edge: "all",
                  radius: "popup",
                  elevation: "floating",
                },
                "device-panel-overlay",
              )}
            >
              {errorBanner}
              <DeviceNotices
                actionCompleted={!!actionCompleted}
                actionError={actionScreenError ? shownError : undefined}
                refreshFrame={{
                  pending: operation === "capture",
                  disabled: unavailable("capture", canViewDevice && !annotating),
                  onClick: refreshFrame,
                }}
                setupControl={
                  control && !status.agentInstalled
                    ? {
                        pending: operation === "setupControl",
                        disabled: unavailable("setupControl", sdkAvailable),
                        disabledReason: setupReasons?.setup,
                        onClick: () =>
                          void execute("setupControl", () => api.setup(true), setStatus),
                      }
                    : undefined
                }
                notice={
                  deviceNotice && {
                    error: deviceNotice.error,
                    display: deviceProblem(deviceNotice.text)?.title ?? deviceNotice.text,
                    onDismiss: () => setDeviceNotice(undefined),
                  }
                }
              />
            </div>
            <div className="device-panel-viewport">
              <div
                className="device-panel-canvas [width:var(--layout-width)] [height:var(--layout-height)]"
                style={
                  {
                    "--layout-width": `${zoom * 100}%`,
                    "--layout-height": `${zoom * 100}%`,
                  } as CSSProperties
                }
              >
                {annotating && draft ? (
                  markedFrameUrl && (
                    <ImageAnnotationCanvas
                      src={markedFrameUrl}
                      alt={t("Current device screen")}
                      document={draft.document}
                      onChange={changeDocument}
                      tool={annotationTool}
                      disabled={busy}
                      className="device-panel-annotation"
                    />
                  )
                ) : frame || streaming ? (
                  <Button
                    variant="ghost"
                    motion="none"
                    layout="media"
                    className="device-panel-preview-control"
                    data-device-screen
                    style={
                      screenSize.height
                        ? ({
                            "--device-aspect":
                              liveStream.picture?.aspect ?? screenSize.width / screenSize.height,
                          } as CSSProperties)
                        : undefined
                    }
                    data-device-interactive={
                      controlEnabled && !frameStale && !captureFailed && pointerInput
                        ? true
                        : undefined
                    }
                    aria-disabled={
                      (!controlEnabled || frameStale || captureFailed) && !previewInspection
                    }
                    label={
                      inspection
                        ? t(
                            "Native accessibility snapshot. Point at the preview to inspect. Select a node, then press it explicitly.",
                          )
                        : t(
                            "Device screen. Use arrow keys to swipe; use coordinate controls to press.",
                          )
                    }
                    onClick={(event) => {
                      if (
                        event.detail === 0 &&
                        controlEnabled &&
                        !frameStale &&
                        !captureFailed &&
                        !inspection &&
                        pointerInput &&
                        screenSize.width &&
                        screenSize.height
                      )
                        sendGesture({
                          type: "press",
                          x: Math.round(screenSize.width / 2),
                          y: Math.round(screenSize.height / 2),
                        });
                    }}
                    onBlur={() => {
                      typingTarget.current = null;
                    }}
                    onKeyDown={(event) => {
                      if (inspection) {
                        if (event.key === "Escape") {
                          event.preventDefault();
                          setInspection(undefined);
                          setHoveredNode("");
                          setSelectedNode("");
                          setSurface(undefined);
                        }
                        return;
                      }
                      if (!controlEnabled || !pointerInput || captureFailed || frameStale) return;
                      if (
                        event.nativeEvent.isComposing ||
                        event.metaKey ||
                        ((event.ctrlKey || event.altKey) && !event.getModifierState("AltGraph"))
                      )
                        return;
                      const typing = typingTarget.current === event.currentTarget;
                      if (event.key.length === 1 && (typing || event.key !== " ")) {
                        event.preventDefault();
                        event.stopPropagation();
                        typingTarget.current = event.currentTarget;
                        sendGesture({ type: "type", text: event.key });
                        return;
                      }
                      if (
                        typing &&
                        (event.key === "Enter" ||
                          (event.key === "Backspace" && device?.platform === "android"))
                      ) {
                        event.preventDefault();
                        event.stopPropagation();
                        sendGesture({
                          type: "key",
                          key: event.key === "Enter" ? "enter" : "backspace",
                        });
                        return;
                      }
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        if (!screenSize.width || !screenSize.height) return;
                        sendGesture({
                          type: "press",
                          x: Math.round(screenSize.width / 2),
                          y: Math.round(screenSize.height / 2),
                        });
                        return;
                      }
                      const directions = {
                        ArrowUp: "up",
                        ArrowDown: "down",
                        ArrowLeft: "left",
                        ArrowRight: "right",
                      } as const;
                      const direction = directions[event.key as keyof typeof directions];
                      if (direction) {
                        event.preventDefault();
                        directionalSwipe(direction);
                      }
                    }}
                    onPointerDown={(event) => {
                      if (inspection) {
                        gesture.current = null;
                        liveTouch.current?.session.end("cancel");
                        const image = event.currentTarget.querySelector("img");
                        if (event.button === 0 && image) {
                          const target = pointNode(image, event.clientX, event.clientY);
                          setSelectedNode(target?.id ?? "");
                          setHoveredNode("");
                          setSurface("inspector");
                        }
                        return;
                      }
                      if (
                        !controlEnabled ||
                        !pointerInput ||
                        event.button !== 0 ||
                        captureFailed ||
                        frameStale
                      )
                        return;
                      const target = event.currentTarget;
                      const bounds = target.getBoundingClientRect();
                      if (
                        !bounds.width ||
                        !bounds.height ||
                        !screenSize.width ||
                        !screenSize.height
                      )
                        return;
                      // One touch at a time; a second pointer never disturbs it.
                      if (liveTouch.current && !liveTouch.current.session.closed) return;
                      target.focus({ preventScroll: true });
                      typingTarget.current = target;
                      target.setPointerCapture(event.pointerId);
                      if (
                        liveStream.socketTouchReady &&
                        (device?.platform === "android" || device?.platform === "ios") &&
                        (controlLease?.leaseId || agentControl)
                      ) {
                        gesture.current = null;
                        if (
                          startSocketLiveTouch(
                            touchPoint(event, bounds),
                            event.pointerId,
                            controlLease?.leaseId,
                          )
                        )
                          return;
                      }
                      if (
                        liveTouchSupported &&
                        device?.platform === "android" &&
                        (controlLease?.leaseId || agentControl)
                      ) {
                        gesture.current = null;
                        startLiveTouch(
                          touchPoint(event, bounds),
                          event.pointerId,
                          controlLease?.leaseId,
                        );
                        return;
                      }
                      gesture.current = {
                        x: Math.round(
                          ((event.clientX - bounds.left) * screenSize.width) / bounds.width,
                        ),
                        y: Math.round(
                          ((event.clientY - bounds.top) * screenSize.height) / bounds.height,
                        ),
                        clientX: event.clientX,
                        clientY: event.clientY,
                        pointerId: event.pointerId,
                        deviceId: selected,
                        leaseId: controlLease?.leaseId,
                        width: screenSize.width,
                        height: screenSize.height,
                      };
                    }}
                    onPointerUp={(event) => {
                      if (inspection) {
                        gesture.current = null;
                        liveTouch.current?.session.end("cancel");
                        return;
                      }
                      const touching = liveTouch.current;
                      if (
                        touching &&
                        !touching.session.closed &&
                        touching.pointerId === event.pointerId
                      ) {
                        // The live touch owns this gesture; it never falls back to press or swipe.
                        const bounds = event.currentTarget.getBoundingClientRect();
                        if (
                          !controlEnabled ||
                          captureFailed ||
                          frameStale ||
                          !bounds.width ||
                          !bounds.height
                        )
                          touching.session.end("cancel");
                        else touching.session.end("up", touchPoint(event, bounds));
                        return;
                      }
                      const start = gesture.current;
                      gesture.current = null;
                      if (
                        !start ||
                        start.pointerId !== event.pointerId ||
                        start.deviceId !== selected ||
                        start.leaseId !== controlLease?.leaseId ||
                        start.width !== screenSize.width ||
                        start.height !== screenSize.height ||
                        !controlEnabled ||
                        captureFailed ||
                        frameStale
                      )
                        return;
                      const bounds = event.currentTarget.getBoundingClientRect();
                      if (
                        !bounds.width ||
                        !bounds.height ||
                        !screenSize.width ||
                        !screenSize.height
                      )
                        return;
                      const x = Math.max(
                        0,
                        Math.min(
                          screenSize.width - 1,
                          Math.round(
                            ((event.clientX - bounds.left) * screenSize.width) / bounds.width,
                          ),
                        ),
                      );
                      const y = Math.max(
                        0,
                        Math.min(
                          screenSize.height - 1,
                          Math.round(
                            ((event.clientY - bounds.top) * screenSize.height) / bounds.height,
                          ),
                        ),
                      );
                      if (
                        Math.hypot(event.clientX - start.clientX, event.clientY - start.clientY) < 6
                      )
                        sendGesture({ type: "press", x: start.x, y: start.y });
                      else
                        sendGesture({
                          type: "swipe",
                          x: start.x,
                          y: start.y,
                          endX: x,
                          endY: y,
                        });
                    }}
                    onPointerCancel={(event) => {
                      gesture.current = null;
                      if (liveTouch.current?.pointerId === event.pointerId)
                        liveTouch.current.session.end("cancel");
                    }}
                    onLostPointerCapture={(event) => {
                      gesture.current = null;
                      // After a normal pointerup the touch has already ended, so this is a no-op.
                      if (liveTouch.current?.pointerId === event.pointerId)
                        liveTouch.current.session.end("cancel");
                    }}
                    onPointerMove={(event) => {
                      if (liveTouch.current?.pointerId === event.pointerId) {
                        const bounds = event.currentTarget.getBoundingClientRect();
                        if (bounds.width && bounds.height)
                          liveTouch.current.session.move(touchPoint(event, bounds));
                        return;
                      }
                      if (!previewInspection) return;
                      const image = event.currentTarget.querySelector("img");
                      if (image)
                        setHoveredNode(pointNode(image, event.clientX, event.clientY)?.id ?? "");
                    }}
                    onPointerLeave={() => setHoveredNode("")}
                  >
                    {streaming && !inspection ? (
                      <canvas
                        ref={liveStream.canvasRef}
                        className="device-panel-live"
                        role="img"
                        aria-label={t("Current device screen")}
                      />
                    ) : frame ? (
                      <DeviceFrameImage
                        key={inspection?.inspectionId ?? "device-live-frame"}
                        alt={t("Current device screen")}
                        className={
                          controlEnabled && !frameStale && !captureFailed && pointerInput
                            ? "host-frame-interactive"
                            : undefined
                        }
                        frame={frame}
                        draggable={false}
                        onLoad={(event) => {
                          const image = event.currentTarget;
                          // Scaled viewer frames still take input in device pixels.
                          const width = frame.sourceWidth || image.naturalWidth;
                          const height = frame.sourceHeight || image.naturalHeight;
                          setImageSize((current) =>
                            current.width === width && current.height === height
                              ? current
                              : { width, height },
                          );
                        }}
                      />
                    ) : null}
                  </Button>
                ) : (
                  <DeviceWaitingState
                    devices={devices}
                    device={device}
                    selected={selected}
                    loadingDevices={loadingDevices || discoveryFailure.pending}
                    error={!!shownError}
                    problem={
                      deviceProblems[selected] ? deviceProblem(deviceProblems[selected]) : undefined
                    }
                    live={live}
                    facts={(item) =>
                      `${platformVersionLabel(item)}, ${kindLabel(item)}, ${stateLabel(item)}`
                    }
                    booting={operation === "boot"}
                    bootDisabled={unavailable("boot", !device?.physical)}
                    refreshing={operation === "refresh"}
                    refreshDisabled={unavailable("refresh", !loadingDevices)}
                    onBoot={bootDevice}
                    onRefresh={refreshDevices}
                    onSetup={(anchor) => openSurface("setup", anchor)}
                    onSelect={(id, booted) => selectDevice(id, booted)}
                  />
                )}
                {highlightedNode && frame && previewInspection && imageSize.width > 0 && (
                  <div className="device-panel-node-layer" aria-hidden>
                    <svg
                      viewBox={`0 0 ${imageSize.width} ${imageSize.height}`}
                      preserveAspectRatio="xMidYMid meet"
                    >
                      <rect
                        x={highlightedNode.bounds.x}
                        y={highlightedNode.bounds.y}
                        width={highlightedNode.bounds.width}
                        height={highlightedNode.bounds.height}
                      />
                    </svg>
                    <Text
                      truncate
                      size="caption"
                      tone="info"
                      leading="inherit"
                      {...surfaceAttributes(
                        { radius: "popup", variant: "card" },
                        "device-panel-node-caption",
                      )}
                    >
                      {highlightedNode.label || highlightedNode.role}
                    </Text>
                  </div>
                )}
              </div>
            </div>
            {device && (
              <DeviceRail
                key={device.id}
                picker={
                  <DevicePicker
                    devices={devices}
                    selected={selected}
                    hostLabel={hostLabel}
                    disabled={busy || loadingDevices}
                    onSelect={selectDevice}
                    rail={{
                      refreshing: operation === "refresh" || loadingDevices,
                      refreshDisabled: unavailable("refresh", !loadingDevices),
                      onRefresh: refreshDevices,
                    }}
                  />
                }
                platform={device.platform}
                operation={operation}
                controlUnavailable={(name) => unavailable(name, canControlDevice && !annotating)}
                controlReason={controlReason}
                applied={appliedSettings[device.id] ?? {}}
                onAction={action}
                textInput={{
                  disabled: !controlEnabled,
                  disabledReason: controlReason,
                  expanded: surface === "text",
                  onClick: (anchor) => openSurface("text", anchor),
                }}
                openApp={{
                  disabled: !controlEnabled,
                  disabledReason: controlReason,
                  expanded: surface === "app",
                  onClick: (anchor) => openSurface("app", anchor),
                }}
                inspect={{
                  details:
                    inspection && surface === "inspector"
                      ? t("Exit inspection and return to the device screen.")
                      : inspection
                        ? t(
                            "Native accessibility snapshot. Point at the preview to inspect. Select a node, then press it explicitly.",
                          )
                        : t(
                            "Pause live view and inspect an accessibility snapshot. Selecting a node does not press it.",
                          ),
                  selected: !!inspection,
                  loading: operation === "inspect",
                  disabled: !controlEnabled || !api.inspect,
                  disabledReason: !api.inspect
                    ? t("This Host does not support device inspection.")
                    : controlReason,
                  onClick: (anchor) => {
                    setSurfaceAnchor(anchor);
                    if (inspection && surface !== "inspector") setSurface("inspector");
                    else if (inspection) {
                      setInspection(undefined);
                      setSelectedNode("");
                      setHoveredNode("");
                      setSurface(undefined);
                    } else inspectDevice();
                  },
                }}
                mark={{
                  pressed: annotating,
                  disabled: (!frame && !streaming) || busy,
                  disabledReason:
                    !frame && !streaming
                      ? t("Marking needs a captured frame.")
                      : t("Wait for the current operation to finish"),
                  onClick: beginAnnotation,
                }}
                addMarked={
                  annotating && draft && onAddImage
                    ? {
                        loading: operation === "addImage",
                        disabled: unavailable("addImage"),
                        disabledReason: t("Wait for the current device operation to finish"),
                        onClick: () => addImage(),
                      }
                    : undefined
                }
                review={
                  onAddImage && (shownFrame || liveStream.picture)
                    ? {
                        loading: operation === "addImage",
                        disabled: unavailable("addImage"),
                        disabledReason: t("Wait for the current operation to finish"),
                        onClick: () => addImage("review"),
                      }
                    : undefined
                }
                capture={{
                  loading: operation === "capture",
                  disabled: unavailable("capture", canViewDevice && !annotating),
                  disabledReason: annotating
                    ? t("Finish marking to use control and capture.")
                    : undefined,
                  onClick: refreshFrame,
                }}
                screenshot={{
                  loading: savingScreenshot,
                  disabled: (!shownFrame && !streaming) || savingScreenshot,
                  disabledReason:
                    !shownFrame && !streaming ? t("No screen to save yet.") : undefined,
                  onClick: () => void saveScreenshot(),
                }}
                live={{
                  on: live,
                  disabled: !canView,
                  disabledReason: busy ? t("Wait for the current operation to finish") : undefined,
                  onClick: () => {
                    // Pausing keeps the picture that was on screen, not an older still.
                    const still = liveStream.snapshot();
                    if (still) setFrame(still);
                    setAnnotating(false);
                    setLive(!live);
                  },
                }}
                more={optionsButton("left")}
                frame={deviceFrame}
                zoom={zoom}
                onFrame={changeDeviceFrame}
                onZoom={setZoom}
              />
            )}
            <DeviceFrameState
              frame={frame}
              live={live}
              streaming={streaming}
              visible={visible}
              annotating={annotating}
              frameStale={frameStale && !captureFailure.pending}
              captureFailed={explicitCaptureFailed || !!captureFailure.visibleError}
              reason={
                toolbarReason ||
                (!control && controlError) ||
                (occupied ? t("Device control held by another controller") : undefined)
              }
            />
            {annotating && draft && (
              <div
                {...surfaceAttributes(
                  {
                    variant: "floating",
                    frame: "pane",
                    edge: "all",
                    radius: "pill",
                    elevation: "floating",
                  },
                  "device-panel-mark-tools",
                )}
              >
                <ImageAnnotationToolbar
                  tone="surface"
                  tool={annotationTool}
                  onToolChange={setAnnotationTool}
                  disabled={busy}
                  canUndo={draft.undo.length > 0}
                  onUndo={() =>
                    updateDraft((value) => ({
                      ...value,
                      document: value.undo[value.undo.length - 1],
                      undo: value.undo.slice(0, -1),
                      redo: [...value.redo, value.document],
                    }))
                  }
                  labels={{
                    toolbar: t("Image annotation tools"),
                    box: t("Draw rectangle"),
                    arrow: t("Draw arrow"),
                    pen: t("Draw freehand"),
                    pin: t("Add numbered pin"),
                    undo: t("Undo annotation"),
                  }}
                >
                  <MediaToolbarButton
                    tone="surface"
                    label={t("Redo annotation")}
                    disabled={busy || !draft.redo.length}
                    onClick={() =>
                      updateDraft((value) => ({
                        ...value,
                        document: value.redo[value.redo.length - 1],
                        redo: value.redo.slice(0, -1),
                        undo: [...value.undo, value.document],
                      }))
                    }
                  >
                    <RotateCcw className="icon-sm device-panel-redo" aria-hidden />
                  </MediaToolbarButton>
                  <MediaToolbarButton
                    tone="surface"
                    label={t("Annotation note")}
                    disabled={busy}
                    aria-haspopup="dialog"
                    aria-expanded={surface === "note"}
                    onClick={(event) => openSurface("note", event.currentTarget)}
                  >
                    <MessageSquarePlus className="icon-sm" aria-hidden />
                  </MediaToolbarButton>
                  <MediaToolbarButton
                    tone="surface"
                    label={t("Finish marking")}
                    disabled={busy}
                    onClick={() => setAnnotating(false)}
                  >
                    <Check className="icon-sm" aria-hidden />
                  </MediaToolbarButton>
                </ImageAnnotationToolbar>
              </div>
            )}
          </div>
        </>
      )}
      {visible && surface && (
        <Popover
          anchor={surfaceAnchor}
          side={surfaceAnchor?.closest(".device-panel-rail") ? "left" : "top"}
          align="end"
          width={360}
          solid
          autoFocus
          initialFocus={
            surface === "text"
              ? "textarea"
              : surface === "app" || surface === "inspector"
                ? "input"
                : undefined
          }
          ignore={surface === "inspector" ? ".device-panel-canvas" : undefined}
          onDismiss={(reason) => {
            setSurface(undefined);
            if (surface === "inspector" && reason === "escape") {
              setInspection(undefined);
              setSelectedNode("");
              setHoveredNode("");
            }
          }}
          variant="panel"
          className="device-panel-popover bycoda-arc"
          kind="dialog"
          aria-label={surfaceTitle}
        >
          <PanelHeader
            title={surfaceTitle}
            closeLabel={t("Close")}
            onClose={() => {
              setSurface(undefined);
              if (surface === "inspector") {
                setInspection(undefined);
                setSelectedNode("");
                setHoveredNode("");
              }
            }}
          />
          {surface === "menu" && (
            <DeviceOptionsMenu
              fold={
                device?.supportsFold && device.platform === "ios" && !device.physical
                  ? {
                      loading: operation === "fold",
                      disabled: !canControl || annotating,
                      disabledReason: controlReason,
                      onFold: (posture) => action({ type: "fold", posture }),
                    }
                  : undefined
              }
              coordinates={{
                disabled: !canControlDevice || annotating,
                disabledReason: controlReason,
                onClick: () => setSurface("coordinates"),
              }}
              addDevice={
                onAddDevice && {
                  loading: operation === "add",
                  disabled: unavailable("add", !loadingDevices && !!device),
                  onClick: () => {
                    if (!device) return;
                    setDeviceNotice(undefined);
                    void execute(
                      "add",
                      () => onAddDevice(device),
                      () => setDeviceNotice({ text: t("Device added to draft."), error: false }),
                    );
                  },
                }
              }
              output={output ? () => setSurface("output") : undefined}
              onSetup={() => setSurface("setup")}
            />
          )}
          {surface === "app" && (
            <div className="device-panel-command">
              <TextField
                label={t("App name or bundle ID")}
                disabled={!controlEnabled}
                value={app}
                maxLength={256}
                onChange={(event) => setApp(event.target.value)}
              />
              {device?.platform === "ios" ? (
                <Text as="p" size="caption" tone="secondary" leading="inherit">
                  {t(
                    "iOS: enter the app name or bundle ID. Open the app before interacting with it.",
                  )}
                </Text>
              ) : device?.platform === "android" ? (
                <Text as="p" size="caption" tone="secondary" leading="inherit">
                  {t("Android: enter Settings or an app package ID.")}
                </Text>
              ) : null}
              <Button
                disabled={unavailable("openApp", canControlDevice && !annotating && !!app.trim())}
                disabledReason={inputReason}
                loading={operation === "openApp"}
                onClick={() => action({ type: "openApp", app: app.trim() })}
              >
                {t("Open app")}
              </Button>
            </div>
          )}
          {surface === "text" && (
            <div className="device-panel-command">
              <TextareaField
                label={t("Text to type on device")}
                disabled={!controlEnabled}
                value={text}
                error={textError || (errorOperation === "type" ? error : undefined)}
                maxLength={4096}
                onChange={(event) => setText(event.target.value)}
              />
              {windowsAndroid && !textError ? (
                <Text as="p" size="caption" tone="secondary" leading="inherit">
                  {t("Android text input from Windows supports printable ASCII characters only.")}
                </Text>
              ) : null}
              <Button
                disabled={unavailable(
                  "type",
                  canControlDevice && !annotating && !!text && !textError,
                )}
                disabledReason={inputReason}
                loading={operation === "type"}
                onClick={() => action({ type: "type", text })}
              >
                {t("Type text")}
              </Button>
            </div>
          )}
          {surface === "coordinates" && (
            <div className="device-panel-command">
              <NumberField
                label={t("Device X coordinate")}
                disabled={!controlEnabled}
                min={0}
                max={20000}
                value={x}
                onChange={(event) => setX(Number(event.target.value))}
              />
              <NumberField
                label={t("Device Y coordinate")}
                disabled={!controlEnabled}
                min={0}
                max={20000}
                value={y}
                onChange={(event) => setY(Number(event.target.value))}
              />
              <Button
                disabled={unavailable("press", canControlDevice && !annotating && coordinatesValid)}
                disabledReason={inputReason}
                loading={operation === "press"}
                onClick={() => action({ type: "press", x, y })}
              >
                {t("Press coordinate")}
              </Button>
              <div className="device-panel-coordinate-pair">
                <NumberField
                  label={t("Swipe end X")}
                  min={0}
                  max={20000}
                  value={endX}
                  disabled={!controlEnabled}
                  onChange={(event) => setEndX(Number(event.target.value))}
                />
                <NumberField
                  label={t("Swipe end Y")}
                  min={0}
                  max={20000}
                  value={endY}
                  disabled={!controlEnabled}
                  onChange={(event) => setEndY(Number(event.target.value))}
                />
              </div>
              <Button
                disabled={unavailable(
                  "swipe",
                  canControlDevice &&
                    !annotating &&
                    coordinatesValid &&
                    Number.isFinite(endX) &&
                    Number.isFinite(endY) &&
                    endX >= 0 &&
                    endY >= 0 &&
                    endX <= 20000 &&
                    endY <= 20000,
                )}
                disabledReason={inputReason}
                loading={operation === "swipe"}
                onClick={() => action({ type: "swipe", x, y, endX, endY })}
              >
                {t("Swipe coordinates")}
              </Button>
              {device?.platform === "android" && (
                <div
                  className="device-panel-swipe-actions"
                  role="group"
                  aria-label={t("Swipe device screen")}
                >
                  {(["up", "down", "left", "right"] as const).map((direction) => (
                    <Button
                      key={direction}
                      variant="ghost"
                      disabled={!controlEnabled || !screenSize.width || captureFailed}
                      disabledReason={inputReason}
                      onClick={() => directionalSwipe(direction)}
                    >
                      {t(
                        {
                          up: "Swipe up",
                          down: "Swipe down",
                          left: "Swipe left",
                          right: "Swipe right",
                        }[direction],
                      )}
                    </Button>
                  ))}
                </div>
              )}
              <Text as="p" size="caption" tone="secondary" leading="inherit">
                {t(
                  "Android: click the screen to press at that pixel. iOS: use logical point coordinates from the accessibility snapshot.",
                )}
              </Text>
            </div>
          )}
          {surface === "inspector" && (
            <DeviceInspector
              inspection={inspection}
              platform={device?.platform}
              inspectionSearch={inspectionSearch}
              selectedNode={selectedNode}
              controlEnabled={controlEnabled}
              controlDisabledReason={inputReason}
              canInspect={!!api.inspect}
              loading={operation === "inspect"}
              onSearch={setInspectionSearch}
              onSelect={setSelectedNode}
              onPressNode={(inspectionId, nodeId) =>
                action({ type: "pressNode", inspectionId, nodeId })
              }
              onRefresh={inspectDevice}
            />
          )}
          {surface === "note" && draft && (
            <div className="device-panel-command">
              <TextareaField
                label={t("Annotation note")}
                value={draft.comment}
                maxLength={4000}
                disabled={busy}
                onChange={(event) =>
                  updateDraft((value) => ({
                    ...value,
                    comment: event.target.value,
                  }))
                }
              />
              {onAddImage && (
                <Button
                  variant="primary"
                  loading={operation === "addImage"}
                  disabled={unavailable("addImage")}
                  disabledReason={t("Wait for the current device operation to finish")}
                  onClick={() => addImage()}
                >
                  {t("Add marked image to draft")}
                </Button>
              )}
              {draft.transferOperation && (
                <>
                  <Text as="p" size="caption" tone="inherit" leading="inherit">
                    {t(
                      "Attachment result is unknown. Check the original attachment before adding this image again.",
                    )}
                  </Text>
                  <Button
                    loading={operation === "reconcileImage"}
                    disabled={unavailable("reconcileImage")}
                    disabledReason={t("Wait for the current device operation to finish")}
                    onClick={() => {
                      const attachment = draft.transferOperation!;
                      void execute(
                        "reconcileImage",
                        () => reconcileDeviceImageTransfer(attachment),
                        () => {
                          updateDraft((value) => ({
                            ...value,
                            transferOperation: undefined,
                          }));
                          setDeviceNotice({
                            text: t(
                              "Original image attachment confirmed. Your edited draft is kept.",
                            ),
                            error: false,
                          });
                        },
                      ).catch(showActionError);
                    }}
                  >
                    {t("Check attachment")}
                  </Button>
                </>
              )}
              <Button
                variant="ghost"
                disabled={busy || !draft.document.marks.length}
                onClick={() => changeDocument({ marks: [] })}
              >
                <Trash2 className="icon-sm" aria-hidden />
                {t("Clear annotations")}
              </Button>
              <Button
                variant="ghost"
                disabled={busy || !!draft.transferOperation}
                disabledReason={
                  draft.transferOperation
                    ? t("Check the original attachment before discarding this draft.")
                    : undefined
                }
                onClick={() => {
                  setAnnotations((values) => {
                    const next = { ...values };
                    delete next[selected];
                    return next;
                  });
                  setAnnotating(false);
                  setSurface(undefined);
                }}
              >
                {t("Discard annotation")}
              </Button>
            </div>
          )}
          {surface === "output" && (
            <OutputBlock
              size="caption"
              tone="primary"
              leading="inherit"
              className="device-panel-output"
            >
              {output}
            </OutputBlock>
          )}
          {surface === "setup" && status && (
            <DeviceSetupPanel
              status={status}
              hostLabel={hostLabel}
              machinePicker={machinePicker}
              unknown={connectionUnavailable || discoveryUnavailable}
              deviceCount={
                devicesLoaded && !loadingDevices && !discoveryUnavailable
                  ? devices.length
                  : undefined
              }
              showLastError={!shownError}
              refresh={{
                loading: operation === "status",
                disabled: unavailable("status", !loadingDevices),
                disabledReason: setupReasons?.refresh,
                onClick: refreshStatus,
              }}
              setup={{
                loading: operation === "setup",
                disabled: unavailable("setup", sdkAvailable),
                disabledReason: setupReasons?.setup,
                onClick: () => void execute("setup", () => api.setup(control), setStatus),
              }}
              start={{
                loading: operation === "start",
                disabled: unavailable("start", status.installed && !status.running),
                disabledReason: setupReasons?.start,
                onClick: () => void execute("start", api.start, setStatus),
              }}
              stop={{
                loading: operation === "stop",
                disabled: unavailable("stop", status.running),
                disabledReason: setupReasons?.stop,
                onClick: () => {
                  setLive(false);
                  void execute("stop", api.stop, (value) => {
                    setStatus(value);
                    setFrame(undefined);
                    setSelected("");
                    setApp("");
                    setDevices([]);
                    setOutput("");
                  });
                },
              }}
            />
          )}
        </Popover>
      )}
    </section>
  );
}
