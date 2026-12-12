import { useRef, useState } from "react";
import { Button } from "../../../shared/ui/Button";
import { Settings } from "../../../shared/ui/icons";
import { PickerFooter, PickerList, PickerPopover } from "../../../shared/ui/picker";
import { useT } from "../../../shared/i18n";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { DICTATION_LANGUAGES } from "../model/dictationModels";
import { loadVoiceSettings, saveVoiceSettings, type VoiceSettings } from "../model/voiceSettings";
import styles from "./DictationButton.module.css";

/**
 * Change the language of the next dictation or open its settings from the message box.
 */
export function DictationOptions({
  settings,
  disabled,
}: {
  settings: VoiceSettings;
  disabled: boolean;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  return (
    <>
      <Button
        ref={trigger}
        variant="ghost"
        motion="none"
        iconOnly
        stretch
        touchTarget="control"
        className={styles.options}
        label={t("Dictation language")}
        aria-haspopup="dialog"
        expanded={open}
        opens="up"
        disabled={disabled}
        disabledReason={t("Dictation language is locked while dictation is running.")}
        // Keep the caret in the message box.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => setOpen((value) => !value)}
      />
      <PickerPopover
        open={open}
        anchor={trigger}
        label={t("Dictation language")}
        side="top"
        align="end"
        size="sm"
        maxHeight={280}
        onDismiss={() => setOpen(false)}
        footer={
          <PickerFooter layout="column" align="start">
            <Button
              variant="item"
              size="sm"
              motion="none"
              align="start"
              fullWidth
              startIcon={<Settings className="icon-sm" strokeWidth={1.5} aria-hidden />}
              onClick={() => {
                setOpen(false);
                openSettingsSection("dictation");
              }}
            >
              {t("Dictation settings")}
            </Button>
          </PickerFooter>
        }
      >
        <PickerList
          label={t("Dictation language")}
          density="sm"
          options={[
            { value: "auto", title: t("Automatic") },
            ...DICTATION_LANGUAGES.map(([code, label]) => ({ value: code, title: label })),
          ]}
          value={settings.dictationLanguage}
          onChange={(code: string) => {
            saveVoiceSettings({
              ...loadVoiceSettings(),
              dictationLanguage: code as VoiceSettings["dictationLanguage"],
            });
            setOpen(false);
          }}
        />
      </PickerPopover>
    </>
  );
}
