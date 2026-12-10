import { Button } from "../../../shared/ui/Button";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { lazy, Suspense, useEffect, useLayoutEffect, useState } from "react";
import {
  finishOnboarding,
  OPEN_ONBOARDING_EVENT,
  shouldShowOnboarding,
  type OnboardingContext,
} from "../model/onboarding";
import { OPEN_USAGE_GUIDE_EVENT } from "../model/usageGuide";
import {
  highlightTourSteps,
  markHighlightSeen,
  pendingHighlights,
  syncHighlightBaseline,
  type FeatureHighlight,
} from "../model/featureHighlights";
import {
  recordTourProgress,
  saveTourRecord,
  START_TOUR_EVENT,
  tourResumeStep,
  type TourKind,
} from "../model/tourState";
import { firstRunTourSteps } from "../model/tourSteps";
import { configureFileAccess } from "../../../platform/tauri/fileAccess";
import { describeLocalError } from "../../connections/public/remoteFailure";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { t } from "../../../shared/i18n";
import { startPolicyUpdatesFromCurrent } from "../../../shared/lib/policyUpdates";
import type { GuidedTourOutcome } from "./GuidedTour";

const OnboardingDialog = lazy(() => import("./OnboardingDialog"));
const UsageGuideDialog = lazy(() => import("./UsageGuideDialog"));
const GuideHub = lazy(() => import("./GuideHub"));
const GuidedTour = lazy(() => import("./GuidedTour"));

/** Where the guide is: the hub, a topic's quick tour, or one step's "Show me" spotlight. */
type GuideView =
  | { view: "hub"; topic?: string }
  | { view: "tour"; topic: string }
  | { view: "spotlight"; topic: string; step: string };

/** The guided tour on screen: the first-run walkthrough or the "What's new" highlights. */
type ActiveTour =
  | { kind: "first-run"; start?: string }
  | { kind: "whats-new"; highlights: FeatureHighlight[] };

