import { useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Group } from "../../../../../shared/ui/settings";
import { TranscriptPreview, type TranscriptPreviewValues } from "../controls/TranscriptPreview";
import { TranscriptViewGroup, type SliderField } from "../controls/TranscriptViewGroup";
import { ConversationDisplaySettings } from "../../ConversationDisplaySettings";
import { AppearanceSaveFeedback, type AppearanceSettings } from "../../useAppearanceSettings";
import { AppearanceSection } from "./AppearanceSection";
import styles from "../controls/TranscriptPreview.module.css";

/**
 * Keep the live transcript beside the reading settings where space permits.
 */
export function ChatSection({ appearance }: { appearance: AppearanceSettings }) {
  useLocale();
  const [draft, setDraft] = useState<Partial<Record<SliderField, number>>>({});
  const preview: TranscriptPreviewValues = { ...appearance.preferences, ...draft };
  return (
    <AppearanceSection id="chat" title={t("Chat")}>
      <div className={styles.layout}>
        <TranscriptPreview appearance={appearance} values={preview} />
        <div className={styles.readingControls}>
          <Group
            title={t("Conversation view")}
            layout="full"
            feedback={
              <AppearanceSaveFeedback
                settingIds={[
                  "appearance-preferences",
                  "transcript-surface",
                  "transcript-surface-opacity",
                  "transcript-surface-blur",
                  "chat-message-color",
                  "user-message-opacity",
                  "transcript-body-ink",
                  "transcript-chrome-ink",
                  "transcript-cards",
                  "transcript-actions",
                  "transcript-preset",
                ]}
              />
            }
          >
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
          </Group>
          <Group title={t("Layout")} layout="full">
            <ConversationDisplaySettings appearance={appearance} />
          </Group>
        </div>
      </div>
    </AppearanceSection>
  );
}
