import { useContext, useState, type ReactNode } from "react";
import { Tab, TabList, TabPanel, Tabs } from "../../../shared/ui/Tabs";
import { RevealedSetting } from "../../../shared/ui/settings";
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

function sourceControlTab(id: string | null) {
  return !id || ["git-generation-default", "diff-view", "exact-git-rewind"].includes(id)
    ? "preferences"
    : "repository";
}

export function SourceControlPage({
  children,
  revealRequest = 0,
}: {
  children: ReactNode;
  revealRequest?: number;
}) {
  useLocale();
  const revealed = useContext(RevealedSetting);
  const [selection, setSelection] = useState(() => ({
    tab: sourceControlTab(revealed),
    revealed,
    revealRequest,
  }));
  if (selection.revealed !== revealed || selection.revealRequest !== revealRequest) {
    setSelection({ tab: sourceControlTab(revealed), revealed, revealRequest });
  }
  return (
    <Tabs
      value={selection.tab}
      onValueChange={(tab) => setSelection({ tab, revealed, revealRequest })}
    >
      <TabList label={t("Source Control")} scroll="wrap">
        <Tab value="preferences">{t("General")}</Tab>
        <Tab value="repository">{t("Worktrees")}</Tab>
      </TabList>
      <TabPanel value="preferences" keepMounted className="pt-3">
        <SourceControlSettings />
      </TabPanel>
      <TabPanel value="repository" keepMounted className="pt-3">
        {children}
      </TabPanel>
    </Tabs>
  );
}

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
      <Group title={null}>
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