export function OnboardingHost({
  context,
  onImported,
  onOpenProject,
  projectCwd,
}: {
  context: OnboardingContext;
  onImported: () => void;
  onOpenProject: (path: string) => void;
  projectCwd: string;
}) {
  const [freshInstall] = useState(() => shouldShowOnboarding(context));
  const [open, setOpen] = useState(freshInstall);
  const [guide, setGuide] = useState<GuideView | null>(null);
  const [tour, setTour] = useState<ActiveTour | null>(null);
  const [accessError, setAccessError] = useState("");
  const [accessBusy, setAccessBusy] = useState(false);
  const setupAccess = () => {
    setAccessBusy(true);
    setAccessError("");
    void configureFileAccess()
      .catch((error) =>
        setAccessError(describeLocalError(error, t("Could not set up file access."))),
      )
      .finally(() => setAccessBusy(false));
  };
  // Native storage owns the decision, including migration of existing installs, and its
  // approval lock deduplicates StrictMode and concurrent windows. Ask only once Quick setup
  // and the guide are closed: those dialogs mount later and would cover the consent dialog
  // until its native deadline expires.
  const accessReady = !open && !guide;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Asks the native file-access consent once setup and the guide close; native storage owns the decision.
  useEffect(() => {
    if (accessReady) setupAccess();
  }, [accessReady]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Records a fresh installation's policy baseline in storage before the first paint so no "policies changed" notice flashes.
  useLayoutEffect(() => {
    if (freshInstall) startPolicyUpdatesFromCurrent();
  }, [freshInstall]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Holds the window listeners that open setup, the guide and tours while mounted.
  useEffect(() => {
    // Record existing installations too: deleting their last project isn't a first run.
    if (!freshInstall) finishOnboarding();
    // A fresh install starts "What's new" from this version; an update keeps older entries pending.
    syncHighlightBaseline();
    const show = () => {
      setGuide(null);
      setTour(null);
      setOpen(true);
    };
    const showGuide = () => {
      setOpen(false);
      setTour(null);
      setGuide({ view: "hub" });
    };
    const showTour = (event: Event) => {
      const kind: TourKind = (event as CustomEvent<TourKind>).detail;
      if (kind === "whats-new") {
        const highlights = pendingHighlights();
        if (highlights.length === 0) return;
        setTour({ kind, highlights });
      } else {
        setTour({ kind: "first-run", start: tourResumeStep() });
      }
      setGuide(null);
    };
    window.addEventListener(OPEN_ONBOARDING_EVENT, show);
    window.addEventListener(OPEN_USAGE_GUIDE_EVENT, showGuide);
    window.addEventListener(START_TOUR_EVENT, showTour);
    return () => {
      window.removeEventListener(OPEN_ONBOARDING_EVENT, show);
      window.removeEventListener(OPEN_USAGE_GUIDE_EVENT, showGuide);
      window.removeEventListener(START_TOUR_EVENT, showTour);
    };
  }, [freshInstall]); // The boot context is evaluated once per window.

  const endTour = (outcome: GuidedTourOutcome) => {
    if (tour?.kind === "first-run") {
      if (outcome.type === "completed") saveTourRecord("completed");
      else if (outcome.type === "skipped") saveTourRecord("skipped");
      else if (outcome.type === "paused") recordTourProgress("paused", outcome.stepId);
      // Nothing to point at: do not offer it again in a state where it cannot work.
      else recordTourProgress("later");
    }
    setTour(null);
  };
  const tourSteps = tour
    ? tour.kind === "first-run"
      ? firstRunTourSteps()
      : highlightTourSteps(tour.highlights)
    : [];

  const content = accessError ? (
    <Modal
      title={t("File access")}
      onClose={() => setAccessError("")}
      footer={
        <ModalActions>
          <Button loading={accessBusy} onClick={setupAccess} variant="secondary" type="button">
            {t("Retry")}
          </Button>
        </ModalActions>
      }
    >
      <ErrorNotice
        variant="banner"
        title={t("Could not set up file access.")}
        detail={accessError}
      />
    </Modal>
  ) : guide?.view === "tour" ? (
    <Suspense fallback={null}>
      <UsageGuideDialog
        tourId={guide.topic}
        projectCwd={projectCwd}
        onClose={() => setGuide(null)}
      />
    </Suspense>
  ) : guide?.view === "spotlight" ? (
    <Suspense fallback={null}>
      <UsageGuideDialog
        tourId={guide.topic}
        stepId={guide.step}
        projectCwd={projectCwd}
        // A fix that opens another window ends the visit; otherwise return to the guide.
        onClose={(reason) =>
          setGuide(reason === "action" ? null : { view: "hub", topic: guide.topic })
        }
      />
    </Suspense>
  ) : guide?.view === "hub" ? (
    <Suspense fallback={null}>
      <GuideHub
        projectCwd={projectCwd}
        initialTopic={guide.topic}
        onClose={() => setGuide(null)}
        onStartTour={(topic) =>
          setGuide({ view: "tour", topic: typeof topic === "string" ? topic : "chat" })
        }
        onShowStep={(topic, step) => setGuide({ view: "spotlight", topic, step })}
      />
    </Suspense>
  ) : open ? (
    <Suspense fallback={null}>
      <OnboardingDialog
        onImported={onImported}
        onOpenProject={onOpenProject}
        onFinish={() => {
          finishOnboarding();
          setOpen(false);
        }}
      />
    </Suspense>
  ) : tour ? (
    <Suspense fallback={null}>
      <GuidedTour
        // A new run (for example "What's new" right after the first-run tour) starts fresh.
        key={tour.kind}
        steps={tourSteps}
        startStepId={tour.kind === "first-run" ? tour.start : undefined}
        projectCwd={projectCwd}
        onStepShown={(id) => {
          if (tour.kind === "whats-new") markHighlightSeen(id);
          else recordTourProgress("paused", id);
        }}
        onEnd={endTour}
      />
    </Suspense>
  ) : null;

  return content;
}
