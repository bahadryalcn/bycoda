import { classicAccent } from "./crewCodeColor";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { reachWhenClipped } from "./crewLabelFocus";
import {
  canvasWorkerEnabled,
  subscribeCanvasWorkerEnabled,
} from "../../../shared/lib/canvas-worker/host";
import {
  createCrewCanvasHost,
  CREW_RENDERER_ID,
  CLASSIC_CREW_WORKER_QUALIFIED,
} from "./crewCanvasHost";
const crewWorkerSnapshot = () => canvasWorkerEnabled(CREW_RENDERER_ID);
import { Button } from "../../../shared/ui/Button";
import { valueHash } from "../../../shared/lib/valueHash";
import { useT } from "../../../shared/i18n";
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { shouldRunLoop } from "../../../shared/lib/animationGate";
import {
  useDecorativeMotionEnabled,
  useBackgroundMotionVisible,
} from "../../settings/public/decorativeMotion";
import {
  createCodeArtPainter,
  loadCrewSignLogo,
  CODE_WIDTH,
  CODE_HEIGHT,
  CREW_TOP,
  SIGN_HEIGHT,
  SIGN_TOP,
  type TeaPose,
  type CodeArtPainter,
} from "./crewCodeArt";
import {
  loadCrewGrowthEnabled,
  subscribeCrewGrowthEnabled,
  loadCrewTheme,
  subscribeCrewTheme,
} from "../../settings/public/settings";
import { crewCharge } from "./starWarsCrew";
import { useTypingHold } from "./crewTypingHold";
import { riggedCrewTheme } from "./crewThemes";
import "./CrewScene.css";
import "./crewClassicColor.css";
import { useShellSessionsSelector } from "../model/sessionsStore";
import type { Session } from "../model/session";
import {
  crewAge,
  createCrewSeatsSelector,
  previewCrewSeats,
  sameCrewSeats,
  type CrewSeat,
} from "../model/crewActivity";
import {
  type CrewAgeState,
  type CrewRole,
  crewMotionAt,
  converseWithNeighbours,
  applySmokingBreak,
  applyConversationMood,
  applyIdleLife,
} from "./crewMotion";
import { crewLayout } from "./crewLayout";
import { Meter } from "../../../shared/ui/Meter";
import { starWarsLayout } from "./starWarsLayout";

/** Six staggered tea sips, with long still intervals and no body movement. */
export function crewActionAt(id: number, elapsed: number): TeaPose {
  const phase = elapsed - 1500 - id * 5500;
  if (phase < 0) return "idle";
  const moment = phase % 36000;
  if (moment < 180) return "sip-low";
  if (moment < 360) return "sip-lift";
  if (moment < 540) return "sip-high";
  if (moment < 2100) return "sip";
  if (moment < 2300) return "sip-high";
  if (moment < 2500) return "sip-lift";
  if (moment < 2700) return "sip-low";
  return "idle";
}

/** How long a crew member takes to grow (or shrink, after compaction) into the next stage. */
const AGE_CHANGE_MS = 900;

type SceneProps = {
  /** Appearance preview only; never changes the saved crew settings. */
  preview?: {
    theme: ReturnType<typeof loadCrewTheme>;
    growth: boolean;
    /** A design that is not applied yet decides this itself, reduced motion included. */
    motion?: boolean;
  };
  className?: string;
  variant?: "hero" | "background";
  /** The session whose crew this is; without one every uncle sits. */
  sessionId?: string;
  /** The pane's own copy; remote panes are not in the shell store. */
  session?: Session;
  /** A reply is streaming in the pane: keep the last pose and run no paint timer. */
  paused?: boolean;
  /** Previews and tests: this many seats work (lead, advisor, then subagents). */
  workingCount?: number;
  /** Previews and tests: an explicit crew. */
  crew?: readonly CrewSeat[];
};
/**
 * Narrowest label box in scene units. Dense crews leave less neighbour spacing than this, so the
 * name wraps inside a readable column instead of collapsing to an ellipsis or a negative width.
 */
const MIN_LABEL_WIDTH = 40;

type SeatLabel = {
  id: number;
  role: CrewRole;
  working: boolean;
  x: number;
  y: number;
  width: number;
};

