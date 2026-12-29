import { isTauri } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { formatNumber, t, useLocale } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import {
  STUDIO_SURFACE_IDS,
  type StudioBrowserMode,
  type StudioBrowserVisibility,
  type StudioJob,
  type StudioJobStatus,
  type StudioSettingsPatch,
  type StudioStatusResponse,
  type StudioSurfaceId,
  type StudioTier,
} from "../../../shared/model/host-contracts/studio";
import { StatusBadge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import {
  BookOpen,
  Brain,
  ImagePlus,
  Mic,
  Play,
  SlidersHorizontal,
  Volume2,
  WandSparkles,
  Zap,
} from "../../../shared/ui/icons";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Meter } from "../../../shared/ui/Meter";
import { NumberField } from "../../../shared/ui/NumberField";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Group, Row, Select, SettingsFeedback, Toggle } from "../../../shared/ui/settings";
import {
  cancelPersistentGoogleSignIn,
  cancelStudioJob,
  finishPersistentGoogleSignIn,
  getStudioStatus,
  listStudioBrowserProfiles,
  listStudioJobs,
  startPersistentGoogleSignIn,
  studioSupported,
  updateStudioSettings,
  type StudioBrowserProfile,
} from "../model/studioClient";
import "./studio.css";

const GOOGLE_SIGN_IN_URL = "https://flow.google.com";
const GOOGLE_SIGN_IN_PROFILE_NAME = "Google AI";
const MAX_CREDITS_PER_JOB = 25_000;
const MAX_CREDITS_PER_DAY = 50_000;

type StudioLoadState =
  | { kind: "loading" }
  | { kind: "unsupported" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      status: StudioStatusResponse;
      jobs: StudioJob[];
      profiles: StudioBrowserProfile[];
    };

type SignInState =
  | { status: "idle" }
  | { status: "opening" }
  | { status: "open"; id: string }
  | { status: "saving"; id: string }
  | { status: "cancelling"; id: string };

type BudgetDrafts = {
  perJob: string;
  perDay: string;
  perJobDirty: boolean;
  perDayDirty: boolean;
  perJobError?: string;
  perDayError?: string;
};

const SURFACE_ICONS: Record<StudioSurfaceId, typeof WandSparkles> = {
  "google.gemini.web": Brain,
  "google.flow.video": Play,
  "google.flow.image": ImagePlus,
  "google.flow.music": Volume2,
  "google.musicfx.dj": SlidersHorizontal,
  "google.notebook": BookOpen,
  "google.api.tts": Mic,
  "google.api.media": WandSparkles,
  "local.ffmpeg": Zap,
};

function surfaceLabel(id: StudioSurfaceId): string {
  switch (id) {
    case "google.gemini.web":
      return t("Gemini Web (Deep Think, Deep Research, Canvas)");
    case "google.flow.video":
      return t("Google Flow Video (Omni Flash & Veo Lite)");
    case "google.flow.image":
      return t("Google Flow Image (Nano Banana & Whisk)");
    case "google.flow.music":
      return t("Google Flow Music (Lyria 4)");
    case "google.musicfx.dj":
      return t("MusicFX DJ");
    case "google.notebook":
      return t("Gemini Notebook (Audio Overview)");
    case "google.api.tts":
      return t("Gemini TTS API (v1beta)");
    case "google.api.media":
      return t("Gemini Media API (v1beta)");
    case "local.ffmpeg":
      return t("Local FFmpeg Compose");
  }
}

function isActiveJob(status: StudioJobStatus): boolean {
  return status === "queued" || status === "running" || status === "needs_human";
}

/** Finished with at least one picture or video, the only results a post can hold. */
function hasMediaOutput(job: StudioJob): boolean {
  return (
    job.status === "completed" &&
    job.outputPaths.some((path) => /\.(?:png|jpe?g|webp|mp4|mov|webm)$/i.test(path))
  );
}

function renderJobStatusBadge(status: StudioJobStatus) {
  switch (status) {
    case "needs_human":
      return (
        <StatusBadge status="warning" size="xs">
          {t("Needs input")}
        </StatusBadge>
      );
    case "running":
      return (
        <StatusBadge status="running" size="xs">
          {t("Running")}
        </StatusBadge>
      );
    case "queued":
      return (
        <StatusBadge status="queued" size="xs">
          {t("Queued")}
        </StatusBadge>
      );
    case "completed":
      return (
        <StatusBadge status="done" size="xs">
          {t("Completed")}
        </StatusBadge>
      );
    case "failed":
      return (
        <StatusBadge status="failed" size="xs">
          {t("Failed")}
        </StatusBadge>
      );
    case "cancelled":
      return (
        <StatusBadge status="queued" size="xs">
          {t("Cancelled")}
        </StatusBadge>
      );
  }
}

