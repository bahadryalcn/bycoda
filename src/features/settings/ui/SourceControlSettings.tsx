import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { t, useLocale } from "../../../shared/i18n";
import {
  DIFF_VIEWER_DEFAULT,
  loadDiffViewer,
  saveDiffViewer,
  subscribeDiffViewer,
  type DiffViewer,
} from "../model/settings";
import { Group, Row, Segmented, useConfirmedPreferences } from "../../../shared/ui/settings";
import { Button } from "../../../shared/ui/Button";
import { openModelsSettings } from "../public/modelsSettingsLink";
import { ExactGitRewindSetting } from "./WorkspaceSettings";

export function SourceControlSettings() {
  useLocale();
  const [diffViewer, setDiffViewer] = useStoredPreferenceState(loadDiffViewer, subscribeDiffViewer);
  const { commit, pending, feedback } = useConfirmedPreferences();
  const onDiffViewer = (next: DiffViewer) => {
    commit("diff-view", {
      write: () => {
        saveDiffViewer(next);
        setDiffViewer(loadDiffViewer());
      },
      verify: () => loadDiffViewer() === next,
    });
  };
  return (
    <div className="source-control-settings settings-topics">
      <Group title={t("Source Control")}>
        <Row
          id="git-generation-default"
          label={t("Model")}
          info={t("Commit and pull request generation")}
        >
          <Button variant="link" onClick={() => openModelsSettings("roles")}>
            {t("Manage models")}
          </Button>
        </Row>

        <Row
          id="diff-view"
          label={t("Diff view")}
          modified={diffViewer !== DIFF_VIEWER_DEFAULT && !pending("diff-view")}
          onReset={() => onDiffViewer(DIFF_VIEWER_DEFAULT)}
          feedback={feedback("diff-view")}
        >
          <Segmented
            label={t("Diff view")}
            value={diffViewer}
            disabled={pending("diff-view")}
            options={[
              { value: "editor", label: t("Editor") },
              { value: "unified", label: t("Unified") },
            ]}
            onChange={onDiffViewer}
          />
        </Row>
        <ExactGitRewindSetting />
      </Group>
    </div>
  );
}
