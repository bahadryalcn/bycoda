import { errorText } from "../../../shared/lib/errors";
import { Skeleton, SkeletonBar } from "../../../shared/ui/Skeleton";
import { Text, textAttributes } from "../../../shared/ui/Text";
import { useEffect, useRef, useState } from "react";
import {
  ASSISTANT_MIN_DAILY_TOKEN_BUDGET,
  type AssistantProfilePatch,
} from "../../../shared/model/host-contracts/assistant";
import { t } from "../../../shared/i18n";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { Stepper } from "../../../shared/ui/Stepper";
import { loadVoicePersona } from "../../voice/model/voicePersona";
import { useVoiceSetupProviderKey, VoiceSetupSteps } from "../../voice/public/setup";
import { assistantRequest, useAssistantSnapshot } from "../model/assistantClient";
import {
  assistantSetupDefaults,
  assistantSetupProfilePatch,
  assistantSetupStartingProfile,
} from "../model/assistantSetupDefaults";
import { createLocalDraftWriter } from "../model/assistantLocalDraft";
import { AssistantKeepAwakeStatus } from "./AssistantKeepAwakeStatus";
import { AssistantProfileFields } from "./AssistantProfileFields";
import { useLanguageChangeFlow } from "./settings/useLanguageChangeFlow";
import { AssistantBuilderDialog } from "./builder/AssistantBuilderDialog";
import styles from "./AssistantSetup.module.css";

const DRAFT_KEY = "bycoda.assistant.setup-draft";
class SetupReadinessError extends Error {}
const STEP_IDS = ["identity", "voice", "speaker", "microphone", "presence", "review"] as const;
type StepId = (typeof STEP_IDS)[number];
/** The translated step name; call it while rendering. */
function stepLabel(id: StepId): string {
  switch (id) {
    case "identity":
      return t("Identity");
    case "voice":
      return t("Voice provider");
    case "speaker":
      return t("Speaker");
    case "microphone":
      return t("Microphone");
    case "presence":
      return t("Presence and hours");
    case "review":
      return t("Review");
  }
}
// Numeric drafts predate grouped setup; "workmode" was removed when access moved to Room settings.
// Preserve their content and resume in the owning step.
const legacySteps: StepId[] = [
  "identity",
  "identity",
  "voice",
  "voice",
  "voice",
  "identity",
  "presence",
  "presence",
  "presence",
  "review",
];
function draftStep(value: unknown): StepId | undefined {
  if (typeof value === "number" && Number.isInteger(value)) return legacySteps[value];
  if (value === "workmode") return "presence";
  if (typeof value === "string" && (STEP_IDS as readonly string[]).includes(value))
    return value as StepId;
  return undefined;
}
type Draft = {
  step: StepId;
  patch: AssistantProfilePatch;
  rules: string;
  environmentId?: string;
  detailedVoice?: boolean;
};
function readDraft(): Draft | null {
  try {
    const value = JSON.parse(localStorage.getItem(DRAFT_KEY) ?? "null");
    return value &&
      draftStep(value.step) &&
      typeof value.rules === "string" &&
      value.patch &&
      typeof value.patch === "object"
      ? { ...value, step: draftStep(value.step)!, patch: assistantSetupDefaults(value.patch) }
      : null;
  } catch {
    return null;
  }
}

export type AssistantSetupConfigured = {
  /** True when this save completed initial setup (`setupComplete` was previously false). */
  firstSetup: boolean;
  /** True when setup ran in voice mode. */
  voice: boolean;
};

/** Core setup is one screen for identity with safe starting defaults; access lives in Room
 * settings. Voice adds explicit provider, playback and microphone checks as steps; reopening
 * the wizard never starts capture. */