function parseCreditLimit(raw: string, max: number): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > max) return null;
  return parsed;
}

function mergeProfiles(
  listProfiles: StudioBrowserProfile[] | null,
  statusProfile: StudioStatusResponse["profile"],
): StudioBrowserProfile[] {
  if (listProfiles) return listProfiles;
  return statusProfile ? [statusProfile] : [];
}

/** Social Media Studio screen for Google AI Ultra surfaces, persistent browser sign-in, budgets and jobs. */
export function StudioSettingsSection({
  onAddToLibrary,
}: {
  /** Copies a finished job's pictures and videos to the Social library; rejects with a readable reason. */
  onAddToLibrary?: (jobId: string) => Promise<void>;
}) {
  useLocale();
  const desktop = isTauri();
  const [loadState, setLoadState] = useState<StudioLoadState>({ kind: "loading" });
  const [retry, setRetry] = useState(0);
  const [savingTarget, setSavingTarget] = useState<string | null>(null);
  const [saveProblem, setSaveProblem] = useState("");
  const [signIn, setSignIn] = useState<SignInState>({ status: "idle" });
  const [signInProblem, setSignInProblem] = useState("");
  const [cancellingJobId, setCancellingJobId] = useState<string | null>(null);
  const [libraryCopies, setLibraryCopies] = useState<
    Record<string, { status: "adding" | "added" } | { status: "failed"; reason: string }>
  >({});
  const [budgetDrafts, setBudgetDrafts] = useState<BudgetDrafts>({
    perJob: "150",
    perDay: "2000",
    perJobDirty: false,
    perDayDirty: false,
  });
  const activeSignInIdRef = useRef<string | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads Studio capability, status, jobs, and browser profiles from this computer's Host while mounted; retry re-runs it.
  useEffect(() => {
    if (!desktop) return;
    let active = true;
    setLoadState({ kind: "loading" });
    setSaveProblem("");
    void studioSupported()
      .then(async (supported) => {
        if (!active) return;
        if (!supported) {
          setLoadState({ kind: "unsupported" });
          return;
        }
        const [status, jobsResult, profilesResult] = await Promise.all([
          getStudioStatus(),
          listStudioJobs().catch(() => null),
          listStudioBrowserProfiles().catch(() => null),
        ]);
        if (!active) return;
        setLoadState({
          kind: "ready",
          status,
          jobs: jobsResult ?? status.activeJobs,
          profiles: mergeProfiles(profilesResult?.profiles ?? null, status.profile),
        });
        setBudgetDrafts((current) => ({
          perJob: current.perJobDirty
            ? current.perJob
            : String(status.settings.budget.maxCreditsPerJob),
          perDay: current.perDayDirty
            ? current.perDay
            : String(status.settings.budget.maxCreditsPerDay),
          perJobDirty: current.perJobDirty,
          perDayDirty: current.perDayDirty,
          perJobError: current.perJobDirty ? current.perJobError : undefined,
          perDayError: current.perDayDirty ? current.perDayError : undefined,
        }));
      })
      .catch(() => {
        if (active) {
          setLoadState({
            kind: "error",
            message: t("Could not load Google AI settings."),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [desktop, retry]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Closes an open persistent Google sign-in browser window if this settings section unmounts.
  useEffect(
    () => () => {
      const openId = activeSignInIdRef.current;
      if (openId) {
        activeSignInIdRef.current = null;
        void cancelPersistentGoogleSignIn(openId).catch(() => {});
      }
    },
    [],
  );

  if (!desktop) {
    return (
      <div className="studio-workspace">
        <Group
          id="google-ai-ultra-studio"
          title={t("Google AI")}
          layout="full"
          feedback={
            <SettingsFeedback state="empty">
              {t("Google AI requires the desktop app connected to your local Host.")}
            </SettingsFeedback>
          }
        >
          {null}
        </Group>
      </div>
    );
  }

  if (loadState.kind !== "ready") {
    return (
      <div className="studio-workspace">
        <Group
          id="google-ai-ultra-studio"
          title={t("Google AI")}
          layout="full"
          feedback={
            loadState.kind === "loading" ? (
              <SettingsFeedback state="loading">{t("Loading Google AI…")}</SettingsFeedback>
            ) : loadState.kind === "unsupported" ? (
              <SettingsFeedback state="empty">
                {t("Update bycoda Host on this computer to use Google AI.")}
              </SettingsFeedback>
            ) : (
              <SettingsFeedback
                state="error"
                action={{
                  label: t("Retry"),
                  onClick: () => setRetry((value) => value + 1),
                }}
              >
                {loadState.message}
              </SettingsFeedback>
            )
          }
        >
          {null}
        </Group>
      </div>
    );
  }

  const { status, jobs, profiles } = loadState;
  const { settings, credits, surfaces } = status;
  const busy = savingTarget !== null;
  const busySignIn =
    signIn.status === "opening" || signIn.status === "saving" || signIn.status === "cancelling";

  const savingIndicator = (target: string) =>
    savingTarget === target ? (
      <LoadingText as="span" size="caption" tone="secondary">
        {t("Saving…")}
      </LoadingText>
    ) : null;

  const patchSettings = async (patch: StudioSettingsPatch, target: string) => {
    setSavingTarget(target);
    setSaveProblem("");
    try {
      const updated = await updateStudioSettings(patch);
      const refreshed = await getStudioStatus().catch(() => null);
      setLoadState((current) => {
        if (current.kind !== "ready") return current;
        const nextStatus = refreshed ?? { ...current.status, settings: updated };
        return { ...current, status: nextStatus };
      });
      setBudgetDrafts((current) => ({
        perJob:
          target === "maxCreditsPerJob" || !current.perJobDirty
            ? String(updated.budget.maxCreditsPerJob)
            : current.perJob,
        perDay:
          target === "maxCreditsPerDay" || !current.perDayDirty
            ? String(updated.budget.maxCreditsPerDay)
            : current.perDay,
        perJobDirty: target === "maxCreditsPerJob" ? false : current.perJobDirty,
        perDayDirty: target === "maxCreditsPerDay" ? false : current.perDayDirty,
        perJobError: target === "maxCreditsPerJob" ? undefined : current.perJobError,
        perDayError: target === "maxCreditsPerDay" ? undefined : current.perDayError,
      }));
    } catch {
      setSaveProblem(t("Could not save Google AI settings."));
    } finally {
      setSavingTarget(null);
    }
  };

  const handleStartSignIn = async () => {
    setSignIn({ status: "opening" });
    setSignInProblem("");
    try {
      const { signInId } = await startPersistentGoogleSignIn(
        GOOGLE_SIGN_IN_PROFILE_NAME,
        GOOGLE_SIGN_IN_URL,
      );
      activeSignInIdRef.current = signInId;
      setSignIn({ status: "open", id: signInId });
    } catch {
      setSignIn({ status: "idle" });
      setSignInProblem(t("Could not open the Google sign-in browser window."));
    }
  };

  const handleFinishSignIn = async () => {
    if (signIn.status !== "open") return;
    const signInId = signIn.id;
    setSignIn({ status: "saving", id: signInId });
    setSignInProblem("");
    try {
      const browserState = await finishPersistentGoogleSignIn(signInId);
      activeSignInIdRef.current = null;
      const updatedSettings = await updateStudioSettings({ profileId: signInId }).catch(() => null);
      const refreshed = await getStudioStatus().catch(() => null);
      setLoadState((current) => {
        if (current.kind !== "ready") return current;
        return {
          ...current,
          profiles: browserState.profiles,
          status:
            refreshed ??
            (updatedSettings ? { ...current.status, settings: updatedSettings } : current.status),
        };
      });
      setSignIn({ status: "idle" });
    } catch {
      setSignIn({ status: "open", id: signInId });
      setSignInProblem(
        t("Could not save the Google sign-in profile. Keep the window open and try again."),
      );
    }
  };

  const handleCancelSignIn = async () => {
    if (signIn.status !== "open") return;
    const signInId = signIn.id;
    activeSignInIdRef.current = null;
    setSignIn({ status: "cancelling", id: signInId });
    setSignInProblem("");
    try {
      await cancelPersistentGoogleSignIn(signInId);
    } catch {
      // Best-effort cancellation; clear local sign-in state either way.
    } finally {
      setSignIn({ status: "idle" });
    }
  };

  const commitBudgetLimit = (field: "perJob" | "perDay") => {
    const isPerJob = field === "perJob";
    const max = isPerJob ? MAX_CREDITS_PER_JOB : MAX_CREDITS_PER_DAY;
    const raw = isPerJob ? budgetDrafts.perJob : budgetDrafts.perDay;
    const parsed = parseCreditLimit(raw, max);
    if (parsed === null) {
      const message = t("Enter a whole number between 0 and {p0}.", { p0: formatNumber(max) });
      setBudgetDrafts((current) =>
        isPerJob ? { ...current, perJobError: message } : { ...current, perDayError: message },
      );
      return;
    }
    const existing = isPerJob ? settings.budget.maxCreditsPerJob : settings.budget.maxCreditsPerDay;
    if (parsed === existing) {
      setBudgetDrafts((current) =>
        isPerJob
          ? { ...current, perJob: String(parsed), perJobDirty: false, perJobError: undefined }
          : { ...current, perDay: String(parsed), perDayDirty: false, perDayError: undefined },
      );
      return;
    }
    void patchSettings(
      { budget: isPerJob ? { maxCreditsPerJob: parsed } : { maxCreditsPerDay: parsed } },
      isPerJob ? "maxCreditsPerJob" : "maxCreditsPerDay",
    );
  };

  const handleAddToLibrary = async (jobId: string) => {
    if (!onAddToLibrary) return;
    setLibraryCopies((current) => ({ ...current, [jobId]: { status: "adding" } }));
    try {
      await onAddToLibrary(jobId);
      setLibraryCopies((current) => ({ ...current, [jobId]: { status: "added" } }));
    } catch (error) {
      const reason = errorText(error);
      setLibraryCopies((current) => ({ ...current, [jobId]: { status: "failed", reason } }));
    }
  };

  const handleCancelJob = async (jobId: string) => {
    setCancellingJobId(jobId);
    setSaveProblem("");
    try {
      const updated = await cancelStudioJob(jobId);
      setLoadState((current) => {
        if (current.kind !== "ready") return current;
        return {
          ...current,
          jobs: current.jobs.map((job) =>
            job.id === jobId ? (updated ?? { ...job, status: "cancelled" }) : job,
          ),
        };
      });
    } catch {
      setSaveProblem(t("Could not cancel Studio job."));
    } finally {
      setCancellingJobId(null);
    }
  };

  const profileOptions = [
    { value: "none", label: t("None (isolated session)") },
    ...profiles.map((profile) => ({
      value: profile.id,
      label:
        profile.kind === "persistent" ? t("{p0} (Persistent)", { p0: profile.name }) : profile.name,
    })),
  ];

  const surfaceStatusById = new Map(surfaces.map((entry) => [entry.id, entry]));
  const availableSurfaceCount = surfaces.filter(
    (entry) => settings.surfaces[entry.id] && entry.available,
  ).length;
  const activeProfile =
    profiles.find((profile) => profile.id === settings.profileId) ?? status.profile;

  const creditUsageText =
    credits.dailyLimit > 0
      ? t("{p0} / {p1} credits", {
          p0: formatNumber(credits.usedToday),
          p1: formatNumber(credits.dailyLimit),
        })
      : t("{p0} credits used (unlimited)", {
          p0: formatNumber(credits.usedToday),
        });

  return (
    <div
      id="google-ai-ultra-studio"
      data-setting-id="google-ai-ultra-studio"
      className="studio-workspace"
    >
      <Surface variant="card" padding="lg" radius="card">
        <div className="studio-col">
          <div className="studio-row">
            <div className="studio-row">
              <div className="studio-col">
                <Text as="div" size="heading" weight="semibold">
                  {t("Google AI")}
                </Text>
                <Text size="secondary" tone="secondary">
                  {t(
                    "Allow agents to use Google AI web surfaces, Gemini media APIs, and local FFmpeg composition.",
                  )}
                </Text>
              </div>
            </div>
            <div className="studio-row">
              {savingIndicator("enabled")}
              {signIn.status === "open" ||
              signIn.status === "saving" ||
              signIn.status === "cancelling" ? (
                <>
                  <Button
                    size="sm"
                    variant="primary"
                    loading={signIn.status === "saving"}
                    disabled={busySignIn}
                    onClick={() => void handleFinishSignIn()}
                  >
                    {t("Save sign-in")}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={signIn.status === "cancelling"}
                    disabled={busySignIn}
                    onClick={() => void handleCancelSignIn()}
                  >
                    {t("Cancel")}
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant={activeProfile ? "secondary" : "primary"}
                  loading={signIn.status === "opening"}
                  disabled={busy}
                  onClick={() => void handleStartSignIn()}
                >
                  {t("Sign in with Google AI")}
                </Button>
              )}
              <Toggle
                label={t("Enable Google AI")}
                on={settings.enabled}
                disabled={busy}
                onChange={(next) => void patchSettings({ enabled: next }, "enabled")}
              />
            </div>
          </div>

          {saveProblem ? <SettingsFeedback state="error">{saveProblem}</SettingsFeedback> : null}
          {signInProblem ? (
            <SettingsFeedback state="error">{signInProblem}</SettingsFeedback>
          ) : null}
          {signIn.status === "open" ? (
            <SettingsFeedback state="empty">
              {t("Complete Google sign-in in the opened browser window, then choose Save sign-in.")}
            </SettingsFeedback>
          ) : null}

          <Surface variant="inset" padding="sm" radius="row">
            <div className="studio-col" id="studio-credit-usage">
              <div className="studio-row">
                <Text size="caption" tone="secondary">
                  {t("Today's credit usage")}
                </Text>
                <Text size="caption" weight="medium">
                  {creditUsageText}
                </Text>
              </div>
              {credits.dailyLimit > 0 ? (
                <Meter
                  value={credits.usedToday}
                  min={0}
                  max={credits.dailyLimit}
                  warning={Math.round(credits.dailyLimit * 0.8)}
                  danger={Math.round(credits.dailyLimit * 0.95)}
                  tone="accent"
                  label={t("Today's credit usage")}
                  valueText={creditUsageText}
                />
              ) : null}
            </div>
          </Surface>
        </div>
      </Surface>

      {jobs.length > 0 && (
        <Group title={t("Active & Recent Jobs")} layout="full">
          {jobs.map((job) => {
            const copy = libraryCopies[job.id];
            return (
              <Row
                key={job.id}
                label={surfaceLabel(job.surface)}
                descriptionVisible
                description={job.needsHumanReason ?? job.action}
                feedback={
                  job.error ? (
                    <SettingsFeedback state="error" details={job.error}>
                      {t("Failed")}
                    </SettingsFeedback>
                  ) : copy?.status === "failed" ? (
                    <SettingsFeedback state="error" details={copy.reason}>
                      {t("Could not add this to the Social library.")}
                    </SettingsFeedback>
                  ) : copy?.status === "added" ? (
                    <SettingsFeedback state="success">
                      {t("Added to the Social library.")}
                    </SettingsFeedback>
                  ) : undefined
                }
              >
                {renderJobStatusBadge(job.status)}
                <Text size="caption" tone="secondary">
                  {t("{p0} credits", {
                    p0: formatNumber(job.actualCredits ?? job.estimatedCredits),
                  })}
                </Text>
                {isActiveJob(job.status) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    tone="danger"
                    loading={cancellingJobId === job.id}
                    onClick={() => void handleCancelJob(job.id)}
                  >
                    {t("Cancel")}
                  </Button>
                )}
                {onAddToLibrary && hasMediaOutput(job) && copy?.status !== "added" && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={copy?.status === "adding"}
                    onClick={() => void handleAddToLibrary(job.id)}
                  >
                    {t("Add to Social library")}
                  </Button>
                )}
              </Row>
            );
          })}
        </Group>
      )}

      <Disclosure
        variant="card"
        summary={
          <span className="flex min-w-0 flex-wrap items-baseline gap-x-(--space-2)">
            <span>{t("Google AI settings")}</span>
            <Text as="span" size="caption" tone="muted">
              {t("{p0} of {p1} surfaces available", {
                p0: formatNumber(availableSurfaceCount),
                p1: formatNumber(STUDIO_SURFACE_IDS.length),
              })}
            </Text>
          </span>
        }
      >
        <div className="studio-col pt-(--space-2)">
          <section className="studio-col" aria-label={t("Google AI Surfaces")}>
            <SectionLabel as="h3" count={availableSurfaceCount}>
              {t("Google AI Surfaces")}
            </SectionLabel>
            <ul className="studio-grid">
              {STUDIO_SURFACE_IDS.map((surfaceId) => {
                const surfaceEnabled = settings.surfaces[surfaceId];
                const live = surfaceStatusById.get(surfaceId);
                const label = surfaceLabel(surfaceId);
                const Icon = SURFACE_ICONS[surfaceId];
                const surfaceActive = settings.enabled && surfaceEnabled;
                const unavailableReason =
                  surfaceActive && live && !live.available ? live.reason : "";
                const surfaceSaving = savingIndicator(`surface:${surfaceId}`);
                return (
                  <li key={surfaceId}>
                    <Surface variant="card" padding="md" radius="card">
                      <div className={surfaceActive ? "studio-col" : "studio-col studio-dim"}>
                        <div className="studio-row">
                          <div className="studio-row">
                            <div>
                              <Surface
                                variant="inset"
                                tone={surfaceActive && live?.available ? "accent" : "neutral"}
                                padding="sm"
                                radius="row"
                              >
                                <Icon className="icon-sm" aria-hidden />
                              </Surface>
                            </div>
                            <Text size="secondary" weight="medium">
                              {label}
                            </Text>
                          </div>
                          <Toggle
                            label={label}
                            on={surfaceEnabled}
                            disabled={busy || !settings.enabled}
                            onChange={(next) =>
                              void patchSettings(
                                { surfaces: { [surfaceId]: next } },
                                `surface:${surfaceId}`,
                              )
                            }
                          />
                        </div>
                        {surfaceActive || surfaceSaving ? (
                          <div className="studio-row">
                            {surfaceActive ? (
                              live?.available ? (
                                <StatusBadge status="done" size="xs">
                                  {t("Available")}
                                </StatusBadge>
                              ) : (
                                <StatusBadge status="warning" size="xs">
                                  {t("Unavailable")}
                                </StatusBadge>
                              )
                            ) : null}
                            {surfaceSaving}
                          </div>
                        ) : null}
                        {unavailableReason ? (
                          <Text size="caption" tone="secondary">
                            {unavailableReason}
                          </Text>
                        ) : null}
                      </div>
                    </Surface>
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="studio-grid">
            <Group title={t("Google browser profile")} layout="full">
              <Row id="studio-tier" label={t("Subscription tier")} dependsOn={settings.enabled}>
                {savingIndicator("tier")}
                <Select
                  label={t("Subscription tier")}
                  hideLabel
                  value={settings.tier}
                  disabled={busy}
                  options={[
                    { value: "google_ai_ultra", label: t("Google AI Ultra") },
                    { value: "google_ai_pro", label: t("Google AI Pro") },
                    { value: "google_ai_plus", label: t("Google AI Plus") },
                    { value: "free", label: t("Free") },
                  ]}
                  onChange={(value) => void patchSettings({ tier: value as StudioTier }, "tier")}
                />
              </Row>
              <Row
                id="studio-profile"
                label={t("Google browser profile")}
                dependsOn={settings.enabled}
                controlWidth="wide"
              >
                {savingIndicator("profileId")}
                <div className="studio-row">
                  <Select
                    label={t("Google browser profile")}
                    hideLabel
                    value={settings.profileId ?? "none"}
                    disabled={busy || busySignIn}
                    options={profileOptions}
                    onChange={(value) =>
                      void patchSettings(
                        { profileId: value === "none" ? null : value },
                        "profileId",
                      )
                    }
                  />
                </div>
              </Row>
              <Row
                id="studio-browser-mode"
                label={t("Browser session mode")}
                dependsOn={settings.enabled}
              >
                {savingIndicator("browserMode")}
                <Select
                  label={t("Browser session mode")}
                  hideLabel
                  value={settings.browserMode}
                  disabled={busy}
                  options={[
                    { value: "persistent", label: t("Persistent isolated profile") },
                    { value: "snapshot", label: t("Imported snapshot") },
                    { value: "existing-chrome", label: t("Existing Chrome background tab") },
                  ]}
                  onChange={(value) =>
                    void patchSettings({ browserMode: value as StudioBrowserMode }, "browserMode")
                  }
                />
              </Row>
              <Row
                id="studio-browser-visibility"
                label={t("Browser visibility")}
                dependsOn={settings.enabled}
              >
                {savingIndicator("visibility")}
                <Select
                  label={t("Browser visibility")}
                  hideLabel
                  value={settings.visibility}
                  disabled={busy}
                  options={[
                    { value: "hidden", label: t("Background (hidden)") },
                    { value: "visible", label: t("Visible") },
                  ]}
                  onChange={(value) =>
                    void patchSettings(
                      { visibility: value as StudioBrowserVisibility },
                      "visibility",
                    )
                  }
                />
              </Row>
              <Row
                id="studio-allow-desktop"
                label={t("Allow desktop control")}
                dependsOn={settings.enabled}
                descriptionVisible
                description={t(
                  "Keep off to run Studio in the background browser without touching your mouse or keyboard.",
                )}
              >
                {savingIndicator("allowDesktop")}
                <Toggle
                  label={t("Allow desktop control")}
                  on={settings.allowDesktop}
                  disabled={busy}
                  onChange={(next) => void patchSettings({ allowDesktop: next }, "allowDesktop")}
                />
              </Row>
            </Group>

            <Group title={t("Credits & Guardrails")} layout="full">
              <Row
                id="studio-max-credits-per-job"
                label={t("Max Flow credits per job")}
                dependsOn={settings.enabled}
                descriptionVisible
                description={t("Set to 0 for no per-job limit.")}
              >
                {savingIndicator("maxCreditsPerJob")}
                <NumberField
                  label={t("Max Flow credits per job")}
                  hideLabel
                  min={0}
                  max={MAX_CREDITS_PER_JOB}
                  step={10}
                  value={budgetDrafts.perJob}
                  error={budgetDrafts.perJobError}
                  disabled={busy}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setBudgetDrafts((current) => ({
                      ...current,
                      perJob: nextValue,
                      perJobDirty: true,
                      perJobError: undefined,
                    }));
                  }}
                  onBlur={() => {
                    if (budgetDrafts.perJobDirty) commitBudgetLimit("perJob");
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      commitBudgetLimit("perJob");
                    }
                  }}
                />
              </Row>
              <Row
                id="studio-max-credits-per-day"
                label={t("Max Flow credits per day")}
                dependsOn={settings.enabled}
                descriptionVisible
                description={t("Set to 0 for no daily limit.")}
              >
                {savingIndicator("maxCreditsPerDay")}
                <NumberField
                  label={t("Max Flow credits per day")}
                  hideLabel
                  min={0}
                  max={MAX_CREDITS_PER_DAY}
                  step={50}
                  value={budgetDrafts.perDay}
                  error={budgetDrafts.perDayError}
                  disabled={busy}
                  onChange={(event) => {
                    const nextValue = event.target.value;
                    setBudgetDrafts((current) => ({
                      ...current,
                      perDay: nextValue,
                      perDayDirty: true,
                      perDayError: undefined,
                    }));
                  }}
                  onBlur={() => {
                    if (budgetDrafts.perDayDirty) commitBudgetLimit("perDay");
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      commitBudgetLimit("perDay");
                    }
                  }}
                />
              </Row>
              <Row
                id="studio-draft-first-360p"
                label={t("Draft videos at 360p first")}
                dependsOn={settings.enabled}
              >
                {savingIndicator("draftFirst360p")}
                <Toggle
                  label={t("Draft videos at 360p first")}
                  on={settings.budget.draftFirst360p}
                  disabled={busy}
                  onChange={(next) =>
                    void patchSettings({ budget: { draftFirst360p: next } }, "draftFirst360p")
                  }
                />
              </Row>
              <Row
                id="studio-prefer-api-tts"
                label={t("Prefer Gemini API for TTS")}
                dependsOn={settings.enabled}
              >
                {savingIndicator("preferApiForTts")}
                <Toggle
                  label={t("Prefer Gemini API for TTS")}
                  on={settings.api.preferApiForTts}
                  disabled={busy}
                  onChange={(next) =>
                    void patchSettings({ api: { preferApiForTts: next } }, "preferApiForTts")
                  }
                />
              </Row>
              <Row
                id="studio-prefer-api-media"
                label={t("Prefer Gemini API for music and video")}
                dependsOn={settings.enabled}
              >
                {savingIndicator("preferApiForMedia")}
                <Toggle
                  label={t("Prefer Gemini API for music and video")}
                  on={settings.api.preferApiForMedia}
                  disabled={busy}
                  onChange={(next) =>
                    void patchSettings({ api: { preferApiForMedia: next } }, "preferApiForMedia")
                  }
                />
              </Row>
            </Group>
          </div>
        </div>
      </Disclosure>
    </div>
  );
}
