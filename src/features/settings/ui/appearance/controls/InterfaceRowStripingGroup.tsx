import { t, useLocale } from "../../../../../shared/i18n";
import { APPEARANCE_DEFAULTS, type RowStripeTone } from "../../../model/appearancePreferences";
import { Group, Row, Segmented, Toggle } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";

/** Alternating sidebar row shading toggles for projects/crews, groups, sessions and folders. */
export function InterfaceRowStripingGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const p = a.preferences;
  const anyEnabled =
    p.stripedProjects || p.stripedGroups || p.stripedSessions || p.stripedSessionFolders;
  const anyModified =
    p.stripedProjects !== APPEARANCE_DEFAULTS.stripedProjects ||
    p.stripedGroups !== APPEARANCE_DEFAULTS.stripedGroups ||
    p.stripedSessions !== APPEARANCE_DEFAULTS.stripedSessions ||
    p.stripedSessionFolders !== APPEARANCE_DEFAULTS.stripedSessionFolders ||
    p.rowStripeTone !== APPEARANCE_DEFAULTS.rowStripeTone;
  const resetAll = () =>
    a.onPreferences({
      ...p,
      stripedProjects: APPEARANCE_DEFAULTS.stripedProjects,
      stripedGroups: APPEARANCE_DEFAULTS.stripedGroups,
      stripedSessions: APPEARANCE_DEFAULTS.stripedSessions,
      stripedSessionFolders: APPEARANCE_DEFAULTS.stripedSessionFolders,
      rowStripeTone: APPEARANCE_DEFAULTS.rowStripeTone,
    });

  return (
    <Group
      id="alternating-row-stripes"
      title={t("Alternating row stripes")}
      modified={anyModified}
      onReset={resetAll}
    >
      <Row
        id="row-stripe-projects"
        label={t("Projects")}
        info={t("Shade every other project and crew row in the left rail.")}
        modified={p.stripedProjects !== APPEARANCE_DEFAULTS.stripedProjects}
        onReset={() =>
          a.onPreferences({ ...p, stripedProjects: APPEARANCE_DEFAULTS.stripedProjects })
        }
      >
        <Toggle
          label={t("Projects")}
          on={p.stripedProjects}
          onChange={(stripedProjects) => a.onPreferences({ ...p, stripedProjects })}
        />
      </Row>
      <Row
        id="row-stripe-groups"
        label={t("Groups")}
        info={t("Shade every other project group and grouped project row.")}
        modified={p.stripedGroups !== APPEARANCE_DEFAULTS.stripedGroups}
        onReset={() => a.onPreferences({ ...p, stripedGroups: APPEARANCE_DEFAULTS.stripedGroups })}
      >
        <Toggle
          label={t("Groups")}
          on={p.stripedGroups}
          onChange={(stripedGroups) => a.onPreferences({ ...p, stripedGroups })}
        />
      </Row>
      <Row
        id="row-stripe-sessions"
        label={t("Sessions")}
        info={t("Shade every other session row in the sidebar.")}
        modified={p.stripedSessions !== APPEARANCE_DEFAULTS.stripedSessions}
        onReset={() =>
          a.onPreferences({ ...p, stripedSessions: APPEARANCE_DEFAULTS.stripedSessions })
        }
      >
        <Toggle
          label={t("Sessions")}
          on={p.stripedSessions}
          onChange={(stripedSessions) => a.onPreferences({ ...p, stripedSessions })}
        />
      </Row>
      <Row
        id="row-stripe-session-folders"
        label={t("Session folders")}
        info={t("Shade every other session folder row in the sidebar.")}
        modified={p.stripedSessionFolders !== APPEARANCE_DEFAULTS.stripedSessionFolders}
        onReset={() =>
          a.onPreferences({
            ...p,
            stripedSessionFolders: APPEARANCE_DEFAULTS.stripedSessionFolders,
          })
        }
      >
        <Toggle
          label={t("Session folders")}
          on={p.stripedSessionFolders}
          onChange={(stripedSessionFolders) => a.onPreferences({ ...p, stripedSessionFolders })}
        />
      </Row>
      <Row
        id="row-stripe-tone"
        label={t("Stripe tone")}
        info={t(
          "Tint strength for alternating rows. Hover, selection and custom colors stay visible above it.",
        )}
        dependsOn={anyEnabled}
        modified={p.rowStripeTone !== APPEARANCE_DEFAULTS.rowStripeTone}
        onReset={() => a.onPreferences({ ...p, rowStripeTone: APPEARANCE_DEFAULTS.rowStripeTone })}
      >
        <Segmented<RowStripeTone>
          label={t("Stripe tone")}
          value={p.rowStripeTone}
          options={[
            { value: "subtle", label: t("Subtle") },
            { value: "medium", label: t("Strong") },
            { value: "accent", label: t("Accent") },
          ]}
          onChange={(rowStripeTone) => a.onPreferences({ ...p, rowStripeTone })}
        />
      </Row>
    </Group>
  );
}
