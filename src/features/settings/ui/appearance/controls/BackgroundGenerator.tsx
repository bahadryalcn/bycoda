import { useEffect, type KeyboardEvent } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { ErrorDetails } from "../../../../../shared/ui/ErrorDetails";
import { Button } from "../../../../../shared/ui/Button";
import { TextField } from "../../../../../shared/ui/TextField";
import { canRunHarnessTextPrompt } from "../../../../../integrations/harness";
import { AppearanceModelPicker } from "./AppearanceModelPicker";
import { useThemeGeneratorModel } from "./useThemeGeneratorModel";
import { generatorSession, useGeneratorState } from "./themeGeneratorSession";
import { themeSuggestionFailureDetail } from "./themeSuggestionRequest";
import type { BackgroundGradientSuggestion } from "../../../model/backgroundGradient";
import { SettingsFeedback } from "../../../../../shared/ui/settings";
import { requestBackgroundSuggestion } from "./backgroundSuggestionRequest";
import styles from "./GradientStrip.module.css";
import { isImeComposition } from "../../../../../shared/lib/keyboard";

/** Describe a gradient in words; the Host writes one and the result is applied at once. */
export function BackgroundGenerator({
  onGenerated,
}: {
  onGenerated: (suggestion: BackgroundGradientSuggestion) => void;
}) {
  useLocale();
  const [prompt, setPrompt] = useGeneratorState("gradientPrompt", "");
  const [busy, setBusy] = useGeneratorState("gradientBusy", false);
  const [failure, setFailure] = useGeneratorState<string | null>("gradientFailure", null);
  const [choice] = useThemeGeneratorModel();
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Bind the mounted gradient editor as the session's destination for in-flight generation.
  useEffect(() => generatorSession.bindGradient(onGenerated), [onGenerated]);
  const available = canRunHarnessTextPrompt(choice.harness);
  const trimmed = prompt.trim();

  const generate = async () => {
    if (!trimmed || !available || busy) return;
    const intent = generatorSession.imageIntent();
    setBusy(true);
    setFailure(null);
    try {
      const next = await requestBackgroundSuggestion({
        prompt: trimmed,
        harness: choice.harness,
        model: choice.model,
        modelSettings: choice.modelSettings,
        providerAccountId: choice.providerAccountId,
      });
      if (intent === generatorSession.imageIntent()) generatorSession.applyGradient(next);
    } catch (error) {
      setFailure(themeSuggestionFailureDetail(error));
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !isImeComposition(event.nativeEvent))
      void generate().catch(console.error);
  };

  return (
    <div className={styles.generator}>
      <div className={styles.generateRow}>
        <TextField
          className={styles.generatorPrompt}
          label={t("Describe a gradient")}
          hideLabel
          value={prompt}
          placeholder={t("Describe a gradient…")}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={onKeyDown}
        />
        <AppearanceModelPicker />
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0"
          loading={busy}
          loadingLabel={t("Generating…")}
          disabled={!trimmed || !available}
          disabledReason={
            available
              ? undefined
              : t("Choose a model that supports text actions to generate a gradient.")
          }
          onClick={() => void generate().catch(console.error)}
        >
          {t("Generate gradient")}
        </Button>
      </div>
      {failure !== null ? (
        <SettingsFeedback
          state="error"
          extra={
            failure ? (
              <ErrorDetails title={t("Gradient generation failed. Try again.")} detail={failure} />
            ) : undefined
          }
        >
          {t("Gradient generation failed. Try again.")}
        </SettingsFeedback>
      ) : null}
    </div>
  );
}
