import { limitationText } from "./model/browserLimitations";
import { errorText } from "../../shared/lib/errors";
import { base64ImageBlob } from "../../shared/lib/imageBlob";
import { resolveBrowserAddress, validBrowserHome } from "./model/browserAddress";
import { browserDefaultViewport, toolPreferences } from "./model/toolPreferences";
import {
  BROWSER_VIEWPORT_PRESETS,
  sameBrowserViewport,
  type BrowserViewport,
} from "../../shared/lib/browserViewport";
import { useStoredPreferenceState } from "../../shared/hooks/useStoredPreferenceState";
import type {
  BrowserColorScheme,
  BrowserViewState as BrowserState,
} from "./model/browserViewState";
import { StatusDot } from "../../shared/ui/StatusDot";
import { surfaceAttributes } from "../../shared/ui/Surface";
import { Text } from "../../shared/ui/Text";
import { LiveText } from "../../shared/ui/LiveText";
import { OverflowTooltip } from "../../shared/ui/Tooltip";
import { ErrorDetails } from "../../shared/ui/ErrorDetails";
import { Alert } from "../../shared/ui/Alert";
import { Heading } from "../../shared/ui/Heading";
import { PanelHeader } from "../../shared/ui/PanelHeader";
import { Progress } from "../../shared/ui/Progress";
import { InlineError } from "../../shared/ui/InlineError";
import { t, useLocale } from "../../shared/i18n/technical";
import { useEffect, useRef, useState, type ClipboardEvent, type CSSProperties } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { IS_MAC, IS_WIN } from "../../platform/tauri/platform";
import type { RoomToolsUiContext } from "./toolsUiControl";
import {
  embeddedBrowserScope,
  hostFeatureRequest,
  hostToolRequest,
  hostToolSupports,
  openBrowserFrameStream,
} from "../connections/model/hostFeatureClient";
import { hostToolTargetKey, type HostToolTarget } from "../connections/model/hostToolTarget";
import type {
  BrowserAnnotationCapture,
  BrowserElementTarget,
} from "../../shared/lib/browserAnnotation";
import {
  attachBrowserSelectionAcrossWindows,
  BrowserDraftDeliveryUncertainError,
} from "./browserComposer";
import { hostLifetimeDeadline, remainingUntil } from "../../shared/lib/time/hostLifetime";
import { monotonicNow } from "../../shared/lib/time/timestamps";
import { BrowserAnnotationDetails } from "./BrowserAnnotationDetails";
import { consumeBrowserNavigation } from "./model/browserNavigationRequests";
import { BrowserInspectorNavigation } from "./BrowserInspectorNavigation";
import { Button } from "../../shared/ui/Button";
import { TextareaField } from "../../shared/ui/TextareaField";
import { Popover } from "../../shared/ui/Popover";
import { toolsSessionKey } from "./toolsSessionRegistry";
import {
  readBrowserDraftTransfer,
  writeBrowserDraftTransfer,
  subscribeBrowserDraftTransfer,
} from "./browserDraftTransfer";
import {
  ArrowLeft,
  ArrowRight,
  CursorMagicSelection,
  Globe,
  RefreshCw,
  MessageSquarePlus,
  X,
} from "../../shared/ui/icons";
import { BrowserAddressInput, BrowserLiveToggle } from "./ui/BrowserControls";
import { EmbeddedBrowserSurface } from "./ui/EmbeddedBrowserSurface";
import { useEmbeddedBrowser } from "./hooks/useEmbeddedBrowser";
import { BrowserStartPage } from "./ui/BrowserStartPage";
import { BrowserDialogBar } from "./ui/BrowserDialogBar";
import { BrowserViewportMenu } from "./ui/BrowserViewportMenu";
import { rememberBrowserUrl } from "./model/browserRecents";
import {
  browserControlUnavailableReason,
  browserInputDisabledReason,
  browserStatusPresentation,
} from "./model/browserStatus";
import {
  BROWSER_INPUT_QUEUE_LIMIT,
  BROWSER_INPUT_TEXT_LIMIT,
  browserTextBatch,
} from "./model/browserTextChunks";
import { formatNumber } from "../../shared/i18n";
import { browserKeyInput, browserModifiers } from "./model/browserKeys";
import {
  readFrameWithRetry,
  useBrowserLeaseKeepAlive,
  useBrowserControlRecovery,
  useBrowserLiveFrames,
  useBrowserStatusPolling,
} from "./hooks/useBrowserLiveFrames";
import { useBrowserFrameUrl } from "./hooks/useBrowserFrameUrl";
import { elementViewport, useBrowserFitViewport } from "./hooks/useBrowserFitViewport";
import { useBrowserSelectionProbe } from "./hooks/useBrowserSelectionProbe";
import { useBrowserFrameStream } from "./hooks/useBrowserFrameStream";
import { useBrowserStreamInput } from "./hooks/useBrowserStreamInput";
import { Disclosure } from "../../shared/ui/Disclosure";
import {
  buildVisualAssistDraft,
  DecisionAssistTrigger,
} from "../decision-assist/public/decisionAssist";
import "./BrowserPanel.css";

const selectionConnectionNotice = () =>
  t("Connection to the Host is unstable. Your selection is kept while it reconnects.");

type Frame = {
  /** The encoded picture; `src` is its object URL, owned by `useBrowserFrameUrl` once shown. */
  image: Blob;
  src: string;
  width: number;
  height: number;
  navigationId?: string;
  documentId?: string;
};
type Props = {
  cwd: string;
  initialUrl?: string;
  /** Explicit navigation request; each ID navigates once, in this or any other window. */
  navigation?: { id: string; url: string };
  /** The agent already navigated the shared page. Read it without opening another URL. */
  previewRequestId?: string;
  sessionId?: string;
  composerSessionId?: string;
  composerWindow?: string;
  hostTarget?: HostToolTarget;
  localBrowserTarget?: boolean;
  annotationsAllowed?: boolean;
  hostLabel?: string;
  active?: boolean;
  roomSubject?: RoomToolsUiContext;
  onMounted?: () => void;
};

export function BrowserPanel(props: Props) {
  return (
    <ProjectBrowserPanel
      key={JSON.stringify([
        props.cwd,
        props.initialUrl,
        props.sessionId,
        props.roomSubject && [
          props.roomSubject.environmentId,
          props.roomSubject.projectId,
          props.roomSubject.threadId,
        ],
        props.composerSessionId,
        hostToolTargetKey(props.hostTarget ?? { kind: "project" }),
        props.annotationsAllowed ?? (!props.hostTarget || props.hostTarget.kind === "project"),
      ])}
      {...props}
    />
  );
}

