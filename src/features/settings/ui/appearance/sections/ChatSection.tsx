import { useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Group } from "../../../../../shared/ui/settings";
import { TranscriptPreview, type TranscriptPreviewValues } from "../controls/TranscriptPreview";
import { TranscriptViewGroup, type SliderField } from "../controls/TranscriptViewGroup";
import { ConversationDisplaySettings } from "../../ConversationDisplaySettings";
import { AppearanceSaveFeedback, type AppearanceSettings } from "../../useAppearanceSettings";
import { AppearancePreviewLayout } from "./AppearancePreviewLayout";
import { AppearanceSection } from "./AppearanceSection";

/**
 * Keep the live transcript beside the reading settings where space permits.
 */
export function ChatSection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const [draft, setDraft] = useState<Partial<Record<SliderField, number>>>({});
  const preview: TranscriptPreviewValues = { ...appearance.preferences, ...draft };
  return (
    <AppearanceSection id="chat" title={t("Chat")}>
      <AppearancePreviewLayout
        previewWidth="balanced"
        preview={<TranscriptPreview appearance={appearance} values={preview} />}
      >
        <div className="settings-topics">
          <TranscriptViewGroup
            appearance={appearance}
            onDraft={(change) =>
              setDraft((current) => {
                const next = { ...current, ...change };
                for (const key of Object.keys(next) as SliderField[])
                  if (next[key] === undefined) delete next[key];
                return next;
              })
            }
          />
          <Group title={t("Layout")} layout="full">
            <ConversationDisplaySettings appearance={appearance} />
          </Group>
        </div>
      </AppearancePreviewLayout>
      <AppearanceSaveFeedback
        settingIds={[
          // A dirty draft already has the page-level Retry; show one message, not two.
          ...(appearance.preferencesDirty ? [] : ["appearance-preferences"]),
          "transcript-surface",
          "transcript-surface-opacity",
          "transcript-surface-blur",
          "chat-message-color",
          "user-message-opacity",
          "transcript-body-ink",
          "transcript-letter-spacing",
          "transcript-line-spacing",
          "transcript-chrome-ink",
          "transcript-cards",
          "transcript-actions",
          "transcript-preset",
        ]}
      />
    </AppearanceSection>
  );
}