/** Reserve headwear and movement room above each age, including a fading older figure. */
function labelHeight(stage: number, working: boolean, id: number): number {
  const seated = stage === 3 ? [196, 204, 214, 202, 202, 204][id % 6] : [90, 145, 200][stage];
  return seated + (working ? [20, 36, 48, 54][stage] : 0) + 8;
}

/** Gap kept between the classic sign's lower edge and any label, in scene units. */
const SIGN_LABEL_GAP = 4;

/**
 * How far a label may rise above its anchor: its own height (-100%), but never past the sign.
 * Labels are sized in CSS pixels while the scene scales, so the limit is expressed in `cqh` of
 * the label layer (a size container covering the whole scene) and holds at every width.
 */
export function labelLift(anchorY: number, withSign: boolean): string {
  if (!withSign) return "-100%";
  const room = ((SIGN_TOP + SIGN_HEIGHT + SIGN_LABEL_GAP - anchorY) / CODE_HEIGHT) * 100;
  return `max(-100%, ${room.toFixed(3)}cqh)`;
}

function roleText(role: CrewRole, t: ReturnType<typeof useT>): string {
  return role === "lead" ? t("Main agent") : role === "advisor" ? t("Advisor") : t("Subagent");
}

/** Keyed by session so standing, arrival and clock state can never leak between sessions. */
export function CrewScene(props: SceneProps) {
  return <CrewStage key={props.sessionId ?? ""} {...props} />;
}

