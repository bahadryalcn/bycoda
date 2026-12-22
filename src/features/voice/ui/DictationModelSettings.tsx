import { useEffect } from "react";
import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";
import { t } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { ModelLabel } from "../../sessions/public/ModelLabel";
import { modelDisplayName } from "../../sessions/public/modelDisplayName";
import { Select } from "../../../shared/ui/settings";
import { DICTATION_MODELS, dictationModel } from "../model/dictationModels";
import { useTranscriptionModels } from "../hooks/useTranscriptionModels";
import type { VoiceSettings } from "../model/voiceSettings";

/** Cloud transcription choices. Discovery failures remain visible without changing the saved choice. */
export function DictationModelSettings({
  settings,
  change,
  openRouterKeySaved,
  openRouterKeyRevision = 0,
}: {
  settings: VoiceSettings;
  change: (patch: Partial<VoiceSettings>) => void;
  openRouterKeySaved?: boolean;
  openRouterKeyRevision?: number;
}) {
  const engine = settings.dictationEngine;
  const openRouterNeedsKey = engine === "openrouter" && openRouterKeySaved === false;
  const catalog = useTranscriptionModels(engine === "openrouter" && openRouterKeySaved !== false);
  const refetchCatalog = catalog.refetch;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Refetches OpenRouter transcription models after saving or changing the API key.
  useEffect(() => {
    if (engine === "openrouter" && openRouterKeyRevision > 0 && openRouterKeySaved !== false) {
      void refetchCatalog();
    }
  }, [engine, openRouterKeyRevision, openRouterKeySaved, refetchCatalog]);
  const models = catalog.data;
  const pending = catalog.isFetching;
  const error = catalog.isError;
  if (engine === "local") return null;
  // Without a key a cached catalog is not a usable choice.
  const available =
    engine === "openrouter" ? (openRouterNeedsKey ? [] : (models ?? [])) : DICTATION_MODELS[engine];
  const chosen = settings.dictationModels[engine];
  const value =
    chosen ?? (engine === "openrouter" ? (available[0]?.id ?? "") : dictationModel(engine, chosen));
  const loadingCatalog = engine === "openrouter" && pending && !openRouterNeedsKey;
  const options = [
    ...available.map((model) => ({
      value: model.id,
      label: model.label,
      icon: <ModelLabel model={model.id} iconOnly />,
    })),
    ...(chosen && !available.some((model) => model.id === chosen)
      ? [
          {
            value: chosen,
            label: modelDisplayName(chosen),
            icon: <ModelLabel model={chosen} iconOnly />,
            disabled: true,
          },
        ]
      : []),
  ];
  return (
    <Row
      id="dictation-model"
      label={t("Model")}
      feedback={
        // One message at a time: key required, load failure, or a saved model that is gone.
        // Loading is shown inside the select, so the row keeps its height while the catalog loads.
        openRouterNeedsKey || (engine === "openrouter" && pending) ? undefined : engine ===
            "openrouter" && error ? (
          <InlineError
            retry={{
              onRetry: () => {
                void catalog.refetch();
              },
            }}
          >
            {t("Could not load transcription models. Retry to refresh the catalog.")}
          </InlineError>
        ) : engine === "openrouter" &&
          models &&
          chosen &&
          !models.some((model) => model.id === chosen) ? (
          <InlineError>
            {t("Saved transcription model is unavailable. Choose an available model.")}
          </InlineError>
        ) : undefined
      }
    >
      <Select
        hideLabel
        label={t("Model")}
        value={loadingCatalog ? "" : value}
        placeholder={
          loadingCatalog
            ? t("Loading transcription models…")
            : openRouterNeedsKey
              ? t("API key required")
              : undefined
        }
        options={options}
        disabled={engine === "openrouter" && (openRouterNeedsKey || pending || error || !models)}
        onChange={(next) =>
          change({ dictationModels: { ...settings.dictationModels, [engine]: next } })
        }
      />
    </Row>
  );
}
