import { Text } from "../../../../../shared/ui/Text";
import { useState } from "react";
import { t, useLocale } from "../../../../../shared/i18n";
import { Slider as ScaleSlider } from "../../../../../shared/ui/Slider";
import {
  DEFAULT_SESSION_LIST_DISPLAY,
  updateSessionListDisplay,
  useSessionListDisplay,
  type SessionListDensity,
} from "../../../../sessions/public/sessionListDisplay";
import { APPEARANCE_DEFAULTS } from "../../../model/appearancePreferences";
import {
  UI_SCALE_DEFAULT,
  UI_SCALE_MAX,
  UI_SCALE_MIN,
  UI_SCALE_STEP,
} from "../../../model/uiScale";
import { Group, Row, Segmented, Toggle } from "../../../../../shared/ui/settings";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import "./InterfaceSections.css";

const SCALE_MIN = Math.round(UI_SCALE_MIN * 100);
const SCALE_MAX = Math.round(UI_SCALE_MAX * 100);
const SCALE_DEFAULT = Math.round(UI_SCALE_DEFAULT * 100);
// Ticks only: the readout beside the track already names the value, and four labels do not fit a short track.
const SCALE_MARKS = [80, 100, 125, 150].map((value) => ({ value }));
const percent = (value: number) => `${value}%`;

/** Interface scale, control density and sidebar row density; the sidebar itself is the preview. */
export function InterfaceSizeGroup({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const p = a.preferences;
  const display = useSessionListDisplay();
  const scale = Math.round(a.uiScale * 100);
  // The slider previews while dragging; the preference is written on release.
  const [draft, setDraft] = useState<number | null>(null);
  const shownScale = draft ?? scale;
  return (
    <Group title={t("Size and density")}>
      <Row
        id="interface-scale"
        label={t("Interface scale")}
        info={t("You can also use Ctrl+=, Ctrl+-, and Ctrl+0 (Cmd on macOS).")}
        modified={scale !== SCALE_DEFAULT}
        onReset={() => a.onUiScale(SCALE_DEFAULT)}
      >
        <ScaleSlider
          label={t("Interface scale")}
          hideLabel
          showValue={false}
          className="interface-scale-slider"
          value={shownScale}
          min={SCALE_MIN}
          max={SCALE_MAX}
          step={Math.round(UI_SCALE_STEP * 100)}
          marks={SCALE_MARKS}
          format={percent}
          end={
            <Text
              size="caption"
              tone="primary"
              className="min-w-[6ch] shrink-0 text-end tabular-nums"
            >
              {percent(shownScale)}
            </Text>
          }
          onValueChange={setDraft}
          onValueCommit={(value) => {
            setDraft(null);
            a.onUiScale(value);
          }}
        />
      </Row>
      <Row
        id="wheel-zoom"
        label={t("Zoom with Ctrl+wheel")}
        info={t("Code, Markdown, PDF, image and terminal views keep their own Ctrl+wheel zoom.")}
        modified={p.wheelZoom !== APPEARANCE_DEFAULTS.wheelZoom}
        onReset={() => a.onPreferences({ ...p, wheelZoom: APPEARANCE_DEFAULTS.wheelZoom })}
      >
        <Toggle
          label={t("Zoom with Ctrl+wheel")}
          on={p.wheelZoom}
          onChange={(wheelZoom) => a.onPreferences({ ...p, wheelZoom })}
        />
      </Row>
      <Row
        id="control-density"
        label={t("Control density")}
        modified={p.controlDensity !== APPEARANCE_DEFAULTS.controlDensity}
        onReset={() =>
          a.onPreferences({
            ...p,
            controlDensity: APPEARANCE_DEFAULTS.controlDensity,
          })
        }
      >
        <Segmented
          label={t("Control density")}
          value={p.controlDensity}
          options={[
            { value: "compact", label: t("Compact") },
            { value: "comfortable", label: t("Comfortable") },
            { value: "touch", label: t("Touch") },
          ]}
          onChange={(controlDensity) => a.onPreferences({ ...p, controlDensity })}
        />
      </Row>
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
        label={t("Providers")}
        modified={display.showModel !== DEFAULT_SESSION_LIST_DISPLAY.showModel}
        onReset={() =>
          updateSessionListDisplay({ showModel: DEFAULT_SESSION_LIST_DISPLAY.showModel })
        }
      >
        <Toggle
          label={t("Providers")}
          on={display.showModel}
          onChange={(showModel) => updateSessionListDisplay({ showModel })}
        />
      </Row>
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
    </Group>
  );
}