function CrewStage({
  preview,
  className = "",
  variant = "hero",
  sessionId,
  session,
  paused = false,
  workingCount: previewCount,
  crew: previewCrew,
}: SceneProps) {
  const t = useT();
  const storedTheme = useSyncExternalStore(subscribeCrewTheme, loadCrewTheme, loadCrewTheme);
  const theme = preview?.theme ?? storedTheme;
  const rigged = riggedCrewTheme(theme);
  const workerEnabled = useSyncExternalStore(
    subscribeCanvasWorkerEnabled,
    crewWorkerSnapshot,
    crewWorkerSnapshot,
  );
  // The shell list changes with every non-text update of any session. The selector reads only
  // this crew's sessions, and an equal seat tuple keeps its identity, so the scene re-renders
  // when a seat changes rather than on every update of any session.
  const [seatsOf] = useState(createCrewSeatsSelector);
  const crew = useShellSessionsSelector(
    (sessions) =>
      previewCrew ??
      (previewCount !== undefined
        ? previewCrewSeats(previewCount)
        : seatsOf(
            sessionId,
            session ? [session, ...sessions.filter((item) => item.id !== session.id)] : sessions,
          )),
    sameCrewSeats,
  );
  // Off: everyone is an uncle, whatever their context.
  const storedGrowthEnabled = useSyncExternalStore(
    subscribeCrewGrowthEnabled,
    loadCrewGrowthEnabled,
    loadCrewGrowthEnabled,
  );
  const growthEnabled = preview?.growth ?? storedGrowthEnabled;
  const showCharge = rigged ? growthEnabled : !growthEnabled;
  const ageOf = (seat: CrewSeat | undefined) =>
    growthEnabled ? crewAge(seat?.context) : crewAge(undefined);
  const crewKey = crew
    .map((seat) => {
      const age = ageOf(seat);
      return `${seat.role}/${seat.working}/${age.stage}/${Math.round(age.growth * 20)}/${showCharge ? crewCharge(seat.context)?.toFixed(2) : ""}`;
    })
    .join(";");
  const crewRef = useRef(crew);
  const ageOfRef = useRef(ageOf);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the latest seats and age rule in refs for the painter loop, which runs outside render
  useLayoutEffect(() => {
    crewRef.current = crew;
    ageOfRef.current = ageOf;
  });
  /** Last drawn stage per seat and when it changed, for the growth cross-fade. */
  const ages = useRef<{ stage: number; from?: number; changedAt: number }[]>([]);
  const [artStatus, setArtStatus] = useState<"loading" | "ready" | "error">("loading");
  const [artRetry, setArtRetry] = useState(0);
  useEffect(() => {
    let live = true;
    setArtStatus("loading");
    void (rigged ? rigged.load() : loadCrewSignLogo()).then(
      () => {
        if (live) setArtStatus("ready");
      },
      () => {
        if (live) setArtStatus("error");
      },
    );
    return () => {
      live = false;
    };
  }, [rigged, artRetry]);
  const workingCount = crew.filter((seat) => seat.working).length;
  const standing = useRef<number[]>(Array(6).fill(0));
  const arrivals = useRef<number[]>(Array(6).fill(1));
  const displayedCount = useRef(6);
  // Read by the painter loop only; the layouts ignore it today, so a resize must not rebuild the painter.
  const viewportWidth = useRef(1280);
  const [labels, setLabels] = useState<SeatLabel[]>([]);
  const container = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const still = useRef<HTMLCanvasElement>(null);
  /** `paintedFor` is the motion/seat state of the last paint, so a paused scene still draws a changed state once. */
  const painter = useRef<{ draw: CodeArtPainter; paintedFor: string | null } | null>(null);
  const startedAt = useRef<number | null>(null);
  const savedMotion = useDecorativeMotionEnabled();
  const enabled = preview?.motion ?? savedMotion;
  const windowVisible = useBackgroundMotionVisible();
  // Typing holds the last frame like a streaming reply does: the scene keeps its pose, only the
  // motion timer and repaints stop, and it resumes a moment after the last key.
  const typing = useTypingHold();
  const held = typing || paused;
  const [running, setRunning] = useState(false);
  const frame = rigged
    ? variant === "background"
      ? 100
      : 50
    : variant === "background"
      ? 200
      : 120;
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    // WebView may defer the first observer callback: use the current bounds until it arrives.
    const bounds = element.getBoundingClientRect();
    let intersects =
      typeof IntersectionObserver === "undefined" ||
      (bounds.width > 0 &&
        bounds.height > 0 &&
        bounds.bottom > 0 &&
        bounds.top < window.innerHeight);
    const update = () => {
      viewportWidth.current = element.clientWidth || 1280;
      setRunning(
        shouldRunLoop({
          enabled,
          windowVisible,
          documentHidden: document.hidden,
          visible: intersects,
          sized: element.clientWidth > 0 && element.clientHeight > 0,
        }),
      );
    };
    const intersection =
      typeof IntersectionObserver === "undefined"
        ? null
        : new IntersectionObserver(([entry]) => {
            intersects = entry.isIntersecting;
            update();
          });
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    intersection?.observe(element);
    resize?.observe(element);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("resize", update);
    update();
    return () => {
      intersection?.disconnect();
      resize?.disconnect();
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("resize", update);
    };
  }, [enabled, windowVisible]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- owns painter/worker resources; only the art, renderer, theme, growth and variant rebuild them, never window and element visibility, pause or seat percent
  useEffect(() => {
    const surface = canvas.current;
    if (!surface) return;
    const draw = rigged
      ? rigged.createPainter(surface)
      : workerEnabled && CLASSIC_CREW_WORKER_QUALIFIED
        ? createCrewCanvasHost(surface)
        : createCodeArtPainter(surface);
    painter.current = { draw, paintedFor: null };
    return () => {
      draw.dispose?.();
      painter.current = null;
    };
  }, [artStatus, rigged, growthEnabled, variant, workerEnabled]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- schedules the retained painter from the existing motion gates and wall clock
  useEffect(() => {
    const instance = painter.current;
    // The retained painter is not rebuilt for motion or seat changes: a paused scene skips
    // only when this exact state was already drawn.
    const stateKey = `${running}/${crewKey}`;
    if (!instance || (held && instance.paintedFor === stateKey)) return;
    const { draw } = instance;
    let previous: number | undefined;
    let previousLabels: number | undefined;
    let lastFrame = performance.now();
    /** Draws one frame; `live` false draws the still pose. Returns whether every
     * standing, arrival and growth transition has reached its target. */
    const paint = (elapsed: number, live = running): boolean => {
      const seats = crewRef.current;
      const seatWorking = (id: number) => seats[id]?.working === true;
      const now = performance.now();
      const step = live ? Math.min(1, (now - lastFrame) / 600) : 1;
      let settled = true;
      lastFrame = now;
      // Cached SVG joints run at 20/10 Hz; the heavier code art stays at 8/5 Hz.
      // Both use this shared clock and skip unchanged frames.
      const expressionTime = Math.floor(elapsed / frame) * frame;
      displayedCount.current = Math.max(displayedCount.current, seats.length, 6);
      const activity = Array.from({ length: displayedCount.current }, (_, id) => {
        const target = seatWorking(id) ? 1 : 0;
        const current = standing.current[id] ?? (id >= 6 ? 1 : 0);
        standing.current[id] =
          target > current ? Math.min(target, current + step) : Math.max(target, current - step);
        const arrival = arrivals.current[id] ?? 0;
        const arrivalStep = live ? step * 0.65 : 1;
        arrivals.current[id] =
          id < 6
            ? 1
            : target
              ? Math.min(1, arrival + arrivalStep)
              : Math.max(0, arrival - arrivalStep);
        const goal = ageOfRef.current(seats[id]);
        let record = ages.current[id];
        if (!record) record = ages.current[id] = { stage: goal.stage, changedAt: -Infinity };
        else if (record.stage !== goal.stage)
          record = ages.current[id] = { stage: goal.stage, from: record.stage, changedAt: now };
        // Quantized to the expression clock, like every other motion value.
        const change = live
          ? Math.min(1, (Math.floor((now - record.changedAt) / frame) * frame) / AGE_CHANGE_MS)
          : 1;
        if (
          standing.current[id] !== target ||
          (id >= 6 && arrivals.current[id] !== target) ||
          change < 1
        )
          settled = false;
        const age: CrewAgeState =
          change < 1 && record.from !== undefined
            ? {
                stage: goal.stage,
                growth: Math.round(goal.growth * 20) / 20,
                from: record.from,
                change,
              }
            : { stage: goal.stage, growth: Math.round(goal.growth * 20) / 20 };
        return {
          ...crewMotionAt(
            id,
            expressionTime,
            id >= 6 ? 1 : standing.current[id],
            live && !!target && arrivals.current[id] > 0.95,
          ),
          arrival: arrivals.current[id],
          role: seats[id]?.role ?? ("subagent" as CrewRole),
          working: !!target,
          charge: rigged
            ? crewCharge(seats[id]?.context, growthEnabled)
            : !growthEnabled
              ? crewCharge(seats[id]?.context)
              : undefined,
          age,
        };
      });
      while (
        displayedCount.current > Math.max(6, seats.length) &&
        arrivals.current[displayedCount.current - 1] === 0
      )
        displayedCount.current--;
      activity.length = displayedCount.current;
      const layout = (rigged ? starWarsLayout : crewLayout)(
        displayedCount.current,
        viewportWidth.current,
      );
      if (live)
        converseWithNeighbours(
          activity,
          layout.filter((place) => seatWorking(place.id)),
          expressionTime,
        );
      activity.forEach((state, id) => {
        applyConversationMood(state, id, expressionTime, live && seatWorking(id));
        if (!rigged) applySmokingBreak(state, id, expressionTime, live);
        applyIdleLife(state, id, expressionTime, live);
      });
      // A working uncle stands and never sips; a seated one only sips tea or smokes.
      const actions = Array.from({ length: displayedCount.current }, (_, id) =>
        activity[id].working || activity[id].stand > 0 || activity[id].smoking
          ? ("idle" as const)
          : crewActionAt(id, elapsed),
      );
      const shown: SeatLabel[] = layout
        .filter((place) => place.id < 6 || (activity[place.id]?.arrival ?? 0) > 0.95)
        .map((place) => {
          const state = activity[place.id];
          const age = state.age!;
          const character = rigged?.character(place.id, state.role);
          // Labels stay above the full action, including Yoda's airborne pose.
          const height = character
            ? character.headroom + (character.id === "yoda" ? 32 : 8)
            : Math.max(
                labelHeight(age.stage, !!state.working, place.id),
                labelHeight(age.from ?? age.stage, !!state.working, place.id),
              );
          const neighbours = layout.filter((other) => other.id !== place.id);
          const spacing = Math.min(...neighbours.map((other) => Math.abs(other.x - place.x)));
          return {
            id: place.id,
            role: state.role!,
            working: !!state.working,
            x: Math.round(place.x),
            y: Math.round(place.y - height * place.scale),
            width: Math.min(
              Math.max(spacing - 8, MIN_LABEL_WIDTH),
              2 * place.x,
              2 * (CODE_WIDTH - place.x),
            ),
          };
        });
      const labelSignature = valueHash(shown);
      if (labelSignature !== previousLabels) {
        previousLabels = labelSignature;
        setLabels(shown);
      }
      const steamTime = live ? expressionTime : 0;
      const signature = valueHash([actions, activity, steamTime]);
      if (signature === previous) return settled;
      previous = signature;
      draw(actions, activity, viewportWidth.current, steamTime);
      instance.paintedFor = stateKey;
      return settled;
    };
    if (!running) {
      paint(0);
      return;
    }
    startedAt.current = startedAt.current ?? performance.now();
    const start = startedAt.current;
    // Behind a conversation, idle life only plays while someone works: an idle crew
    // finishes sitting down, draws its still pose and keeps no timer until the crew
    // changes (crewKey). The hero on an empty session keeps its idle life.
    const idle = variant === "background" && !crewRef.current.some((seat) => seat.working);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      timer = undefined;
      const settled = paint(performance.now() - start);
      // While a reply streams the pane repaints constantly: draw one pose, then hold it.
      if (held) return;
      if (idle && settled && !draw.busy?.()) paint(0, false);
      // Expressions are quantized to `frame`; behind a conversation one tick per frame is enough.
      else timer = setTimeout(tick, variant === "background" ? frame : frame / 2);
    };
    tick();
    return () => {
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [running, crewKey, frame, artStatus, rigged, growthEnabled, variant, held, workerEnabled]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- swaps the filtered live canvas for an equal still while typing: software compositing re-runs the CSS drop-shadow rim on every page frame, and a plain canvas costs nothing
  useEffect(() => {
    const root = container.current;
    const frozen = still.current;
    // The worker host hides the original canvas and shows a clone: draw whichever is visible.
    const live = [...(root?.querySelectorAll<HTMLCanvasElement>("canvas") ?? [])].find(
      (surface) => surface !== frozen && surface.style.display !== "none",
    );
    const context = frozen?.getContext("2d");
    if (!typing || !root || !live || !frozen || !context) return;
    // shortcut: the rim is baked in canvas pixels, so its blur is not scaled with the scene's
    // CSS width (up to about 1.2x thinner than the live filter), and only while typing.
    context.clearRect(0, 0, frozen.width, frozen.height);
    context.filter = getComputedStyle(live).filter || "none";
    context.drawImage(live, 0, 0, frozen.width, frozen.height);
    context.filter = "none";
    root.dataset.still = "true";
    return () => {
      delete root.dataset.still;
    };
  }, [typing, artStatus, rigged, growthEnabled, variant, workerEnabled]);
  return (
    <div
      ref={container}
      className={`crew-scene crew-scene--${variant} ${className}`}
      data-variant={variant}
      data-theme={theme}
      data-art-status={artStatus}
      data-motion={running ? "running" : "still"}
      data-working-count={workingCount}
      role={variant === "hero" ? "group" : undefined}
      aria-label={
        variant === "hero"
          ? theme === "star-wars"
            ? t(
                "Star Wars crew: Obi-Wan leads and Yoda advises. {p0} crew members, {p1} working. Color and meters show context usage, not task progress.",
                { p0: crew.length, p1: workingCount },
              )
            : theme === "lotr"
              ? t(
                  "Lord of the Rings crew: Gandalf leads and Sauron advises. {p0} crew members, {p1} working. Color and meters show context usage, not task progress.",
                  { p0: crew.length, p1: workingCount },
                )
              : theme === "matrix"
                ? t(
                    "Matrix crew: Neo leads and Morpheus advises. {p0} crew members, {p1} working. Meters show context usage, not task progress.",
                    { p0: crew.length, p1: workingCount },
                  )
                : !growthEnabled
                  ? t(
                      "{p0} crew members beneath the bycoda sign; {p1} working. Binary code art with color and meters showing context usage, not task progress.",
                      { p0: crew.length, p1: workingCount },
                    )
                  : t(
                      "{p0} crew members beneath the bycoda sign: the main agent, the advisor and subagents; {p1} working and standing. Monochrome binary code art.",
                      { p0: crew.length, p1: workingCount },
                    )
          : undefined
      }
      aria-hidden={variant === "background" ? true : undefined}
    >
      {rigged && (
        <div className="crew-scene__theme-title" aria-hidden="true">
          <span>{rigged.title}</span>
          <small>{t("Agent crew")}</small>
        </div>
      )}
      <div className="crew-scene__stage">
        {rigged && artStatus !== "ready" && (
          <div className="crew-scene__status" role="status">
            {artStatus === "loading" ? (
              t("Loading crew…")
            ) : (
              <Button
                variant="ghost"
                type="button"
                onClick={() => setArtRetry((value) => value + 1)}
              >
                {t("Retry loading crew")}
              </Button>
            )}
          </div>
        )}
        <canvas
          key="code-art-layout-v2"
          ref={canvas}
          width={CODE_WIDTH}
          height={CODE_HEIGHT}
          aria-hidden="true"
        />
        <canvas
          ref={still}
          className="crew-scene__still"
          width={CODE_WIDTH}
          height={CODE_HEIGHT}
          aria-hidden="true"
        />
        <div
          className="crew-scene__labels"
          aria-hidden={variant === "background" ? true : undefined}
        >
          {labels.map((label) => {
            const character = rigged?.character(label.id, label.role);
            const charge = crewCharge(crew[label.id]?.context, rigged ? growthEnabled : true);
            const percent = charge === undefined ? undefined : Math.round(charge * 100);
            const displayName =
              crew[label.id]?.name || (character ? character.name : roleText(label.role, t));
            const text = (
              <span
                key={label.id}
                ref={variant === "hero" ? reachWhenClipped : undefined}
                className="crew-scene__label"
                data-role={label.role}
                data-working={label.working ? "true" : "false"}
                data-age={ageOf(crew[label.id]).stage}
                data-character={character?.id}
                data-charge={showCharge ? (percent ?? "unknown") : undefined}
                style={{
                  insetInlineStart: `${(label.x / CODE_WIDTH) * 100}%`,
                  insetBlockStart: `${((label.y + CREW_TOP) / CODE_HEIGHT) * 100}%`,
                  // Only the classic crew hangs the bycoda sign above the labels.
                  transform: `translate(-50%, ${labelLift(label.y + CREW_TOP, !character)})`,
                  inlineSize: `${(label.width / CODE_WIDTH) * 100}%`,
                }}
              >
                {character || showCharge ? (
                  <>
                    <span className="crew-scene__name">{displayName}</span>
                    {!character && showCharge && (
                      <span className="crew-scene__charge">
                        {percent === undefined ? "—" : `${percent}%`}
                      </span>
                    )}
                    {character && (
                      <span className="crew-scene__detail">
                        {roleText(label.role, t)}
                        {showCharge ? ` · ${percent === undefined ? "—" : `${percent}%`}` : ""}
                      </span>
                    )}
                    {showCharge && (
                      <Meter
                        className="crew-scene__meter"
                        value={percent ?? null}
                        aria-hidden
                        style={
                          {
                            "--meter-fill": character?.accent ?? classicAccent(label.id),
                          } as CSSProperties
                        }
                      />
                    )}
                  </>
                ) : (
                  displayName
                )}
              </span>
            );
            if (variant !== "hero") return text;
            return (
              <OverflowTooltip
                key={label.id}
                label={
                  character
                    ? `${displayName} · ${character.name} · ${roleText(label.role, t)}${growthEnabled ? ` · ${percent === undefined ? t("Context unknown") : t("Context: {p0}%", { p0: percent })}` : ""}`
                    : showCharge
                      ? `${displayName} · ${percent === undefined ? t("Context unknown") : t("Context: {p0}%", { p0: percent })}`
                      : displayName
                }
              >
                {text}
              </OverflowTooltip>
            );
          })}
        </div>
      </div>
    </div>
  );
}
