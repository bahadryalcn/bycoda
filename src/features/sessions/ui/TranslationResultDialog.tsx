import { useQuery } from "@tanstack/react-query";
import { SkeletonBar } from "../../../shared/ui/Skeleton";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePresentationNow } from "./AgentClock";
import { useModelSource } from "./modelSource";
import {
  subscribeHarnessAvailability,
  getHarnessAvailabilitySnapshot,
} from "../../../integrations/harness/core/availability";
import { useT } from "../../../shared/i18n";
import { Popover, type PopoverAnchor } from "../../../shared/ui/Popover";
import type { PopoverSide } from "../../../shared/lib/popover";
import { copyMessage } from "../../../platform/tauri/clipboard";
import {
  TRANSLATION_LANGUAGES,
  saveLastTranslationLanguage,
  translateSelection,
  translationLanguageByCode,
  canTranslate,
  translationErrorKind,
  type TranslationErrorKind,
  type TranslationContext,
  type TranslationTarget,
  type TextActionTarget,
} from "../model/translation";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { canRunHarnessTextPrompt } from "../../../integrations/harness";
import { HARNESSES } from "../model/session";
import { defaultModelSettings, resolveModel } from "../model/models";
import {
  defaultProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import { ModelPicker } from "./ModelPicker";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Spinner } from "../../../shared/ui/Spinner";
import { Languages, WandSparkles, X } from "../../../shared/ui/icons";
import styles from "./TranslationResultDialog.module.css";
import {
  translationContextWithDefault,
  queryTranslationContext,
} from "../model/translationPreferences";

const POPOVER_WIDTH = 420;

function fallbackAnchor(): DOMRect {
  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1000;
  const width = Math.min(POPOVER_WIDTH, Math.max(240, viewportWidth - 16));
  const left = Math.max(8, Math.round((viewportWidth - width) / 2));
  return new DOMRect(left, 96, width, 0);
}

