import { useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { COLLAPSED_PROJECT_RAIL_MODE_DEFAULT } from "../../../model/settings";
import {
  DEFAULT_SESSION_LIST_DISPLAY,
  GROUP_DELAY_MAX_MS,
  GROUP_DELAY_MIN_MS,
  updateSessionListDisplay,
  useSessionListDisplay,
  type SessionListDensity,
} from "../../../../sessions/public/sessionListDisplay";
import { Group, Row, Segmented, Slider, Toggle } from "../../../../../shared/ui/settings";
import { resetGroupDelay } from "../appearanceResets";
import type { AppearanceSettings } from "../../useAppearanceSettings";

/** Sidebar rows, the collapsed project rail and drag grouping; the sidebar itself is the preview. */
export function InterfaceLayoutGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const display = useSessionListDisplay();
  // The delay has no preview, so it is written on release rather than on every drag tick.
  const [delayDraft, setDelayDraft] = useState<number | null>(null);
  const delay = delayDraft ?? display.groupDelayMs;
  return (
    <Group title={t("Sidebar")}>
      <Row
        id="session-list"
        label={t("Row density")}
        modified={display.density !== DEFAULT_SESSION_LIST_DISPLAY.density}
        onReset={() => updateSessionListDisplay({ density: DEFAULT_SESSION_LIST_DISPLAY.density })}
      >
        <Segmented<SessionListDensity>
          label={t("Row density")}
          value={display.density}
          options={[
            { value: "compact", label: t("Compact") },
            { value: "standard", label: t("Standard") },
            { value: "detailed", label: t("Detailed") },
          ]}
          onChange={(density) => updateSessionListDisplay({ density })}
        />
      </Row>
      <Row
        id="session-list-providers"
        label={t("Show provider and model")}
        modified={display.showModel !== DEFAULT_SESSION_LIST_DISPLAY.showModel}
        onReset={() =>
          updateSessionListDisplay({ showModel: DEFAULT_SESSION_LIST_DISPLAY.showModel })
        }
      >
        <Toggle
          label={t("Show provider and model")}
          on={display.showModel}
          onChange={(showModel) => updateSessionListDisplay({ showModel })}
        />
      </Row>
      {/* Compact rows never draw the branch line, whatever the provider marks show. */}
      <Row
        label={t("Show branch")}
        dependsOn={display.density !== "compact"}
        modified={display.showBranch !== DEFAULT_SESSION_LIST_DISPLAY.showBranch}
        onReset={() =>
          updateSessionListDisplay({ showBranch: DEFAULT_SESSION_LIST_DISPLAY.showBranch })
        }
      >
        <Toggle
          label={t("Show branch")}
          on={display.showBranch}
          onChange={(showBranch) => updateSessionListDisplay({ showBranch })}
        />
      </Row>
      <Row
        id="collapsed-project-rail"
        label={t("Collapsed project rail")}
        info={t(
          "Keep project navigation available as a compact icon rail, or hide the rail completely.",
        )}
        modified={a.collapsedProjectRailMode !== COLLAPSED_PROJECT_RAIL_MODE_DEFAULT}
        onReset={() => a.onCollapsedProjectRailMode(COLLAPSED_PROJECT_RAIL_MODE_DEFAULT)}
      >
        <Segmented
          label={t("Collapsed project rail")}
          value={a.collapsedProjectRailMode}
          options={[
            {
              value: "compact",
              get label() {
                return t("Icon rail");
              },
            },
            {
              value: "hidden",
              get label() {
                return t("Hidden");
              },
            },
          ]}
          onChange={a.onCollapsedProjectRailMode}
        />
      </Row>
      <Row
        label={t("Drag delay to group sessions")}
        info={t("How long a dragged session rests on another before they form a group.")}
        modified={display.groupDelayMs !== DEFAULT_SESSION_LIST_DISPLAY.groupDelayMs}
        onReset={resetGroupDelay}
      >
        <Slider
          label={t("Drag delay to group sessions")}
          value={delay}
          display={t("{p1} ms", { p1: delay })}
          min={GROUP_DELAY_MIN_MS}
          max={GROUP_DELAY_MAX_MS}
          step={50}
          onChange={setDelayDraft}
          onValueCommit={(groupDelayMs) => {
            updateSessionListDisplay({ groupDelayMs });
            setDelayDraft(null);
          }}
        />
      </Row>
    </Group>
  );
}
