import { t, useLocale } from "../../../shared/i18n";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { DashboardSquare, Inbox, StickyNote, Globe } from "../../../shared/ui/icons";
import {
  useWorkspaceFeatures,
  workspaceFeatureSettings,
  type WorkspaceFeatureId,
} from "../model/workspaceFeatures";
import { isSocialExperimentalEnabled, useExperimentalFeature } from "../model/experimentalFeatures";
import { Row, Toggle, useConfirmedPreferences } from "../../../shared/ui/settings";

/** The workspace tools a user can show or hide, translated for the current language. */
export function workspaceFeatureChoices() {
  const choices: {
    id: WorkspaceFeatureId;
    label: string;
    description: string;
    icon: typeof Globe;
  }[] = [
    {
      id: "tasks",
      label: t("Workflows"),
      description: t("Plan work, repeat it on a schedule and follow your agents' progress."),
      icon: DashboardSquare,
    },
    {
      id: "inbox",
      label: t("Inbox"),
      description: t("Bring issues and pull requests into your workspace."),
      icon: Inbox,
    },
    {
      id: "notes",
      label: t("Notes"),
      description: t("Keep project notes and reusable context close by."),
      icon: StickyNote,
    },
  ];
  if (isSocialExperimentalEnabled()) {
    choices.push({
      id: "social",
      label: t("Social Media"),
      description: t("Manage social accounts, drafts and conversations."),
      icon: Globe,
    });
  }
  return choices;
}

export function WorkspaceToolsHelp() {
  useLocale();
  return (
    <InfoPopover label={t("About workspace tools")} width={340}>
      <p>
        {t(
          "Controls navigation visibility. Hiding this tool does not stop work or change permissions.",
        )}
      </p>
    </InfoPopover>
  );
}

export function WorkspaceFeatureSettings() {
  useLocale();
  useExperimentalFeature("social");
  const features = useWorkspaceFeatures();
  const { commit, pending, feedback } = useConfirmedPreferences();
  const save = (id: WorkspaceFeatureId, next: boolean) => {
    const setting = workspaceFeatureSettings[id];
    commit(id, {
      write: () => {
        setting.save(next);
      },
      verify: () => setting.load() === next,
    });
  };
  // Every workspace tool is visible by default.
  return workspaceFeatureChoices().map(({ id, label, description }) => (
    <Row
      key={id}
      id={id === "notes" ? "notes" : `workspace-${id}`}
      label={label}
      description={description}
      modified={!features[id] && !pending(id)}
      onReset={() => save(id, true)}
      feedback={feedback(id)}
    >
      <Toggle
        label={label}
        on={features[id]}
        disabled={pending(id)}
        onChange={(next) => save(id, next)}
      />
    </Row>
  ));
}