/** Read on entry; frames and input remain explicit. Only the visible panel owns requests. */
function ProjectBrowserPanel({
  cwd,
  initialUrl,
  navigation,
  previewRequestId,
  sessionId,
  composerSessionId = sessionId,
  composerWindow,
  hostTarget = { kind: "project" },
  localBrowserTarget = hostTarget.kind === "local" ||
    (hostTarget.kind === "project" && !!cwd.trim() && !cwd.startsWith("remote://")),
  annotationsAllowed = hostTarget.kind === "project",
  hostLabel,
  active = true,
  roomSubject,
  onMounted,
}: Props) {
  useEffect(() => {
    onMounted?.();
  }, [onMounted]);
  useLocale();
  const [state, setState] = useState<BrowserState>();
  const [url, setUrl] = useState(() => initialUrl ?? toolPreferences.browserHomeUrl.load());
  const nativeAvailable = localBrowserTarget && !roomSubject && isTauri() && (IS_WIN || IS_MAC);
  // macOS pages have no emulated size, so a size chosen in Settings is shown by the Host there.
  const canUseNative = (address: string) =>
    nativeAvailable &&
    /^https?:\/\//i.test(address) &&
    (IS_WIN || toolPreferences.browserViewport.load() === "fit");
  const [frame, setFrame] = useState<Frame>();
  const [cursor, setCursor] = useState<string>();
  // Mounting always starts with a status read; controls wait for it instead of
  // accepting a submit that the pending read would drop.
  const [busy, setBusy] = useState(true);
  const [searchSettings] = useState(() => ({
    engine: toolPreferences.browserSearchEngine.load(),
    template: toolPreferences.browserSearchTemplate.load(),
  }));
  const [live, setLive] = useState(() => toolPreferences.browserLiveView.load());
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Apply Settings changes to the mounted Browser panel.
  useEffect(
    () =>
      toolPreferences.browserLiveView.subscribe(() =>
        setLive(toolPreferences.browserLiveView.load()),
      ),
    [],
  );
  const activeRef = useRef(active);
  activeRef.current = active;
  const initialized = useRef(false);
  const shownPreview = useRef<string | undefined>(undefined);
  const [actualSize, setActualSize] = useState(() => toolPreferences.browserActualSize.load());
  const [error, setError] = useState("");
  const [inputBlocked, setInputBlocked] = useState(
    () =>
      readBrowserDraftTransfer(cwd, sessionId, hostToolTargetKey(hostTarget))?.inputBlocked ??
      false,
  );
  const inputBlockedRef = useRef(inputBlocked);
  const [uncertainDelivery, setUncertainDelivery] = useState(
    () =>
      readBrowserDraftTransfer(cwd, sessionId, hostToolTargetKey(hostTarget))?.uncertainDelivery ??
      false,
  );
  const savedDraft = readBrowserDraftTransfer(cwd, sessionId, hostToolTargetKey(hostTarget));
  const stage = useRef<HTMLDivElement>(null);
  const [viewportPreference] = useStoredPreferenceState(
    toolPreferences.browserViewport.load,
    toolPreferences.browserViewport.subscribe,
  );
  // A choice in the viewport menu holds for this panel; Settings keeps the default.
  const [fitChoice, setFitChoice] = useState<boolean>();
  const fitsPanel = fitChoice ?? viewportPreference === "fit";
  const [fittedViewport, setFittedViewport] = useState(savedDraft?.fittedViewport);
  /** Page size for a page this panel opens: the stage itself, or the size chosen in Settings. */
  const openingViewport = () => {
    const size =
      (fitChoice ?? toolPreferences.browserViewport.load() === "fit")
        ? elementViewport(stage.current)
        : undefined;
    setFittedViewport(size);
    return size ?? browserDefaultViewport();
  };
  const [selecting, setSelecting] = useState(Boolean(savedDraft?.annotation));
  const [selection, setSelection] = useState<BrowserAnnotationCapture>();
  const [selectionOpen, setSelectionOpen] = useState(false);
  const selectionTrigger = useRef<HTMLButtonElement>(null);
  const [hover, setHover] = useState<BrowserElementTarget>();
  const draftTarget = hostToolTargetKey(hostTarget);
  const [comment, setComment] = useState(
    () => readBrowserDraftTransfer(cwd, sessionId, draftTarget)?.comment ?? "",
  );
  const [captures, setCaptures] = useState<{ id: string; comment: string }[]>([
    ...(savedDraft?.captures ?? []),
    ...(savedDraft?.current ? [savedDraft.current] : []),
  ]);
  const currentCaptures = useRef(captures);
  currentCaptures.current = captures;
  const [limitation, setLimitation] = useState<{ message: string; details?: string } | null>(null);
  const [notice, setNotice] = useState("");
  const alive = useRef(false);
  const pending = useRef(false);
  const latest = useRef<BrowserState | undefined>(undefined);
  const generation = useRef(0);
  const frameSequence = useRef(0);
  const serial = useRef<Promise<unknown>>(Promise.resolve());
  const readRevision = useRef(0);
  const inputQueue = useRef<Promise<void>>(Promise.resolve());
  const queuedInputs = useRef(0);
  const inputFrameTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastInputFrameAt = useRef(0);
  const coalescedInput = useRef<
    | {
        params: Record<string, unknown>;
        document: string | undefined;
        lease: string | undefined;
        epoch: number;
      }
    | undefined
  >(undefined);
  const inputEpoch = useRef(0);
  const pressedPointer = useRef<
    | {
        x: number;
        y: number;
        button: string;
        clickCount?: number;
      }
    | undefined
  >(undefined);
  const addressInput = useRef<HTMLInputElement>(null);
  const lastClick = useRef<
    | { x: number; y: number; button: string; at: number; count: number; document?: string }
    | undefined
  >(undefined);
  const inputReceiver = useRef<HTMLTextAreaElement>(null);
  const previewImage = useRef<HTMLImageElement>(null);
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const wheelHandler = useRef<(event: WheelEvent) => void>(() => {});
  const completedComposition = useRef("");
  const suppressClick = useRef(false);
  const scopePromise = useRef<Promise<string> | undefined>(undefined);
  /** Scope of a conversation panel that has no project on its Host; undefined otherwise. */
  const ownerScope = () => {
    if (sessionId && hostTarget.kind !== "project" && !annotationsAllowed)
      scopePromise.current ??= crypto.subtle
        .digest("SHA-256", new TextEncoder().encode(toolsSessionKey({ cwd, sessionId })))
        .then((bytes) =>
          Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join(""),
        );
    return scopePromise.current;
  };
  const embedded = useEmbeddedBrowser({
    key: JSON.stringify([cwd, sessionId, hostToolTargetKey(hostTarget)]),
    scope: async () =>
      embeddedBrowserScope(cwd, hostTarget, {
        sessionId,
        ownerPresentationScope: await ownerScope(),
      }),
    onAddress: (address, previous) => {
      setUrl((draft) => (draft === previous ? address : draft));
      setError("");
    },
    onBlocked: (reason) =>
      setError(
        reason === "download"
          ? t("The download was blocked.")
          : t("This address cannot open in the browser."),
      ),
    onLoadFailed: () =>
      setError(t("This page did not load. Check the address or its server, then reload.")),
    onCrashed: () => setError(t("The page stopped working. Reload it.")),
    onClosed: (reason) => {
      if (reason === "replaced") setError(t("This page is now open in another window."));
    },
  });
  const native = embedded.page;
  const noHostFeatures = { dialog: false, appearance: false };
  const [hostFeatures, setHostFeatures] = useState(noHostFeatures);
  const hostFeaturesRequest = useRef<
    { key: string; result: Promise<typeof noHostFeatures> } | undefined
  >(undefined);
  /** Page dialogs and appearance exist only on Hosts that advertise them; Room panels use neither. */
  const readHostFeatures = () => {
    const key = `${cwd}\n${hostToolTargetKey(hostTarget)}\n${roomSubject ? "room" : ""}`;
    if (hostFeaturesRequest.current?.key !== key) {
      const result = roomSubject
        ? Promise.resolve(noHostFeatures)
        : Promise.resolve()
            .then(() =>
              Promise.all([
                hostToolSupports(cwd, hostTarget, "browser.dialog.v1"),
                hostToolSupports(cwd, hostTarget, "browser.appearance.v1"),
              ]),
            )
            .catch(() => [false, false])
            .then(([dialog, appearance]) => {
              // An unreachable Host is asked again next time instead of being remembered as old.
              if (!dialog && !appearance && hostFeaturesRequest.current?.key === key)
                hostFeaturesRequest.current = undefined;
              return { dialog, appearance };
            });
      hostFeaturesRequest.current = { key, result };
    }
    return hostFeaturesRequest.current!.result;
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Shows the dialog and appearance controls once this panel's Host reports the capabilities; a closed panel ignores the late answer.
  useEffect(() => {
    let current = true;
    void readHostFeatures().then((features) => {
      if (current) setHostFeatures(features);
    });
    return () => {
      current = false;
    };
    // The Host is identified by project folder, target and Room scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the Host is keyed by the project folder, target key and Room flag, not by object identity
  }, [cwd, hostToolTargetKey(hostTarget), !!roomSubject]);
  const mode = useRef<{ id: string; navigationId: string } | undefined>(savedDraft?.annotation);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hoverReading = useRef(false);
  const hoverActive = useRef(false);
  const liveReading = useRef(false);
  const pointer = useRef({ x: 640, y: 360 });
  const hoverVersion = useRef(0);
  const captureChanged = (message: string) =>
    message.includes("Browser document changed during capture.");
  const clearCaptureError = () => setError((message) => (captureChanged(message) ? "" : message));
  const displayFrame = async (next: Omit<Frame, "src">) => {
    const sequence = ++frameSequence.current;
    const version = generation.current;
    const src = URL.createObjectURL(next.image);
    let shown = false;
    try {
      const image = new Image();
      image.src = src;
      if (typeof image.decode === "function") await image.decode();
      if (alive.current && version === generation.current && sequence === frameSequence.current) {
        if (previewCanvas.current) previewCanvas.current.hidden = true;
        shown = true;
        setFrame({ ...next, src });
        clearCaptureError();
      }
    } finally {
      if (!shown) URL.revokeObjectURL(src);
    }
  };
  useEffect(
    () =>
      subscribeBrowserDraftTransfer(cwd, sessionId, draftTarget, (draft) => {
        setComment(draft.comment);
        setUncertainDelivery(draft.uncertainDelivery ?? false);
        inputBlockedRef.current = draft.inputBlocked ?? false;
        setInputBlocked(inputBlockedRef.current);
        setFittedViewport(draft.fittedViewport);
        setCaptures([...(draft.captures ?? []), ...(draft.current ? [draft.current] : [])]);
        if (draft.annotation) {
          mode.current = draft.annotation;
          setSelecting(true);
        }
      }),
    [cwd, sessionId, draftTarget],
  );
  useEffect(() => {
    writeBrowserDraftTransfer(cwd, sessionId, draftTarget, {
      comment,
      captures,
      annotation: mode.current,
      current: selection ? { id: selection.id, comment } : undefined,
      uncertainDelivery,
      inputBlocked,
      fittedViewport,
    });
  }, [
    cwd,
    sessionId,
    draftTarget,
    comment,
    captures,
    selecting,
    selection,
    uncertainDelivery,
    inputBlocked,
    fittedViewport,
  ]);

  const resetPick = () => {
    hoverActive.current = false;
    mode.current = undefined;
    setSelecting(false);
    setSelection(undefined);
    setSelectionOpen(false);
    setHover(undefined);
    setLimitation(null);
    hoverVersion.current++;
    if (hoverTimer.current) clearTimeout(hoverTimer.current);
    hoverTimer.current = undefined;
  };

  /**
   * Local deadline for the lease in a Host response. The Host reports how long the lease lasts
   * from its own reading (`leaseTtlMs`), so this client's clock never decides when control ends.
   * A previous deadline is kept while the Host reports the same lease end, so repeated reads do
   * not restart the renewal window. Hosts without `leaseTtlMs` fall back to their wall-clock end.
   */
  const leaseDeadlineOf = (
    next: BrowserState,
    previous: BrowserState | undefined,
    sentAt: number,
  ) => {
    if (next.leaseExpiresAt == null) return undefined;
    if (previous?.leaseExpiresAt === next.leaseExpiresAt && previous.leaseDeadline != null)
      return previous.leaseDeadline;
    return hostLifetimeDeadline(next.leaseTtlMs ?? next.leaseExpiresAt - Date.now(), sentAt);
  };
  const request = (
    method: string,
    params: Record<string, unknown> = {},
    beside = false,
  ): Promise<BrowserState | undefined> => {
    // Taken before the request queues, so the lease window can only end earlier than the Host's.
    const sentAt = monotonicNow();
    const version = generation.current;
    const annotation = mode.current;
    // A live read runs beside the serialized requests instead of holding input behind it.
    const call = (beside ? Promise.resolve() : serial.current.catch(() => {})).then(async () => {
      if (
        !alive.current ||
        version !== generation.current ||
        (!activeRef.current &&
          method !== "browser.annotation.cancel" &&
          !(method === "browser.input" && params.kind === "pointer" && params.action === "up"))
      )
        return;
      const annotationMethod = method.startsWith("browser.annotation.");
      if (annotationMethod && !annotationsAllowed)
        throw new Error(
          t("Browser selections can be attached only on this conversation's project host."),
        );
      const capability = annotationMethod
        ? "browser.annotation"
        : method === "browser.setup"
          ? "browser.shared.setup"
          : sessionId && hostTarget.kind !== "project" && !annotationsAllowed
            ? "browser.ownerPresentationScopes.v1"
            : sessionId
              ? "browser.sessionScopes.v1"
              : "browser.shared";
      const scoped = ownerScope();
      const ownerPresentationScope = scoped ? await scoped : undefined;
      // Only a claim from a panel that can answer dialogs asks the Host to hold them for it.
      const holdsDialogs = method === "browser.claim" && (await readHostFeatures()).dialog;
      const parameters = {
        ...(annotationMethod
          ? { sessionId, annotationId: annotation?.id, navigationId: annotation?.navigationId }
          : sessionId
            ? { sessionId }
            : {}),
        ...params,
        ...(holdsDialogs ? { dialogs: true } : {}),
        ...(method === "browser.annotation.select" && selection
          ? { replaceCaptureId: selection.id }
          : {}),
        ...(ownerPresentationScope ? { ownerPresentationScope } : {}),
        leaseId:
          method === "browser.input"
            ? (params.leaseId ?? latest.current?.leaseId)
            : latest.current?.leaseId,
      };
      if (
        method === "browser.input" &&
        params.leaseId &&
        (latest.current?.leaseId !== params.leaseId ||
          !latest.current.controlling ||
          (params.documentId && latest.current.documentId !== params.documentId))
      )
        throw new Error(t("Browser input was not sent because the page or control changed."));
      if (roomSubject && !roomSubject.valid())
        throw new Error("Room browser source is unavailable.");
      const serialChange = !beside && method !== "browser.input";
      const revision = serialChange ? ++readRevision.current : readRevision.current;
      const send = (action: string, input = parameters) =>
        roomSubject
          ? invoke<BrowserState>("control_room_browser_panel_request", {
              environmentId: roomSubject.environmentId,
              projectId: roomSubject.projectId,
              threadId: roomSubject.threadId,
              projectCwd: roomSubject.cwd,
              action,
              input,
            })
          : annotationMethod || hostTarget.kind === "project"
            ? hostFeatureRequest<BrowserState>(cwd, capability, action, input)
            : hostToolRequest<BrowserState>(cwd, capability, action, input, hostTarget);
      // Redirect chains may replace several documents before the first stable paint.
      // Retry only the read, never the navigation or input that triggered it.
      const first = send(method).catch(async (cause) => {
        if (method !== "browser.frame") throw cause;
        let last = cause;
        for (const delay of [0, 150, 400]) {
          if (!captureChanged(errorText(last))) break;
          if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
          if (
            !alive.current ||
            !activeRef.current ||
            version !== generation.current ||
            revision !== readRevision.current ||
            (roomSubject && !roomSubject.valid())
          )
            return undefined;
          try {
            return await send(method);
          } catch (error) {
            last = error;
          }
        }
        throw last;
      });
      const result = await first.catch(async (cause) => {
        if (method !== "browser.frame" || !errorText(cause).endsWith("Open a shared browser first"))
          throw cause;
        const status = await send("browser.status", {
          sessionId,
          ownerPresentationScope,
          leaseId: parameters.leaseId,
        }).catch(() => undefined);
        if (status?.open !== false) throw cause;
        return status;
      });
      // Page/control changes invalidate live reads; same-page input keeps streaming.
      if (!result) return;
      if (beside && revision !== readRevision.current) return;
      if (
        serialChange ||
        (!beside &&
          (result.documentId !== latest.current?.documentId ||
            result.navigationId !== latest.current?.navigationId ||
            result.leaseId !== latest.current?.leaseId))
      )
        readRevision.current++;
      if (roomSubject && !roomSubject.valid()) throw new Error("Room browser source changed.");
      if (!alive.current || version !== generation.current) {
        if (method === "browser.annotation.start" && result.annotationId)
          void hostFeatureRequest(cwd, "browser.annotation", "browser.annotation.cancel", {
            sessionId,
            annotationId: result.annotationId,
          }).catch(() => {});
        return;
      }
      result.leaseDeadline = leaseDeadlineOf(result, latest.current, sentAt);
      if (
        result.controlling &&
        result.leaseDeadline != null &&
        result.leaseDeadline <= monotonicNow()
      ) {
        result.controlling = false;
        result.leaseId = undefined;
        result.heldBy = undefined;
        result.annotationId = undefined;
      }
      if (
        mode.current &&
        (!result.controlling ||
          result.annotationId !== mode.current.id ||
          result.navigationId !== mode.current.navigationId)
      ) {
        resetPick();
        setNotice(t("Selection expired. Refresh the frame and select the element again."));
      }
      if (result.viewport)
        pointer.current = {
          x: Math.min(pointer.current.x, result.viewport.width - 1),
          y: Math.min(pointer.current.y, result.viewport.height - 1),
        };
      result.runtime ??= latest.current?.runtime;
      result.liveFps ??= latest.current?.liveFps;
      result.colorScheme ??= latest.current?.colorScheme;
      // Input results do not report the page dialog; status and frame reads do and clear it.
      if (method === "browser.input" && result.dialog === undefined)
        result.dialog = latest.current?.dialog;
      if (result.cursor && /^[a-z-]+$/.test(result.cursor)) setCursor(result.cursor);
      const previousUrl = latest.current?.url;
      const nextUrl = result.url;
      if (nextUrl && previousUrl && nextUrl !== previousUrl)
        setUrl((draft) => (draft === previousUrl ? nextUrl : draft));
      latest.current = result;
      setState(result);
      if (method === "browser.annotation.select")
        setLimitation(result.limitation ? { message: limitationText(result.limitation) } : null);
      if (result.selection) {
        if (
          result.selection.sessionId !== sessionId ||
          result.selection.navigationId !== result.navigationId ||
          !mode.current
        )
          throw new Error(t("Browser selection belongs to another conversation"));
        if (method !== "browser.annotation.read") {
          setSelection(result.selection);
          setSelectionOpen(true);
          setHover(undefined);
          setLimitation(null);
          await displayFrame({
            image: base64ImageBlob(
              result.selection.screenshot.mimeType,
              result.selection.screenshot.data,
            ),
            width: result.selection.screenshot.width,
            height: result.selection.screenshot.height,
            navigationId: result.navigationId,
            documentId: result.documentId,
          });
        }
      }
      if (result.data)
        await displayFrame({
          image: base64ImageBlob(result.mimeType ?? "image/jpeg", result.data),
          width: result.width ?? result.viewport?.width ?? 1280,
          height: result.height ?? result.viewport?.height ?? 720,
          navigationId: result.navigationId,
          documentId: result.documentId,
        });
      else if (!result.open) {
        frameSequence.current++;
        setFrame(undefined);
        // The next page starts at the Host's own size again.
        setFittedViewport(undefined);
      }
      return result;
    });
    if (!beside) serial.current = call;
    return call;
  };
  const cancelSelection = () => {
    const previous = mode.current;
    generation.current++;
    resetPick();
    pending.current = false;
    setBusy(false);
    if (previous)
      void request("browser.annotation.cancel", {
        annotationId: previous.id,
        navigationId: previous.navigationId,
      }).catch(() => {});
  };
  const closeSelectionReview = () => {
    // Keep annotated drafts available for review until explicitly cancelled.
    if (comment.trim() || captures.length || uncertainDelivery || busy) setSelectionOpen(false);
    else cancelSelection();
  };
  const inspectHover = (point: { x: number; y: number }) => {
    hoverActive.current = true;
    pointer.current = point;
    ++hoverVersion.current;
    if (hoverTimer.current || hoverReading.current) return;
    hoverTimer.current = setTimeout(() => {
      hoverTimer.current = undefined;
      if (!alive.current || !activeRef.current || !mode.current) return;
      if (pending.current || hoverReading.current) {
        inspectHover(pointer.current);
        return;
      }
      const version = hoverVersion.current;
      hoverReading.current = true;
      void request("browser.annotation.hover", pointer.current)
        .then((result) => {
          if (result && mode.current && hoverVersion.current === version) {
            setHover(result.hover);
            setLimitation(
              result.limitation ? { message: limitationText(result.limitation) } : null,
            );
          }
        })
        .catch((cause) => {
          if (alive.current && mode.current)
            setLimitation({
              message: t("Could not inspect the element."),
              details: errorText(cause),
            });
        })
        .finally(() => {
          hoverReading.current = false;
          if (
            alive.current &&
            mode.current &&
            hoverActive.current &&
            hoverVersion.current !== version
          )
            inspectHover(pointer.current);
        });
    }, 20);
  };
  const action = async (work: () => Promise<unknown>) => {
    if (pending.current || !alive.current || !activeRef.current) return;
    pending.current = true;
    const version = generation.current;
    setBusy(true);
    setError("");
    try {
      await work();
    } catch (cause) {
      if (alive.current && version === generation.current) {
        setError(errorText(cause));
      }
    } finally {
      if (version === generation.current) {
        pending.current = false;
        if (alive.current) setBusy(false);
      }
    }
  };
  /** Takes this panel's lease when it does not hold one, for what only a controller may do. */
  const ensureControl = async () => {
    const current = latest.current;
    if (
      current?.controlling &&
      (current.leaseDeadline == null || current.leaseDeadline > monotonicNow())
    )
      return;
    const claimed = await request("browser.claim");
    if (!claimed?.controlling)
      throw new Error(browserControlUnavailableReason(claimed ?? latest.current));
  };
  /** False when the desktop cannot show this page, so the Host stream does. */
  const openNative = async (address: string, intent?: "once" | "always") => {
    const opened = await embedded.open(address, intent);
    if (!opened) return false;
    // A restored page names its own address; only a draft the person typed stays.
    if (!intent)
      setUrl((draft) =>
        !draft || draft === toolPreferences.browserHomeUrl.load() ? embedded.address() : draft,
      );
    frameSequence.current++;
    setFrame(undefined);
    if (opened.agent) {
      await request("browser.status").catch(() => {});
      // A new page follows the panel unless Settings chose a size.
      if (!opened.reused && toolPreferences.browserViewport.load() !== "fit") {
        await ensureControl();
        await request("browser.resize", browserDefaultViewport());
      }
    }
    return true;
  };
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      generation.current++;
      pending.current = false;
      // The first read was dropped with this mount; a remount has to ask again.
      initialized.current = false;
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      if (inputFrameTimer.current) clearTimeout(inputFrameTimer.current);
      // The annotation scope can be transferred to another tools window.
      // Explicit cancel or lease expiry releases it.
    };
    // Scope is keyed by owner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!active) return;
    const first = !initialized.current;
    if (
      !first &&
      (!previewRequestId || shownPreview.current === previewRequestId || busy || selecting)
    )
      return;
    shownPreview.current = previewRequestId;
    initialized.current = true;
    void action(async () => {
      if (!previewRequestId && initialUrl && !mode.current && canUseNative(initialUrl))
        if (await openNative(initialUrl, "once")) return;
      let status: BrowserState | undefined;
      try {
        status = await request("browser.status");
      } catch (cause) {
        // A conversation without a message is unknown to the Host; its native page is still here.
        const kept = native || previewRequestId ? undefined : embedded.remembered();
        if (kept && canUseNative(kept) && (await openNative(kept))) return;
        throw cause;
      }
      if (!status) return;
      if (initialUrl && !previewRequestId) {
        const parsed = new URL(initialUrl);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password)
          throw new Error(t("Use an HTTP or HTTPS address."));
        const claimed = await request("browser.claim");
        if (!claimed?.controlling) throw new Error(t("Take control, then open a URL"));
        if (
          await request("browser.open", {
            url: initialUrl,
            ...(isTauri() && !roomSubject ? { preview: true } : {}),
          })
        ) {
          if (status.open || (await request("browser.resize", openingViewport())))
            await request("browser.frame");
        }
        return;
      }
      if (status.url) {
        const address = status.url;
        setUrl((draft) =>
          first ||
          !draft ||
          draft === embedded.address() ||
          draft === toolPreferences.browserHomeUrl.load()
            ? address
            : draft,
        );
      }
      if (native) {
        // A native page the agent cannot act on keeps the person's page; the agent's own is shown.
        if (!previewRequestId || !status.open || native.agent) return;
        embedded.leave();
      }
      // With an agent on the same page the Host names it; otherwise this window remembers it.
      const restore = native
        ? undefined
        : status.open && IS_WIN
          ? (status.url ?? undefined)
          : previewRequestId && status.open
            ? undefined
            : embedded.remembered();
      if (restore && canUseNative(restore) && (await openNative(restore))) return;
      if (status?.open) await request("browser.frame");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, previewRequestId, busy, selecting]);
  useEffect(() => {
    if (active || !pressedPointer.current) return;
    const pressed = pressedPointer.current;
    pressedPointer.current = undefined;
    queueInput({ kind: "pointer", action: "up", ...pressed }, true);
    // Release a pressed remote pointer when presentation is hidden.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);
  useEffect(() => {
    const expiresAt = state?.leaseDeadline;
    if (!state?.controlling || expiresAt == null) return;
    const timer = window.setTimeout(() => {
      if (latest.current?.leaseDeadline !== expiresAt) return;
      const expired = {
        ...latest.current,
        controlling: false,
        leaseId: undefined,
        heldBy: undefined,
      };
      const wasSelecting = !!mode.current;
      latest.current = expired;
      setState(expired);
      generation.current++;
      resetPick();
      pending.current = false;
      setBusy(false);
      if (wasSelecting)
        setNotice(t("Selection expired. Refresh the frame and select the element again."));
    }, remainingUntil(expiresAt));
    return () => window.clearTimeout(timer);
  }, [state?.controlling, state?.leaseDeadline]);
  // A status that no longer holds the selection ends it inside `request`; a failed read only
  // reports the connection, and a run of failures is the one case that gives the pick up.
  useBrowserSelectionProbe({
    enabled: active && selecting,
    probe: () => request("browser.status"),
    idle: () => !pending.current && !hoverReading.current,
    onUnstable: () => {
      if (alive.current && mode.current) setNotice(selectionConnectionNotice());
    },
    onRecovered: () => {
      if (alive.current)
        setNotice((current) => (current === selectionConnectionNotice() ? "" : current));
    },
    onLost: () => {
      if (!alive.current || !mode.current) return;
      cancelSelection();
      setNotice(t("Connection to the Host was lost. Select the element again."));
    },
  });
  const latestFrame = useRef(frame);
  latestFrame.current = frame;
  useBrowserFrameUrl(frame?.src, () =>
    setFrame(
      latestFrame.current && {
        ...latestFrame.current,
        src: URL.createObjectURL(latestFrame.current.image),
      },
    ),
  );
  // Every input renews `navigationId`, so a picture of the same document is always current.
  const matchesStreamFrame = (identity: { documentId: string }) =>
    alive.current &&
    activeRef.current &&
    !mode.current &&
    !!latest.current?.open &&
    latest.current.documentId === identity.documentId;
  const streamInput = useBrowserStreamInput({
    cursor: (next) => {
      if (alive.current) setCursor(next);
    },
    failed: (message) => {
      if (alive.current) void inputFailed(message);
    },
    lost: () => {
      if (alive.current)
        setNotice(t("Browser input was not sent because the page or control changed."));
    },
  });
  const liveEnabled = active && live && !!state?.open && !selecting && !native;
  const nativeStream = useBrowserFrameStream({
    enabled: liveEnabled && !roomSubject,
    canvas: previewCanvas,
    open: () =>
      streamInput.connect(async (onEvent) =>
        openBrowserFrameStream(
          cwd,
          hostTarget,
          { sessionId, ownerPresentationScope: await scopePromise.current },
          onEvent,
        ),
      ),
    prepare: async (identity) => {
      if (!matchesStreamFrame(identity) && !pending.current && !queuedInputs.current)
        // A busy Host (an agent is acting) refuses this read; the next frame asks again.
        await request("browser.status").catch(() => {});
      return matchesStreamFrame(identity);
    },
    current: matchesStreamFrame,
    painted: (identity) => {
      clearCaptureError();
      const previous = latestFrame.current;
      if (
        previous &&
        (previous.documentId !== identity.documentId ||
          previous.width !== identity.width ||
          previous.height !== identity.height)
      ) {
        const next = { ...previous, ...identity };
        latestFrame.current = next;
        setFrame(next);
      }
    },
  });
  const streaming = useBrowserLiveFrames({
    enabled: liveEnabled && !nativeStream,
    read: (after, beside) => request("browser.frame", { after, waitMs: 1000 }, beside),
    idle: () =>
      !pending.current &&
      !liveReading.current &&
      queuedInputs.current === 0 &&
      !hoverReading.current &&
      !mode.current,
    onError: (cause) => {
      if (!alive.current) return;
      inputBlockedRef.current = true;
      setInputBlocked(true);
      setError(errorText(cause));
      setLive(false);
    },
  });
  useBrowserStatusPolling(
    active && !selecting && (native ? IS_WIN : !!state?.open && (!live || nativeStream)),
    async () => {
      if (pending.current || queuedInputs.current || liveReading.current) return;
      const status = await request("browser.status");
      if (native && !native.agent && status?.embeddedId === native.id) embedded.joined();
    },
    nativeStream || native ? 1500 : 60_000,
  );
  useBrowserControlRecovery(
    active && !!state?.open && !state.controlling && !busy && !native,
    async () => {
      const current = latest.current;
      if (pending.current || !current?.open || current.controlling) return;
      await request(current.heldBy ? "browser.status" : "browser.claim");
    },
  );
  useBrowserLeaseKeepAlive(
    active && !!state?.controlling && (!native || selecting),
    state?.leaseDeadline,
    async () => {
      const current = latest.current;
      // Only the lease this panel already holds is renewed; after it ended a claim would
      // create a new one.
      if (
        !current?.controlling ||
        !current.leaseId ||
        (current.leaseDeadline ?? 0) <= monotonicNow()
      )
        return;
      try {
        await request("browser.claim");
      } catch (cause) {
        // A revoked lease shows up in the status and stops further renewals.
        await request("browser.status").catch(() => {});
        throw cause;
      }
    },
  );
  const scheduleInputFrame = () => {
    // The live stream already delivers the picture after each action.
    if (inputFrameTimer.current || streaming.current || nativeStream) return;
    inputFrameTimer.current = setTimeout(() => {
      inputFrameTimer.current = undefined;
      if (!alive.current || !activeRef.current) return;
      if (
        liveReading.current ||
        (queuedInputs.current && performance.now() - lastInputFrameAt.current < 300)
      ) {
        scheduleInputFrame();
        return;
      }
      liveReading.current = true;
      lastInputFrameAt.current = performance.now();
      // Non-streaming frame reads acquire SharedBrowser's busy gate, so keep them serialized with input.
      const version = generation.current;
      const stopped = () => !alive.current || !activeRef.current || version !== generation.current;
      void readFrameWithRetry(
        () => (stopped() ? Promise.resolve(undefined) : request("browser.frame")),
        stopped,
      )
        .catch((cause) => {
          if (stopped()) return;
          inputBlockedRef.current = true;
          setInputBlocked(true);
          if (alive.current)
            setError(
              `${t("Action completed. Refresh the frame to see the result.")} ${errorText(cause)}`,
            );
        })
        .finally(() => {
          liveReading.current = false;
        });
    }, 50);
  };
  /** What the panel does when the Host refuses an input, however it was sent. */
  const inputFailed = async (message: string) => {
    inputEpoch.current++;
    if (/Browser (?:document|view) changed\. Refresh before interacting\.$/.test(message)) {
      // The Host rejected the input before dispatch. Only the frame can be retried.
      if (pending.current || !activeRef.current) return;
      if (inputFrameTimer.current) clearTimeout(inputFrameTimer.current);
      inputFrameTimer.current = undefined;
      await action(async () => {
        const version = generation.current;
        const stopped = () =>
          !alive.current || !activeRef.current || version !== generation.current;
        try {
          await readFrameWithRetry(
            () => (stopped() ? Promise.resolve(undefined) : request("browser.frame")),
            stopped,
          );
        } catch (refreshError) {
          if (stopped()) return;
          inputBlockedRef.current = true;
          setInputBlocked(true);
          throw refreshError;
        }
      });
      return;
    }
    // A page dialog opened before this input arrived; the dialog bar answers it and
    // input stays usable, so the refusal is neither an error nor a blocked page.
    if (message.includes("BROWSER_DIALOG_PENDING")) {
      if (pending.current || !activeRef.current) return;
      // The stream carries no page state; read it now so the dialog bar appears.
      if (nativeStream) await request("browser.status").catch(() => {});
      else scheduleInputFrame();
      return;
    }
    inputBlockedRef.current = true;
    if (alive.current) setInputBlocked(true);
    if (alive.current) setError(message);
  };
  const queueInput = (params: Record<string, unknown>, allowHidden = false) => {
    if (inputBlockedRef.current && !allowHidden) return;
    if (latest.current?.dialog) return;
    const expectedDocument = latest.current?.documentId ?? latest.current?.navigationId;
    const expectedLease = latest.current?.leaseId;
    // Streamed input waits for nothing. Anything still queued goes first, to keep the order.
    if (
      !queuedInputs.current &&
      alive.current &&
      (activeRef.current || allowHidden) &&
      latest.current?.controlling &&
      expectedLease &&
      streamInput.send(expectedLease, latest.current.documentId, params)
    )
      return;
    const coalescible =
      params.kind === "scroll" || (params.kind === "pointer" && params.action === "move");
    const previous = coalescedInput.current;
    if (
      coalescible &&
      previous &&
      previous.document === expectedDocument &&
      previous.lease === expectedLease &&
      previous.epoch === inputEpoch.current &&
      previous.params.kind === params.kind &&
      previous.params.action === params.action &&
      String(previous.params.modifiers) === String(params.modifiers)
    ) {
      if (params.kind === "scroll") {
        previous.params.x = Math.max(
          -2000,
          Math.min(2000, Number(previous.params.x ?? 0) + Number(params.x ?? 0)),
        );
        previous.params.y = Math.max(
          -2000,
          Math.min(2000, Number(previous.params.y ?? 0) + Number(params.y ?? 0)),
        );
      } else previous.params = params;
      return;
    }
    coalescedInput.current = undefined;
    if (
      queuedInputs.current >= BROWSER_INPUT_QUEUE_LIMIT &&
      !(params.kind === "pointer" && params.action === "up")
    ) {
      setError(t("Browser input queue is full. Wait for pending actions, then try again."));
      return;
    }
    const entry = {
      params,
      document: expectedDocument,
      lease: expectedLease,
      epoch: inputEpoch.current,
    };
    if (coalescible) coalescedInput.current = entry;
    const documentId = latest.current?.documentId;
    const requestId = crypto.randomUUID();
    const epoch = inputEpoch.current;
    queuedInputs.current++;
    inputQueue.current = inputQueue.current
      .catch(() => {})
      .then(async () => {
        if (coalescedInput.current === entry) coalescedInput.current = undefined;
        if (epoch !== inputEpoch.current && !allowHidden) return;
        if (
          !alive.current ||
          (!activeRef.current && !allowHidden) ||
          !latest.current?.controlling ||
          !expectedLease ||
          latest.current.leaseId !== expectedLease ||
          (latest.current.documentId ?? latest.current.navigationId) !== expectedDocument
        ) {
          if (alive.current)
            setNotice(t("Browser input was not sent because the page or control changed."));
          return;
        }
        try {
          await request("browser.input", {
            ...entry.params,
            requestId,
            leaseId: expectedLease,
            ...(documentId ? { documentId } : {}),
          });
          scheduleInputFrame();
        } catch (cause) {
          await inputFailed(errorText(cause));
        }
      })
      .finally(() => {
        queuedInputs.current--;
      });
  };
  const frameCurrent =
    !frame ||
    !state ||
    (frame.documentId && state.documentId
      ? frame.documentId === state.documentId
      : frame.navigationId === state.navigationId);
  // A held page dialog blocks the page; the Host refuses page input until it is answered.
  const canInput =
    active &&
    !!state?.open &&
    !!state.controlling &&
    !state.dialog &&
    !busy &&
    frameCurrent &&
    !inputBlocked;
  const canPageInput = canInput && !selecting;
  // The native page takes no input while an agent conversation holds its control.
  const agentHolds = !!native?.agent && state?.heldBy?.kind === "session" && !state.controlling;
  const canUseHistory = active && !busy && (native ? !agentHolds : canPageInput);
  const navigateHistory = (direction: "back" | "forward") => {
    if (!canUseHistory) return;
    if (native) void action(() => embedded.history(direction));
    else queueInput({ kind: "history", direction });
  };
  const pasteText = (event: ClipboardEvent) => {
    if (!canPageInput) return;
    const text = event.clipboardData.getData("text/plain");
    if (!text) return;
    event.preventDefault();
    queueText(text);
  };
  /** Queues long text in Host-sized pieces, all of them or none. */
  const queueText = (text: string) => {
    const free = BROWSER_INPUT_QUEUE_LIMIT - queuedInputs.current;
    const chunks = browserTextBatch(text, free);
    if (chunks) {
      for (const chunk of chunks) queueInput({ kind: "text", text: chunk });
    } else if (free <= 0) {
      setError(t("Browser input queue is full. Wait for pending actions, then try again."));
    } else {
      setError(
        t("Paste at most {p0} characters at a time.", {
          p0: formatNumber(free * BROWSER_INPUT_TEXT_LIMIT),
        }),
      );
    }
  };
  const inputDisabledReason = state?.dialog
    ? undefined
    : browserInputDisabledReason({ busy, state, frameCurrent, inputBlocked, selecting });
  wheelHandler.current = (event) => {
    const preview = previewImage.current?.closest(".host-browser-preview");
    if (
      !canPageInput ||
      (actualSize &&
        preview &&
        ((event.deltaY && preview.scrollHeight > preview.clientHeight) ||
          (event.deltaX && preview.scrollWidth > preview.clientWidth)) &&
        document.activeElement !== previewImage.current &&
        document.activeElement !== inputReceiver.current)
    )
      return;
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? (frame?.height ?? 720) : 1;
    const modifiers = browserModifiers(event);
    queueInput({
      kind: "scroll",
      x: Math.max(-2000, Math.min(2000, event.deltaX * unit)),
      y: Math.max(-2000, Math.min(2000, event.deltaY * unit)),
      ...(modifiers.length ? { modifiers } : {}),
    });
  };
  useEffect(() => {
    const element = previewImage.current;
    if (!element) return;
    const handle = (event: WheelEvent) => wheelHandler.current(event);
    element.addEventListener("wheel", handle, { passive: false });
    return () => element.removeEventListener("wheel", handle);
  }, [Boolean(frame), native, selecting]);
  const setupRequired = state?.runtime?.installed === false;
  const validUrl = !!resolveBrowserAddress(url, searchSettings);

  /** Runs a viewport or appearance change on the native page, which needs no frame afterwards. */
  const nativeRequest = async (method: string, params?: Record<string, unknown>) => {
    if (method === "browser.frame") return;
    await ensureControl();
    return request(method, params);
  };
  const menuRequest = native ? nativeRequest : request;

  const openWebsite = async (target = url.trim(), allowNative = true) => {
    const resolved = resolveBrowserAddress(target, searchSettings);
    if (!resolved || selecting) return;
    if (allowNative && canUseNative(resolved)) {
      // The toolbar already says who holds it and offers to take over.
      if (agentHolds) return;
      let shown = true;
      if (native) await embedded.navigate(resolved);
      else shown = await openNative(resolved, "always");
      if (shown) {
        setUrl((draft) => (draft.trim() === target ? resolved : draft));
        rememberBrowserUrl(resolved);
        return;
      }
    }
    const current = latest.current ?? (await request("browser.status"));
    if (!current) return;
    if (current.runtime?.installed === false) {
      embedded.leave();
      throw new Error(t("Set up the browser on this computer, then open your website."));
    }
    await ensureControl();
    if (
      await request("browser.open", {
        url: resolved,
        ...(isTauri() && !roomSubject ? { preview: true } : {}),
      })
    ) {
      embedded.leave();
      setUrl((draft) => (draft.trim() === target ? resolved : draft));
      rememberBrowserUrl(resolved);
      if (!current.open && !(await request("browser.resize", openingViewport()))) return;
      const result = await request("browser.frame");
      if (result?.data) {
        inputBlockedRef.current = false;
        setInputBlocked(false);
      }
    }
  };
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- drives the Host Browser connection to a request delivered from another window, once per request ID
  useEffect(() => {
    // Reason: an explicit request (chat link) reaches the visible, idle panel once; the
    // ledger keeps remounts, dock moves and window reloads from replaying it.
    if (
      !active ||
      busy ||
      pending.current ||
      !navigation ||
      !consumeBrowserNavigation(navigation.id)
    )
      return;
    const target = navigation.url;
    void action(async () => {
      if (!validBrowserHome(target)) throw new Error(t("Use an HTTP or HTTPS address."));
      setUrl(target);
      // An annotation in progress keeps its draft; the address waits for an explicit Open.
      if (selecting) throw new Error(t("Finish selection"));
      await openWebsite(target);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, busy, navigation?.id]);

  // The page follows the panel only from the Host's starting size or the size this panel gave it.
  // Any other size was chosen by someone else, such as an agent testing a phone layout, and stays.
  const followsPanel =
    fitsPanel &&
    (sameBrowserViewport(state?.viewport, fittedViewport) ||
      sameBrowserViewport(state?.viewport, BROWSER_VIEWPORT_PRESETS[0]));
  const resizeToPanel = (viewport: BrowserViewport) => {
    setFittedViewport(viewport);
    void action(async () => {
      // A page that refuses the size keeps its own and is shown scaled; the user lost nothing.
      if (await request("browser.resize", viewport).catch(() => undefined))
        await request("browser.frame");
    });
  };
  useBrowserFitViewport(followsPanel && canPageInput && !error && !native, stage, (viewport) => {
    if (
      sameBrowserViewport(viewport, latest.current?.viewport) ||
      // Asked before and the Host kept another size; asking again would only reload the page.
      sameBrowserViewport(viewport, fittedViewport)
    )
      return true;
    if (pending.current || queuedInputs.current || pressedPointer.current) return false;
    resizeToPanel(viewport);
    return true;
  });

  const { errorSummary, statusTone, statusLabel } = browserStatusPresentation({
    state,
    error,
    busy,
    setupRequired,
  });
  const nativeShown = !!native && !selecting;
  // The native page shows its own dialog while it is on screen.
  const pageDialog = hostFeatures.dialog && !nativeShown ? state?.dialog : undefined;
  // The native preview covers everything below the toolbar, tooltips included.
  const tooltipSide = nativeShown ? "top" : undefined;
  const shownLimitation = nativeShown ? undefined : limitation;
  const selectionHint = t(
    "Point at an element and click to select. Page actions are blocked. Use arrow keys and Enter on the preview; Escape cancels.",
  );

  return (
    <section
      className="host-tool-panel host-browser-panel"
      aria-label={t("Shared host browser")}
      aria-busy={busy}
      onPointerDownCapture={(event) => {
        if (event.button !== 3 && event.button !== 4) return;
        event.preventDefault();
        event.stopPropagation();
        navigateHistory(event.button === 3 ? "back" : "forward");
      }}
      onAuxClickCapture={(event) => {
        if (event.button === 3 || event.button === 4) event.preventDefault();
      }}
      onKeyDownCapture={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (
          !selecting &&
          (event.key === "F6" ||
            ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "l"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          addressInput.current?.focus();
          addressInput.current?.select();
          return;
        }
        if (
          event.key === "BrowserBack" ||
          event.key === "BrowserForward" ||
          (event.altKey &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.shiftKey &&
            (event.key === "ArrowLeft" || event.key === "ArrowRight"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat)
            navigateHistory(
              event.key === "BrowserBack" || event.key === "ArrowLeft" ? "back" : "forward",
            );
          return;
        }
        if (
          event.key === "Escape" &&
          selecting &&
          !(event.target instanceof Element && event.target.closest("[data-dialog-popover]"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          cancelSelection();
        }
      }}
    >
      <Heading size="item" className="sr-only">
        {t("Shared host browser")}
        {hostLabel && hostLabel !== t("This computer") ? `, ${hostLabel}` : ""}
      </Heading>
      <div
        {...surfaceAttributes(
          { variant: "workspace-panel", frame: "pane", edge: "block-end" },
          "host-browser-bar",
        )}
      >
        <form
          className="host-browser-toolbar"
          aria-label={t("Open a website")}
          onSubmit={(event) => {
            event.preventDefault();
            void action(openWebsite);
          }}
        >
          <StatusDot
            data-browser-status-dot=""
            tone={nativeShown && !error ? "success" : statusTone}
            appearance="solid"
            size="md"
            title={
              agentHolds
                ? t("An agent is using this page.")
                : nativeShown && !error
                  ? embedded.title || t("Live page")
                  : statusLabel
            }
          />
          <Button
            motion="none"
            type="button"
            variant="ghost"
            iconOnly
            label={t("Back")}
            tooltipSide={tooltipSide}
            disabled={!canUseHistory}
            disabledReason={inputDisabledReason}
            onClick={() => navigateHistory("back")}
          >
            <ArrowLeft className="icon-sm" aria-hidden />
          </Button>
          <Button
            motion="none"
            type="button"
            variant="ghost"
            iconOnly
            label={t("Forward")}
            tooltipSide={tooltipSide}
            disabled={!canUseHistory}
            disabledReason={inputDisabledReason}
            onClick={() => navigateHistory("forward")}
          >
            <ArrowRight className="icon-sm" aria-hidden />
          </Button>
          <BrowserAddressInput
            inputRef={addressInput}
            url={url}
            busy={busy}
            selecting={selecting}
            setupRequired={
              setupRequired && !canUseNative(resolveBrowserAddress(url, searchSettings) ?? "")
            }
            validUrl={validUrl}
            searchEnabled={searchSettings.engine !== "disabled"}
            tooltipSide={tooltipSide}
            onChange={setUrl}
          />
          <Button
            motion="none"
            type="button"
            variant="ghost"
            iconOnly
            label={native ? t("Reload") : !state && error ? t("Retry") : t("Refresh frame")}
            tooltipSide={tooltipSide}
            disabled={busy || (native ? agentHolds : !state?.open && (!!state || !error))}
            disabledReason={
              busy
                ? t("Working on the host…")
                : agentHolds
                  ? t("Take control to use this page.")
                  : t("Open a website")
            }
            onClick={() =>
              void action(async () => {
                if (native) {
                  await embedded.reload();
                  return;
                }
                const current = latest.current ?? (await request("browser.status"));
                const result = current?.open ? await request("browser.frame") : undefined;
                if (result?.data) {
                  inputBlockedRef.current = false;
                  setInputBlocked(false);
                }
              })
            }
          >
            <RefreshCw className="icon-sm" aria-hidden />
          </Button>
        </form>
        <div className="host-browser-view-actions" role="toolbar" aria-label={t("Browser")}>
          {native && !native.agent ? (
            <Button
              type="button"
              variant="ghost"
              iconOnly
              label={t("Shared host browser")}
              tooltipSide={tooltipSide}
              disabled={busy}
              disabledReason={t("Working on the host…")}
              onClick={() => void action(async () => openWebsite(await embedded.location(), false))}
            >
              <Globe className="icon-sm" aria-hidden />
            </Button>
          ) : (
            <>
              {agentHolds ? (
                // In the toolbar, because a bar over the page would resize it under the agent.
                <Button
                  type="button"
                  size="sm"
                  tooltip={t("An agent is using this page.")}
                  tooltipSide={tooltipSide}
                  disabled={busy}
                  disabledReason={t("Working on the host…")}
                  onClick={() => void action(() => request("browser.claim", { takeover: true }))}
                >
                  {t("Take control")}
                </Button>
              ) : native ? null : (
                <BrowserLiveToggle
                  live={live}
                  open={!!state?.open}
                  busy={busy}
                  selecting={selecting}
                  targetFps={nativeStream ? state?.liveFps : undefined}
                  onToggle={() => setLive((value) => !value)}
                />
              )}
              {agentHolds ? null : (
                <Button
                  motion="none"
                  type="button"
                  variant="ghost"
                  iconOnly
                  label={
                    selecting ? t("Cancel selection") : t("Select element and add to composer")
                  }
                  tooltipDetails={selecting ? [selectionHint] : undefined}
                  tooltipSide={tooltipSide}
                  pressed={selecting}
                  disabled={
                    !selecting &&
                    (!sessionId ||
                      !annotationsAllowed ||
                      (native ? busy || !state?.open : !canInput || !frame?.navigationId))
                  }
                  disabledReason={
                    selecting
                      ? undefined
                      : !annotationsAllowed
                        ? t(
                            "Browser selections can be attached only on this conversation's project host.",
                          )
                        : (inputDisabledReason ??
                          t("Select a conversation and refresh the frame first."))
                  }
                  onClick={
                    selecting
                      ? cancelSelection
                      : () =>
                          void action(async () => {
                            await inputQueue.current.catch(() => {});
                            if (inputFrameTimer.current) {
                              clearTimeout(inputFrameTimer.current);
                              inputFrameTimer.current = undefined;
                            }
                            // Selection happens on a picture of the page, which needs control.
                            if (native) await ensureControl();
                            const fresh = await request("browser.frame");
                            if (!fresh?.navigationId) return;
                            const result = await request("browser.annotation.start", {
                              navigationId: fresh.navigationId,
                            });
                            if (!result?.annotationId || !result.navigationId) return;
                            mode.current = {
                              id: result.annotationId,
                              navigationId: result.navigationId,
                            };
                            setSelecting(true);
                            setNotice("");
                            setSelection(undefined);
                          })
                  }
                >
                  {selecting ? (
                    <X className="icon-sm" aria-hidden />
                  ) : (
                    <CursorMagicSelection className="icon-sm" aria-hidden />
                  )}
                </Button>
              )}
              {selection || captures.length ? (
                <Button
                  ref={selectionTrigger}
                  type="button"
                  variant="ghost"
                  iconOnly
                  label={t("Selected browser element")}
                  tooltipSide={tooltipSide}
                  aria-haspopup="dialog"
                  aria-expanded={selectionOpen}
                  selected={selectionOpen}
                  onClick={() => setSelectionOpen((value) => !value)}
                >
                  <MessageSquarePlus className="icon-sm" aria-hidden />
                </Button>
              ) : null}
              {/* Page size and preview scale share one menu, labelled with the current size. */}
              {active && !agentHolds && state?.open && state.viewport ? (
                <BrowserViewportMenu
                  viewport={state.viewport}
                  fitted={native ? !state.viewportEmulated : followsPanel}
                  onFit={() => {
                    setFitChoice(true);
                    if (native) {
                      void action(() => nativeRequest("browser.resize", { fit: true }));
                      return;
                    }
                    const viewport = elementViewport(stage.current);
                    if (viewport) resizeToPanel(viewport);
                  }}
                  onFixedSize={() => setFitChoice(false)}
                  disabled={native ? busy : !canPageInput}
                  disabledReason={inputDisabledReason}
                  actualSize={actualSize}
                  canScale={!native && !!frame}
                  onActualSizeChange={setActualSize}
                  colorScheme={state.colorScheme}
                  onColorSchemeChange={
                    hostFeatures.appearance
                      ? (colorScheme: BrowserColorScheme) =>
                          void action(async () => {
                            await menuRequest("browser.appearance", { colorScheme });
                            await menuRequest("browser.frame");
                          }).catch(() => {})
                      : undefined
                  }
                  action={action}
                  request={menuRequest}
                />
              ) : null}
            </>
          )}
          {frame || native || selection || captures.length > 0 ? (
            <DecisionAssistTrigger<{ targetKey: string }>
              kind="visual"
              iconOnly
              size="sm"
              label={t("Review UI regressions")}
              tooltipSide={tooltipSide}
              cwd={hostTarget.kind === "local" ? undefined : cwd}
              machineId={hostTarget.kind === "machine" ? hostTarget.machineId : undefined}
              scopeKey={`${cwd}:${hostToolTargetKey(hostTarget)}:${state?.navigationId ?? (native ? embedded.address() || url : state?.url || url)}`}
              buildDraft={() => {
                const targetUrl = native ? embedded.address() || url : state?.url || url;
                const targetKey = state?.navigationId ?? targetUrl;
                return {
                  ...buildVisualAssistDraft({
                    surface: "browser",
                    targetLabel: targetUrl,
                    dimensions: frame ? { width: frame.width, height: frame.height } : undefined,
                    colorScheme: state?.colorScheme,
                    issues: [error, limitation?.message ?? "", notice],
                    annotationComment: comment,
                    labels: {
                      passNoRegression: t("Mark visual check passed"),
                      investigateLayout: t("Flag layout or clipping issue"),
                      investigateThemeContrast: t("Flag theme or contrast issue"),
                      captureFollowupTask: t("Prepare UI follow-up note"),
                    },
                  }),
                  snapshot: { targetKey },
                };
              }}
              onApply={(choiceId, snapshot) => {
                const liveTargetKey =
                  state?.navigationId ?? (native ? embedded.address() || url : state?.url || url);
                if (snapshot && snapshot.targetKey !== liveTargetKey) return;
                if (choiceId === "pass_no_regression") {
                  setNotice(t("UI regression review passed."));
                  return;
                }
                const note =
                  choiceId === "investigate_layout"
                    ? t("Check layout, spacing, or clipping regression on this view.")
                    : choiceId === "investigate_theme_contrast"
                      ? t("Check theme token, color, or contrast regression on this view.")
                      : t("Follow up on UI issue observed in this view.");
                setComment((current) => (current.trim() ? `${current}\n${note}` : note));
                if (selection || captures.length) setSelectionOpen(true);
                else setNotice(note);
              }}
            />
          ) : null}
        </div>
        {busy ? (
          <Progress
            compact
            tone="neutral"
            className="host-browser-progress"
            aria-label={t("Working on the host…")}
          />
        ) : null}
      </div>
      <LiveText
        className="sr-only"
        text={[
          statusLabel,
          agentHolds ? t("An agent is using this page.") : "",
          notice,
          selecting ? selectionHint : "",
        ]
          .filter(Boolean)
          .join(", ")}
      />
      {setupRequired && !native ? (
        <Text
          as="section"
          size="caption"
          tone="inherit"
          leading="inherit"
          className="host-browser-setup"
          aria-label={t("Browser setup required")}
        >
          <Text size="inherit" tone="inherit" weight="medium" leading="inherit" as="strong">
            {t("Browser setup required")}
          </Text>
          <Button
            motion="none"
            type="button"
            disabled={busy}
            loading={!!state?.runtime?.installing}
            loadingLabel={t("Installing browser…")}
            onClick={() => void action(() => request("browser.setup"))}
          >
            {t("Set up host browser")}
          </Button>
        </Text>
      ) : null}
      <div className="host-browser-workspace" data-has-selection={Boolean(selection)}>
        <div ref={stage} {...surfaceAttributes({ radius: "none" }, "host-browser-stage")}>
          {(error && !selectionOpen) || pageDialog || shownLimitation ? (
            <div
              {...surfaceAttributes(
                {
                  variant: "floating",
                  frame: "pane",
                  edge: "all",
                  radius: "popup",
                  elevation: "floating",
                },
                "host-browser-messages",
              )}
              data-in-flow={nativeShown ? true : undefined}
            >
              {error && !selectionOpen ? (
                <InlineError className="host-browser-error" details={error}>
                  {errorSummary}
                </InlineError>
              ) : null}
              {pageDialog ? (
                <BrowserDialogBar
                  key={pageDialog.id}
                  dialog={pageDialog}
                  canAnswer={!!state?.controlling && !!state.leaseId}
                  disabledReason={
                    state?.controlling && state.leaseId
                      ? undefined
                      : browserControlUnavailableReason(state)
                  }
                  onAnswer={async (accept, promptText) => {
                    await request("browser.dialog", {
                      dialogId: pageDialog.id,
                      accept,
                      ...(promptText === undefined ? {} : { promptText }),
                    });
                    if (latest.current?.open) await request("browser.frame");
                  }}
                />
              ) : null}
              {shownLimitation ? (
                <Alert
                  tone={shownLimitation.details ? "warning" : "info"}
                  extra={
                    shownLimitation.details ? (
                      <ErrorDetails
                        title={shownLimitation.message}
                        detail={shownLimitation.details}
                      />
                    ) : undefined
                  }
                >
                  {shownLimitation.message}
                </Alert>
              ) : null}
            </div>
          ) : null}
          {native && !selecting ? (
            <EmbeddedBrowserSurface
              id={native.id}
              visible={active}
              title={embedded.title}
              onFailure={() => {
                embedded.leave();
                setError(t("Browser unavailable"));
                void action(() => openWebsite(embedded.address(), false));
              }}
            />
          ) : frame ? (
            <div
              className="host-tool-preview host-browser-preview"
              data-actual-size={actualSize}
              style={
                {
                  "--host-browser-aspect": frame.width / frame.height,
                  "--host-browser-width": `${frame.width}px`,
                } as CSSProperties
              }
            >
              <div className="host-browser-surface" data-selecting={selecting}>
                <img
                  ref={previewImage}
                  src={frame.src}
                  alt={t("Shared host browser")}
                  {...surfaceAttributes(
                    { focusRing: "inset" },
                    canInput ? "host-browser-frame host-frame-interactive" : "host-browser-frame",
                  )}
                  style={canPageInput && cursor ? { cursor } : undefined}
                  draggable={false}
                  tabIndex={canInput ? 0 : -1}
                  role={selecting ? "button" : undefined}
                  aria-label={
                    selecting ? t("Select an element in the host browser preview") : undefined
                  }
                  onKeyDown={(event) => {
                    if (!canInput || event.nativeEvent.isComposing) return;
                    if (!selecting) {
                      const key = browserKeyInput(event);
                      if (key) {
                        event.preventDefault();
                        queueInput(key);
                      } else if (
                        event.key.length === 1 &&
                        ((!event.ctrlKey && !event.altKey && !event.metaKey) ||
                          event.getModifierState("AltGraph"))
                      ) {
                        event.preventDefault();
                        queueInput({ kind: "text", text: event.key });
                      }
                      return;
                    }
                    const delta = (
                      {
                        ArrowUp: [0, -10],
                        ArrowDown: [0, 10],
                        ArrowLeft: [-10, 0],
                        ArrowRight: [10, 0],
                      } as Record<string, number[]>
                    )[event.key];
                    if (delta) {
                      event.preventDefault();
                      inspectHover({
                        x: Math.max(0, Math.min(frame.width - 1, pointer.current.x + delta[0])),
                        y: Math.max(0, Math.min(frame.height - 1, pointer.current.y + delta[1])),
                      });
                    } else if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      void action(() => request("browser.annotation.select", pointer.current));
                    }
                  }}
                  onPaste={pasteText}
                  onContextMenu={(event) => {
                    if (canPageInput) event.preventDefault();
                  }}
                  onCompositionEnd={(event) => {
                    if (canPageInput && event.data) queueInput({ kind: "text", text: event.data });
                  }}
                  onPointerDown={(event) => {
                    if (!canPageInput || event.button > 2) return;
                    const box = event.currentTarget.getBoundingClientRect();
                    if (!box.width || !box.height) return;
                    const x = Math.max(
                      0,
                      Math.min(
                        frame.width - 1,
                        ((event.clientX - box.left) * frame.width) / box.width,
                      ),
                    );
                    const y = Math.max(
                      0,
                      Math.min(
                        frame.height - 1,
                        ((event.clientY - box.top) * frame.height) / box.height,
                      ),
                    );
                    const button = ["left", "middle", "right"][event.button];
                    const previous = lastClick.current;
                    const document = frame.documentId ?? frame.navigationId;
                    const count =
                      previous?.button === button &&
                      previous.document === document &&
                      event.timeStamp - previous.at <= 500 &&
                      Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 4
                        ? (previous.count % 3) + 1
                        : 1;
                    lastClick.current = {
                      x: event.clientX,
                      y: event.clientY,
                      button,
                      document,
                      at: event.timeStamp,
                      count,
                    };
                    const clickCount = count > 1 ? count : undefined;
                    event.currentTarget.focus({ preventScroll: true });
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                    pressedPointer.current = {
                      x,
                      y,
                      button,
                      ...(clickCount ? { clickCount } : {}),
                    };
                    suppressClick.current = event.button === 0;
                    const modifiers = browserModifiers(event);
                    queueInput({
                      kind: "pointer",
                      action: "down",
                      ...pressedPointer.current,
                      ...(modifiers.length ? { modifiers } : {}),
                    });
                  }}
                  onPointerMove={(event) => {
                    const click = lastClick.current;
                    if (click && Math.hypot(event.clientX - click.x, event.clientY - click.y) > 4)
                      lastClick.current = undefined;
                    if (canPageInput) {
                      const box = event.currentTarget.getBoundingClientRect();
                      if (!box.width || !box.height) return;
                      const x = Math.max(
                        0,
                        Math.min(
                          frame.width - 1,
                          ((event.clientX - box.left) * frame.width) / box.width,
                        ),
                      );
                      const y = Math.max(
                        0,
                        Math.min(
                          frame.height - 1,
                          ((event.clientY - box.top) * frame.height) / box.height,
                        ),
                      );
                      if (pressedPointer.current)
                        pressedPointer.current = { ...pressedPointer.current, x, y };
                      const modifiers = browserModifiers(event);
                      queueInput({
                        kind: "pointer",
                        action: "move",
                        x,
                        y,
                        ...(modifiers.length ? { modifiers } : {}),
                      });
                      return;
                    }
                    if (!selecting || !canInput) return;
                    const box = event.currentTarget.getBoundingClientRect();
                    if (box.width && box.height)
                      inspectHover({
                        x: Math.max(
                          0,
                          Math.min(
                            frame.width - 1,
                            ((event.clientX - box.left) * frame.width) / box.width,
                          ),
                        ),
                        y: Math.max(
                          0,
                          Math.min(
                            frame.height - 1,
                            ((event.clientY - box.top) * frame.height) / box.height,
                          ),
                        ),
                      });
                  }}
                  onPointerUp={(event) => {
                    const pressed = pressedPointer.current;
                    pressedPointer.current = undefined;
                    if (pressed) {
                      const box = event.currentTarget.getBoundingClientRect();
                      const x = box.width
                        ? Math.max(
                            0,
                            Math.min(
                              frame.width - 1,
                              ((event.clientX - box.left) * frame.width) / box.width,
                            ),
                          )
                        : pressed.x;
                      const y = box.height
                        ? Math.max(
                            0,
                            Math.min(
                              frame.height - 1,
                              ((event.clientY - box.top) * frame.height) / box.height,
                            ),
                          )
                        : pressed.y;
                      const modifiers = browserModifiers(event);
                      queueInput(
                        {
                          kind: "pointer",
                          action: "up",
                          ...pressed,
                          x,
                          y,
                          ...(modifiers.length ? { modifiers } : {}),
                        },
                        true,
                      );
                      if (event.currentTarget.hasPointerCapture?.(event.pointerId))
                        event.currentTarget.releasePointerCapture(event.pointerId);
                      inputReceiver.current?.focus({ preventScroll: true });
                    }
                  }}
                  onPointerCancel={() => {
                    lastClick.current = undefined;
                    const pressed = pressedPointer.current;
                    pressedPointer.current = undefined;
                    if (pressed) queueInput({ kind: "pointer", action: "up", ...pressed }, true);
                  }}
                  onLostPointerCapture={() => {
                    const pressed = pressedPointer.current;
                    pressedPointer.current = undefined;
                    if (pressed) queueInput({ kind: "pointer", action: "up", ...pressed }, true);
                  }}
                  onBlur={() => {
                    const pressed = pressedPointer.current;
                    pressedPointer.current = undefined;
                    if (pressed) queueInput({ kind: "pointer", action: "up", ...pressed }, true);
                  }}
                  onPointerLeave={() => {
                    hoverActive.current = false;
                    hoverVersion.current++;
                    setHover(undefined);
                  }}
                  onClick={(event) => {
                    if (suppressClick.current) {
                      suppressClick.current = false;
                      return;
                    }
                    if (!canInput) return;
                    if (selecting && captures.length >= 8) {
                      setError(t("Remove a selection before capturing another element."));
                      return;
                    }
                    const box = event.currentTarget.getBoundingClientRect();
                    if (!box.width || !box.height) return;
                    const x = Math.max(
                      0,
                      Math.min(
                        frame.width - 1,
                        ((event.clientX - box.left) * frame.width) / box.width,
                      ),
                    );
                    const y = Math.max(
                      0,
                      Math.min(
                        frame.height - 1,
                        ((event.clientY - box.top) * frame.height) / box.height,
                      ),
                    );
                    event.preventDefault();
                    pointer.current = { x, y };
                    if (selecting)
                      void action(() => request("browser.annotation.select", { x, y }));
                    else queueInput({ kind: "click", x, y });
                  }}
                />
                <canvas
                  ref={previewCanvas}
                  className="host-browser-live-canvas"
                  aria-hidden
                  hidden
                />
                <TextareaField
                  ref={inputReceiver}
                  fieldClassName="host-browser-input-receiver"
                  label={t("Direct browser input")}
                  hideLabel
                  tabIndex={-1}
                  onPaste={pasteText}
                  onKeyDown={(event) => {
                    if (!canPageInput || event.nativeEvent.isComposing) return;
                    const key = browserKeyInput(event);
                    if (!key) return;
                    event.preventDefault();
                    queueInput(key);
                  }}
                  onInput={(event) => {
                    const target = event.currentTarget;
                    if (
                      !canPageInput ||
                      (event.nativeEvent as InputEvent).isComposing ||
                      !target.value
                    )
                      return;
                    if (completedComposition.current === target.value) {
                      completedComposition.current = "";
                      target.value = "";
                      return;
                    }
                    queueText(target.value);
                    target.value = "";
                  }}
                  onCompositionEnd={(event) => {
                    if (canPageInput && event.data) {
                      completedComposition.current = event.data;
                      queueInput({ kind: "text", text: event.data });
                      setTimeout(() => {
                        completedComposition.current = "";
                      }, 0);
                    }
                    event.currentTarget.value = "";
                  }}
                />
                {selecting && (hover ?? selection?.element)?.boxModel
                  ? Object.entries((hover ?? selection!.element).boxModel!).map(
                      ([part, bounds]) => (
                        <span
                          key={part}
                          className="host-browser-box-model"
                          data-part={part}
                          aria-hidden
                          style={
                            {
                              "--inspector-inline-start": `${(bounds.x / frame.width) * 100}%`,
                              "--inspector-block-start": `${(bounds.y / frame.height) * 100}%`,
                              "--inspector-inline-size": `${(bounds.width / frame.width) * 100}%`,
                              "--inspector-block-size": `${(bounds.height / frame.height) * 100}%`,
                            } as CSSProperties
                          }
                        />
                      ),
                    )
                  : null}
                {selecting &&
                  (hover ?? selection?.element)?.layout?.childBounds?.map((bounds, index) => (
                    <span
                      key={`child-${index}`}
                      className="host-browser-box-model host-browser-child-bound"
                      aria-hidden
                      style={
                        {
                          "--inspector-inline-start": `${(bounds.x / frame.width) * 100}%`,
                          "--inspector-block-start": `${(bounds.y / frame.height) * 100}%`,
                          "--inspector-inline-size": `${(bounds.width / frame.width) * 100}%`,
                          "--inspector-block-size": `${(bounds.height / frame.height) * 100}%`,
                        } as CSSProperties
                      }
                    />
                  ))}
                {selecting
                  ? [selection?.element, hover].map((element, index) =>
                      element ? (
                        <span
                          key={index}
                          className="host-browser-highlight"
                          data-selected={index === 0}
                          style={
                            {
                              "--inspector-inline-start": `${(element.bounds.x / frame.width) * 100}%`,
                              "--inspector-block-start": `${(element.bounds.y / frame.height) * 100}%`,
                              "--inspector-inline-size": `${(element.bounds.width / frame.width) * 100}%`,
                              "--inspector-block-size": `${(element.bounds.height / frame.height) * 100}%`,
                            } as CSSProperties
                          }
                        >
                          {index === 1 ? (
                            <Text
                              as="span"
                              size="caption"
                              tone="primary"
                              leading="snug"
                              truncate
                              className="host-browser-highlight-label"
                              data-align={element.bounds.x > frame.width / 2 ? "end" : "start"}
                            >
                              {element.tag}
                              {element.text ? `, ${element.text}` : ""},{" "}
                              {Math.round(element.bounds.width)} ×{" "}
                              {Math.round(element.bounds.height)}
                              {element.layout?.display === "flex" ||
                              element.layout?.display === "grid"
                                ? `, ${element.layout.display}`
                                : ""}
                            </Text>
                          ) : null}
                        </span>
                      ) : null,
                    )
                  : null}
              </div>
            </div>
          ) : (
            <BrowserStartPage
              disabled={busy || selecting || (setupRequired && !nativeAvailable)}
              disabledReason={
                busy
                  ? t("Working on the host…")
                  : selecting
                    ? t("Finish selecting an element first.")
                    : t("Set up the browser above to start previewing websites.")
              }
              onOpen={(target) => {
                setUrl(target);
                void action(() => openWebsite(target));
              }}
              description={
                state?.open
                  ? t("Refresh the frame to view this page.")
                  : setupRequired
                    ? t("Set up the browser above to start previewing websites.")
                    : t("Open a website above to see its preview here.")
              }
            />
          )}
        </div>
      </div>
      {active && (selection || captures.length > 0) && selectionOpen ? (
        <Popover
          anchor={selectionTrigger}
          side="top"
          align="end"
          width={360}
          kind="dialog"
          aria-label={t("Selected browser element")}
          data-dialog-popover
          autoFocus
          variant="panel"
          className="host-browser-selection-popover bycoda-arc"
          onDismiss={(reason) =>
            reason === "escape" ? closeSelectionReview() : setSelectionOpen(false)
          }
        >
          <PanelHeader
            title={t("Selected browser element")}
            closeLabel={t("Close")}
            onClose={closeSelectionReview}
          />
          <section
            {...surfaceAttributes(
              { variant: "page", radius: "none" },
              "host-browser-side-section host-browser-selection",
            )}
            aria-label={t("Selected browser element")}
          >
            {selection ? (
              <>
                <OverflowTooltip
                  label={`${selection.element.tag}${selection.element.text ? `, ${selection.element.text}` : ""}`}
                >
                  <Text as="p" leading="inherit" className="host-browser-target">
                    {selection.element.tag}
                    {selection.element.text ? `, ${selection.element.text}` : ""}
                    {`, ${Math.round(selection.element.bounds.width)} × ${Math.round(selection.element.bounds.height)}`}
                    {selection.element.role ? `, ${selection.element.role}` : ""}
                  </Text>
                </OverflowTooltip>
                <TextareaField
                  label={t("Explain the selected element")}
                  value={comment}
                  maxLength={4000}
                  onChange={(event) => setComment(event.target.value)}
                  disabled={busy}
                />
              </>
            ) : null}
            {captures.map((capture, index) => (
              <div key={capture.id} className="host-tool-actions">
                <TextareaField
                  label={`${t("Selection")} ${index + 1}`}
                  value={capture.comment}
                  maxLength={4000}
                  onChange={(event) =>
                    setCaptures((items) =>
                      items.map((item) =>
                        item.id === capture.id ? { ...item, comment: event.target.value } : item,
                      ),
                    )
                  }
                />
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      if (mode.current)
                        await request("browser.annotation.clear", { captureId: capture.id });
                      setCaptures((items) => items.filter((item) => item.id !== capture.id));
                    }).catch(() => {})
                  }
                >
                  {t("Remove selection")}
                </Button>
              </div>
            ))}
            {selection ? (
              <BrowserInspectorNavigation
                element={selection.element}
                disabled={!canInput}
                disabledReason={inputDisabledReason}
                onTraverse={(direction, ancestorIndex) =>
                  void action(() =>
                    request("browser.annotation.traverse", {
                      nodeId: selection.element.nodeId,
                      direction,
                      ...(ancestorIndex === undefined ? {} : { ancestorIndex }),
                      replaceCaptureId: selection.id,
                    }),
                  ).catch(() => {})
                }
              />
            ) : null}
            <div className="host-tool-actions">
              {selection && captures.length < 8 ? (
                <Button
                  disabled={!canInput}
                  disabledReason={inputDisabledReason}
                  onClick={() => {
                    setCaptures((items) => [
                      ...items.filter((item) => item.id !== selection.id),
                      { id: selection.id, comment },
                    ]);
                    setSelection(undefined);
                    setComment("");
                    setSelectionOpen(false);
                  }}
                >
                  {t("Keep selection and select another")}
                </Button>
              ) : null}
              <Button
                motion="none"
                type="button"
                variant="primary"
                disabled={!canInput || uncertainDelivery}
                disabledReason={
                  inputDisabledReason ??
                  t("Check whether the earlier delivery arrived before adding again.")
                }
                onClick={() => {
                  if (selection) {
                    setCaptures((items) => [
                      ...items.filter((item) => item.id !== selection.id),
                      { id: selection.id, comment },
                    ]);
                    setSelection(undefined);
                  }
                  void action(async () => {
                    if (!composerSessionId || !sessionId) return;
                    const items = [
                      ...captures,
                      ...(selection ? [{ id: selection.id, comment }] : []),
                    ];
                    for (const item of items) {
                      const result = await request("browser.annotation.read", {
                        captureId: item.id,
                      });
                      if (!result?.selection || result.selection.id !== item.id)
                        throw new Error(
                          t("Selection expired. Refresh the frame and select the element again."),
                        );
                      try {
                        await attachBrowserSelectionAcrossWindows(
                          cwd,
                          composerSessionId,
                          sessionId,
                          result.selection,
                          item.comment,
                          composerWindow,
                        );
                      } catch (cause) {
                        if (cause instanceof BrowserDraftDeliveryUncertainError)
                          setUncertainDelivery(true);
                        throw cause;
                      }
                      setCaptures((current) =>
                        current.filter(
                          (capture) => capture.id !== item.id || capture.comment !== item.comment,
                        ),
                      );
                      if (selection?.id === item.id) {
                        setSelection(undefined);
                        setComment("");
                      }
                    }
                    const newerDraft = currentCaptures.current.some(
                      (capture) =>
                        !items.some(
                          (item) => item.id === capture.id && item.comment === capture.comment,
                        ),
                    );
                    if (!newerDraft) cancelSelection();
                    setNotice(t("Added to composer. Review the attachment and send when ready."));
                  });
                }}
              >
                {error ? t("Retry adding selection") : t("Add selection to composer")}
              </Button>
              {selection ? (
                <Button
                  motion="none"
                  type="button"
                  variant="ghost"
                  disabled={!canInput}
                  disabledReason={inputDisabledReason}
                  onClick={() =>
                    void action(async () => {
                      await request("browser.annotation.clear", { captureId: selection.id });
                      setSelection(undefined);
                      setSelectionOpen(false);
                      setHover(undefined);
                      setComment("");
                    })
                  }
                >
                  {t("Remove selection")}
                </Button>
              ) : null}
            </div>
            {error ? (
              <Text as="div" size="caption" tone="inherit" leading="inherit">
                <InlineError className="host-browser-target" details={error}>
                  {errorSummary}
                </InlineError>
              </Text>
            ) : null}
            {uncertainDelivery ? (
              <Button variant="ghost" onClick={() => setUncertainDelivery(false)}>
                {t("I checked the target composer")}
              </Button>
            ) : null}
            {selection ? (
              <Disclosure summary={t("Details")} size="sm">
                <BrowserAnnotationDetails annotation={selection} />
              </Disclosure>
            ) : null}
          </section>
        </Popover>
      ) : null}
    </section>
  );
}
