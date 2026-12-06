import { useSyncExternalStore } from "react";
import { t, useLocale } from "../../../shared/i18n";
import {
  AUTOSAVE_DEFAULT,
  FORMAT_ON_SAVE_DEFAULT,
  loadAutosave,
  saveAutosave,
  subscribeAutosave,
  loadFormatOnSave,
  saveFormatOnSave,
  subscribeFormatOnSave,
} from "../model/settings";
import { Group, Row, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";

export function WorkspaceEditorSettings() {
  useLocale();
  const autosave = useSyncExternalStore(subscribeAutosave, loadAutosave, loadAutosave);
  const formatOnSave = useSyncExternalStore(
    subscribeFormatOnSave,
    loadFormatOnSave,
    loadFormatOnSave,
  );
  const { commit, pending, feedback } = useConfirmedPreferences();
  const onAutosave = (next: boolean) => {
    commit("auto-save", {
      write: () => saveAutosave(next) === next,
      verify: () => loadAutosave() === next,
    });
  };
  const onFormatOnSave = (next: boolean) => {
    commit("format-on-save", {
      write: () => {
        saveFormatOnSave(next);
      },
      verify: () => loadFormatOnSave() === next,
    });
  };
  return (
    <Group title={t("Editor")}>
      <Row
        id="auto-save"
        label={t("Autosave")}
        descriptionVisible
        description={t("Turning on autosave can save existing unsaved changes.")}
        modified={autosave !== AUTOSAVE_DEFAULT && !pending("auto-save")}
        onReset={() => onAutosave(AUTOSAVE_DEFAULT)}
        feedback={feedback("auto-save")}
      >
        <Toggle
          label={t("Autosave")}
          on={autosave}
          disabled={pending("auto-save")}
          onChange={onAutosave}
        />
      </Row>
      <Row
        id="format-on-save"
        label={t("Format on save")}
        modified={formatOnSave !== FORMAT_ON_SAVE_DEFAULT && !pending("format-on-save")}
        onReset={() => onFormatOnSave(FORMAT_ON_SAVE_DEFAULT)}
        feedback={feedback("format-on-save")}
        info={t(
          "Uses the project's installed formatter for supported files on manual and automatic saves.",
        )}
      >
        <Toggle
          label={t("Format on save")}
          on={formatOnSave}
          disabled={pending("format-on-save")}
          onChange={onFormatOnSave}
        />
      </Row>
    </Group>
  );
}