export function AssistantSetup({
  onClose,
  onConfigured,
  voice = false,
}: {
  onClose: () => void;
  onConfigured?: (result: AssistantSetupConfigured) => void;
  voice?: boolean;
}) {
  const { snapshot, environmentId, error: loadError, loading, refresh } = useAssistantSnapshot();
  const [draft, setDraft] = useState<Draft | null>(readDraft);
  const [legacyDetails] = useState(() => draft?.step === "presence");
  const [pending, setPending] = useState(false);
  const busy = useRef(false),
    liveEnvironment = useRef(environmentId);
  liveEnvironment.current = environmentId;
  const [error, setError] = useState<{ title: string; detail?: string }>();
  function showSetupError(cause: unknown, title: string) {
    setError(
      cause instanceof SetupReadinessError
        ? { title: cause.message }
        : { title, detail: errorText(cause) },
    );
  }
  const providerKey = useVoiceSetupProviderKey();
  const [verifiedProvider, setVerifiedProvider] = useState<string>();
  const providerVerified = verifiedProvider === providerKey;
  const voiceOnly = voice && snapshot?.profile.setupComplete === true;
  const steps: StepId[] = voice
    ? [
        ...(voiceOnly ? [] : ["identity" as const]),
        "voice",
        "speaker",
        "microphone",
        ...(!voiceOnly && (draft?.detailedVoice || legacyDetails) ? (["presence"] as const) : []),
        "review",
      ]
    : ["identity"];
  useEffect(() => {
    if (!draft && snapshot && environmentId) {
      const legacy = loadVoicePersona();
      const starting = assistantSetupStartingProfile({
        ...snapshot.profile,
        name: snapshot.profile.name || legacy.name,
        addressAs: snapshot.profile.addressAs || legacy.userName,
      });
      setDraft({
        step: voice && snapshot.profile.setupComplete ? "voice" : "identity",
        environmentId,
        patch: starting,
        rules: snapshot.profile.setupComplete ? "" : legacy.rules,
      });
    } else if (draft && !draft.environmentId && snapshot && environmentId) {
      setDraft({ ...draft, environmentId });
    }
  }, [snapshot, draft, environmentId, voice]);
  const [draftWriter] = useState(() => createLocalDraftWriter(DRAFT_KEY));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Attach the draft writer's page lifecycle listener and flush on unmount.
  useEffect(() => draftWriter.attach(), [draftWriter]);
  useEffect(() => {
    // Typing only records the draft; the shared debounce writes it, and close or pagehide flushes it.
    if (draft) draftWriter.schedule(() => JSON.stringify(draft));
  }, [draft, draftWriter]);
  const index = draft ? Math.max(0, steps.indexOf(draft.step)) : 0;
  const step = steps[index];
  const patch = draft?.patch ?? {};
  /** Typed answer the builder opens with (the language-change rewrite request). */
  const [builderOpen, setBuilderOpen] = useState(false);
  const [builderRequest, setBuilderRequest] = useState("");
  const languageFlow = useLanguageChangeFlow({
    draft: patch,
    lastSpoken: snapshot?.lastSpokenLanguage,
    applyLanguage: (language) => update({ language }),
    startBuilder: (request) => {
      setBuilderRequest(request);
      setBuilderOpen(true);
    },
  });
  function assertSource() {
    if (!draft?.environmentId || liveEnvironment.current !== draft.environmentId)
      throw new SetupReadinessError(
        t("The original setup Host is unavailable. Your draft is kept."),
      );
  }
  function next() {
    if (!draft) return;
    const nextStep = steps[index + 1];
    if (!nextStep) return;
    setError(undefined);
    setDraft({ ...draft, step: nextStep });
  }
  function update(next: AssistantProfilePatch) {
    setDraft((current) =>
      current ? { ...current, patch: { ...current.patch, ...next } } : current,
    );
  }
  /** Why Start or Next cannot be used yet; undefined when the step is complete. */
  function invalidReason() {
    if (step === "voice" || (step === "review" && voiceOnly))
      return providerVerified ? undefined : t("Verify the voice provider first.");
    if (step === "identity" && voice)
      return patch.name?.trim() ? undefined : t("Enter a name first.");
    if (step === "identity" || step === "review") {
      if (!patch.name?.trim()) return t("Enter a name first.");
      if (
        !Number.isInteger(patch.dailyTokenBudget) ||
        (patch.dailyTokenBudget ?? 0) < ASSISTANT_MIN_DAILY_TOKEN_BUDGET
      )
        return t("Set a larger daily token budget first.");
    }
    return undefined;
  }
  function valid() {
    return !invalidReason();
  }
  async function finish() {
    if (!snapshot || !draft || busy.current || (voice && !providerVerified)) return;
    const expectedEnvironmentId = draft.environmentId;
    const firstSetup = !snapshot.profile.setupComplete;
    try {
      assertSource();
    } catch (cause) {
      showSetupError(cause, t("Could not continue assistant setup."));
      return;
    }
    busy.current = true;
    setPending(true);
    setError(undefined);
    try {
      for (const rule of (voiceOnly ? "" : draft.rules)
        .split(/\r?\n/)
        .map((text) => text.trim())
        .filter(Boolean)) {
        assertSource();
        await assistantRequest(
          {
            op: "memory.save",
            kind: "rule",
            text: rule,
            scope: "all",
            source: "typed",
            quote: rule,
            active: true,
            forbiddenTerms: [],
          },
          expectedEnvironmentId,
        );
        assertSource();
      }
      const { profile } = await assistantRequest(
        {
          op: "profile.update",
          expectedVersion: snapshot.profile.version,
          patch: voiceOnly
            ? { voiceSetupComplete: true }
            : assistantSetupProfilePatch(patch, {
                current: snapshot.profile,
                voice,
              }),
        },
        expectedEnvironmentId,
      );
      assertSource();
      if (!profile?.setupComplete || (voice && !profile.voiceSetupComplete))
        throw new SetupReadinessError(t("Setup could not be confirmed by the Host."));
      draftWriter.clear();
      onClose();
      onConfigured?.({ firstSetup, voice });
    } catch (cause) {
      showSetupError(cause, t("Could not save assistant setup."));
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <Modal
      title={voice ? t("Voice setup") : t("Set up")}
      onClose={() => {
        if (!pending) onClose();
      }}
      size={voice ? "md" : "sm"}
      fitViewport
      footerStart={
        draft && error ? <InlineError details={error.detail}>{error.title}</InlineError> : undefined
      }
      footer={
        draft ? (
          <ModalActions
            start={
              step === "identity" && (
                <Button
                  variant="ghost"
                  disabled={pending}
                  onClick={() => {
                    setBuilderRequest("");
                    setBuilderOpen(true);
                  }}
                >
                  {t("Set up with AI")}
                </Button>
              )
            }
          >
            {voice && (
              <Button
                variant="ghost"
                disabled={pending || index === 0}
                disabledReason={index === 0 ? t("This is the first step.") : undefined}
                onClick={() => setDraft({ ...draft, step: steps[index - 1] })}
              >
                {t("Back")}
              </Button>
            )}
            {!voice || step === "review" ? (
              <Button
                variant="primary"
                loading={pending}
                disabled={!valid() || (voice && !providerVerified)}
                disabledReason={
                  invalidReason() ??
                  (voice && !providerVerified ? t("Verify the voice provider first.") : undefined)
                }
                onClick={() => void finish()}
              >
                {t("Start")}
              </Button>
            ) : (
              <Button
                variant="primary"
                disabled={!valid()}
                disabledReason={invalidReason()}
                onClick={next}
              >
                {t("Next")}
              </Button>
            )}
          </ModalActions>
        ) : undefined
      }
    >
      <div
        {...textAttributes({ size: "inherit", tone: "inherit", leading: "normal" }, styles.setup)}
      >
        {loadError && (
          <InlineError
            details={loadError}
            retry={{ onRetry: () => void refresh(), pending: loading }}
          >
            {t("Could not load the assistant setup.")}
          </InlineError>
        )}
        {!draft && !loadError ? (
          <Skeleton
            label={t("Loading…")}
            placeholder={
              <div className="flex w-full flex-col gap-4">
                {voice && (
                  <div className="flex flex-wrap items-center gap-3">
                    {Array.from({ length: 4 }, (_, stepIndex) => (
                      <SkeletonBar
                        key={stepIndex}
                        width="4.5rem"
                        height="var(--ui-control-height-compact)"
                        shape="pill"
                      />
                    ))}
                  </div>
                )}
                <div className={styles.content}>
                  <div className="grid gap-1.5">
                    <SkeletonBar width="7rem" height="0.75rem" />
                    <SkeletonBar width="100%" height="var(--ui-control-height)" />
                  </div>
                  {voice && (
                    <div className="grid gap-1.5">
                      <SkeletonBar width="6rem" height="0.75rem" />
                      <SkeletonBar width="100%" height="var(--ui-control-height)" />
                    </div>
                  )}
                </div>
              </div>
            }
          />
        ) : null}
        {!draft ? null : (
          <>
            {voice && (
              <Stepper
                steps={steps.map((id) => ({
                  id,
                  label: stepLabel(id),
                  description: id === "speaker" || id === "microphone" ? t("Optional") : undefined,
                }))}
                current={index}
                details="current"
                label={t("Set up")}
              />
            )}
            <div className={styles.content} key={step}>
              {step === "identity" && (
                <AssistantProfileFields section="identity" value={patch} onChange={update} />
              )}
              {step === "identity" && voice && (
                <AssistantProfileFields
                  section="language"
                  value={patch}
                  languageReview={languageFlow.review}
                  onChange={(change) => {
                    if (!languageFlow.intercept(change)) update(change);
                  }}
                />
              )}
              {(step === "voice" || step === "speaker" || step === "microphone") && (
                <VoiceSetupSteps
                  step={step === "voice" ? "provider" : step === "speaker" ? "voice" : "microphone"}
                  language={patch.language}
                  name={patch.name}
                  onValidChange={(valid) => {
                    if (step === "voice") setVerifiedProvider(valid ? providerKey : undefined);
                  }}
                />
              )}
              {step === "presence" && (
                <div className={styles.grid}>
                  <AssistantProfileFields
                    section="presence"
                    value={patch}
                    onChange={update}
                    observationTasksAvailable={snapshot?.capabilities.observationTasks === true}
                  />
                </div>
              )}
              {step === "presence" && (
                <AssistantKeepAwakeStatus
                  state={snapshot?.keepAwake}
                  compact={Boolean(snapshot?.keepAwake)}
                />
              )}
              {step === "presence" && (
                <TextareaField
                  label={t("Anything I should know?")}
                  value={draft.rules}
                  maxLength={4000}
                  minRows={4}
                  description={t("One rule per line. You can edit or remove rules in Memory.")}
                  onChange={(event) => setDraft({ ...draft, rules: event.currentTarget.value })}
                />
              )}
              {step === "review" && (
                <Text tone="secondary">
                  {t("The microphone opens only when you choose to talk.")}
                </Text>
              )}
            </div>
          </>
        )}
      </div>
      {languageFlow.dialog}
      {builderOpen && (
        <AssistantBuilderDialog
          current={patch}
          initialAnswer={builderRequest}
          onClose={() => setBuilderOpen(false)}
          onApply={(changes) => {
            if (voice && draft && (changes.name ?? patch.name)?.trim()) {
              setDraft({ ...draft, patch: { ...patch, ...changes }, step: "voice" });
            } else update(changes);
          }}
        />
      )}
    </Modal>
  );
}