export function TranslationResultDialog({
  text,
  target,
  context,
  surroundingText,
  anchor,
  side = "bottom",
  applyLabel,
  onApply,
  onClose,
}: {
  text: string;
  target: TextActionTarget;
  context: TranslationContext;
  surroundingText?: string;
  /** Selection rect or element to anchor this compact popover next to. */
  anchor?: PopoverAnchor;
  side?: PopoverSide;
  /** Overrides the primary action button label (e.g. "Add to chat" in transcripts). */
  applyLabel?: string;
  onApply?: (translation: string) => void;
  onClose: () => void;
}) {
  const t = useT();
  const reprompt = target === "reprompt";
  const [selectedLanguage, setSelectedLanguage] = useState<TranslationTarget>(() =>
    target === "reprompt" ? "en" : target,
  );
  const activeTarget: TextActionTarget = reprompt ? "reprompt" : selectedLanguage;
  const activeLanguage = translationLanguageByCode(selectedLanguage);
  const [translator, setTranslator] = useState(() => translationContextWithDefault(context));
  const [requested, setRequested] = useState(true);
  const [modelEdited, setModelEdited] = useState(false);
  const routing = useQuery({
    queryKey: ["translation-role", context, reprompt ? "reprompt" : "translation"] as const,
    queryFn: queryTranslationContext,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const routingReady = !routing.isPending;
  const [seededRouting, setSeededRouting] = useState<typeof routing.data>();
  if (routing.data && routing.data !== seededRouting) {
    setSeededRouting(routing.data);
    if (!modelEdited) setTranslator(routing.data);
  }
  const source = useModelSource();
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const allowedHarnesses = HARNESSES.filter(
    (harness) => canRunHarnessTextPrompt(harness) && source.available(harness),
  );
  const [result, setResult] = useState("");
  const [error, setError] = useState<TranslationErrorKind | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(() => canTranslate(translator));
  const [applyError, setApplyError] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const runStarted = useRef(0);
  const now = usePresentationNow(pending);
  const runnable = canTranslate(translator);
  // Each pending run restarts the count; the seconds below are read on the shared clock.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- resets wall-clock timer reference when a request attempt begins.
  useEffect(() => {
    if (!pending) return;
    runStarted.current = Date.now();
    setElapsed(0);
  }, [pending, attempt, translator]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- derives elapsed seconds from shared presentation clock while pending.
  useEffect(() => {
    if (!pending) return;
    setElapsed(Math.max(0, Math.floor((now - runStarted.current) / 1000)));
  }, [now, pending]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- runs and aborts the isolated provider translation/reprompt request.
  useEffect(() => {
    if (!routingReady || !requested) return;
    if (!runnable) {
      setPending(false);
      return;
    }
    const controller = new AbortController();
    setPending(true);
    setError(null);
    setApplyError(false);
    setResult("");
    const onOutput = (output: string) => {
      if (!controller.signal.aborted) setResult(output);
    };
    const request = reprompt
      ? translateSelection(
          text,
          activeTarget,
          translator,
          controller.signal,
          surroundingText,
          onOutput,
        )
      : translateSelection(text, activeTarget, translator, controller.signal, undefined, onOutput);
    void request
      .then((output) => {
        if (!controller.signal.aborted) setResult(output);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setError(translationErrorKind(error));
      })
      .finally(() => {
        if (!controller.signal.aborted) setPending(false);
      });
    return () => controller.abort();
  }, [
    text,
    activeTarget,
    attempt,
    translator,
    requested,
    reprompt,
    surroundingText,
    runnable,
    routingReady,
  ]);

  const title = reprompt
    ? t("Reprompt")
    : activeTarget === "en"
      ? t("Translate to English")
      : activeTarget === "zh"
        ? t("Translate to Chinese")
        : `${t("Translation")}, ${activeLanguage?.label ?? activeTarget}`;
  const actionLabel = applyLabel ?? (reprompt ? t("Apply prompt") : t("Apply translation"));
  const hintText =
    pending && elapsed >= 12
      ? t("Taking longer than usual. You can cancel or choose another model.")
      : null;

  return (
    <Popover
      anchor={anchor ?? fallbackAnchor()}
      side={side}
      align="start"
      width={POPOVER_WIDTH}
      kind="dialog"
      initialFocus="[data-translation-body]"
      aria-label={title}
      variant="panel"
      onDismiss={onClose}
      data-translation-popover=""
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <div className={styles.controls}>
            {reprompt ? (
              <Text
                as="span"
                size="caption"
                tone="secondary"
                weight="medium"
                className="inline-flex items-center gap-1 px-1"
              >
                <WandSparkles className="icon-sm shrink-0" strokeWidth={1.5} />
                {t("Reprompt")}
              </Text>
            ) : (
              <SearchableSelect
                hideLabel
                label={t("Language")}
                value={selectedLanguage}
                options={TRANSLATION_LANGUAGES.map((entry) => ({
                  value: entry.code,
                  label: entry.label,
                  keywords: `${entry.promptName} ${entry.code}`,
                }))}
                renderTrigger={(trigger) => (
                  // oxlint-disable-next-line bycoda/transcript-row-trigger -- language selector chip in translation popover header, not a transcript row
                  <Button
                    {...trigger.props}
                    size="sm"
                    variant="chip"
                    motion="none"
                    expanded={trigger.open}
                    startIcon={<Languages className="icon-sm shrink-0" strokeWidth={1.5} />}
                  >
                    <Text size="inherit" tone="inherit" truncate>
                      {trigger.selectedLabel ?? activeLanguage?.label ?? selectedLanguage}
                    </Text>
                  </Button>
                )}
                onChange={(next) => {
                  const code = next as TranslationTarget;
                  saveLastTranslationLanguage(code);
                  setSelectedLanguage(code);
                  setRequested(true);
                  setAttempt((count) => count + 1);
                }}
              />
            )}
            <ModelPicker
              harness={translator.harness}
              model={translator.model ?? ""}
              values={translator.modelSettings ?? {}}
              settingsScope="reasoning-and-speed"
              allowedHarnesses={allowedHarnesses}
              accountId={translator.providerAccountId}
              accountChoices
              onChange={(harness, model, accountId) => {
                setModelEdited(true);
                setRequested(false);
                setPending(false);
                setResult("");
                setError(null);
                setTranslator({
                  ...translator,
                  harness,
                  model,
                  modelSettings: defaultModelSettings(resolveModel(harness, model)),
                  providerAccountId: supportsProviderAccounts(harness)
                    ? (accountId ?? defaultProviderAccountId(harness))
                    : undefined,
                });
              }}
              onSettingsChange={(modelSettings) => {
                setModelEdited(true);
                setRequested(false);
                setPending(false);
                setResult("");
                setError(null);
                setTranslator({ ...translator, modelSettings });
              }}
            />
          </div>
          <Button variant="ghost" size="sm" iconOnly label={t("Close")} onClick={onClose}>
            <X className="icon-sm" strokeWidth={1.5} />
          </Button>
        </header>

        <div
          // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- receives initial dialog focus without triggering header button tooltips, and keeps long output keyboard-scrollable
          tabIndex={0}
          data-translation-body=""
          className={styles.body}
          aria-busy={pending}
        >
          {pending && !result ? (
            <div className={styles.placeholder}>
              <div aria-hidden="true" className={styles.skeleton}>
                <SkeletonBar />
                <SkeletonBar />
                <SkeletonBar width="65%" />
              </div>
            </div>
          ) : error ? (
            <Alert
              tone="danger"
              action={{ label: t("Retry"), onClick: () => setAttempt(attempt + 1) }}
            >
              {error === "authentication"
                ? reprompt
                  ? t(
                      "Sign in to the selected provider in Settings → Accounts and defaults → Providers, then retry reprompt.",
                    )
                  : t(
                      "Sign in to the selected provider in Settings → Accounts and defaults → Providers, then retry translation.",
                    )
                : error === "timeout"
                  ? reprompt
                    ? t("The reprompt request timed out. Try again.")
                    : t("The translation request timed out. Try again.")
                  : error === "unsupported-provider"
                    ? reprompt
                      ? t("This provider does not support reprompt requests. Choose another model.")
                      : t(
                          "This provider does not support translation requests yet. You can choose another translation model.",
                        )
                    : reprompt
                      ? t("Could not rewrite the prompt. Try again.")
                      : t("Could not translate. Try again.")}
            </Alert>
          ) : result ? (
            <div className={styles.text}>
              <Text as="div" size="body" tone="primary" leading="relaxed">
                {result}
              </Text>
            </div>
          ) : (
            <div className={styles.placeholder}>
              <Text as="p" size="caption" tone="secondary" leading="relaxed">
                {!runnable
                  ? reprompt
                    ? t("This provider does not support reprompt requests. Choose another model.")
                    : t(
                        "This provider does not support translation requests yet. You can choose another translation model.",
                      )
                  : !translator.model?.trim()
                    ? reprompt
                      ? t("Choose a reprompt model.")
                      : t("Choose a translation model.")
                    : null}
              </Text>
            </div>
          )}
        </div>

        {hintText ? (
          <Text as="p" size="caption" tone="secondary" leading="normal" className={styles.hint}>
            {hintText}
          </Text>
        ) : null}
        {applyError ? (
          <Alert tone="danger">{t("The text changed. Select it again to translate.")}</Alert>
        ) : null}

        <footer {...surfaceAttributes({ frame: "pane", edge: "top" }, styles.footer)}>
          <Text size="caption" tone="secondary" leading="inherit">
            <span className={styles.status} role="status">
              {pending && result ? <Spinner size="xs" /> : null}
              {pending ? (
                <span className={result ? undefined : "sr-only"}>
                  {reprompt ? t("Rewriting…") : t("Translating…")}
                </span>
              ) : null}
              {/* The count appears once a wait is noticeable; "0s" beside the spinner is noise. */}
              {pending && elapsed >= 2 ? (
                <Text
                  as="span"
                  size="inherit"
                  tone="muted"
                  aria-hidden="true"
                  className="tabular-nums"
                >
                  {elapsed}s
                </Text>
              ) : null}
            </span>
          </Text>
          <div className={styles.actions}>
            {result && !pending && !error ? (
              <CopyButton
                variant="ghost"
                size="sm"
                errorDetail
                label={t("Copy")}
                resetKeys={[result]}
                onCopy={() => copyMessage(result)}
              />
            ) : null}
            {!requested && runnable && !!translator.model?.trim() ? (
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  setRequested(true);
                  setAttempt(attempt + 1);
                }}
              >
                {reprompt ? t("Reprompt") : t("Translate selected text")}
              </Button>
            ) : null}
            {onApply ? (
              <Button
                size="sm"
                variant={result && !pending && !error ? "primary" : "secondary"}
                disabled={!result || pending || !!error}
                disabledReason={
                  pending
                    ? reprompt
                      ? t("Rewriting…")
                      : t("Translating…")
                    : error
                      ? t("Retry before applying.")
                      : t("Nothing to apply yet.")
                }
                onClick={() => {
                  try {
                    onApply(result);
                    onClose();
                  } catch {
                    setApplyError(true);
                  }
                }}
              >
                {actionLabel}
              </Button>
            ) : null}
          </div>
        </footer>
      </div>
    </Popover>
  );
}
