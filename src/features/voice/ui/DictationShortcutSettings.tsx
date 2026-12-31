import { useContext } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { IS_WIN } from "../../../platform/tauri/platform";
import { openSettingsSection } from "../../settings/public/settingsLink";
import { useKeybindingShortcut } from "../../settings/public/useKeybindingShortcut";
import { formatNumber, t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import {
  Group,
  RevealedSetting,
  Segmented,
  Select,
  SettingsFeedback,
  Toggle,
} from "../../../shared/ui/settings";
import { DICTATION_PROVIDER_NAMES } from "../model/dictationModels";
import { DICTATION_COMMAND } from "../model/dictationShortcut";
import {
  DICTATION_HOLD_TIMES,
  VOICE_SETTINGS_DEFAULTS as DEFAULTS,
  type DictationDestination,
  type DictationIsland,
  type DictationIslandPosition,
  type DictationMode,
  type VoiceSettings,
} from "../model/voiceSettings";
import { VoicePreferenceRow as Row } from "./VoicePreferenceRow";

/** Windows-only dictation rows that settings search can reveal while dictation is off. */
export const WINDOWS_DICTATION_ROW_IDS: readonly string[] = [
  "dictation-global",
  "dictation-mode",
  "dictation-send-on-release",
  "dictation-send-on-second-press",
  "dictation-destination",
  "dictation-island",
  "dictation-island-position",
];

/** Whether this session is running in the Windows desktop app. */
export function isWindowsDesktopDictation(): boolean {
  return IS_WIN && typeof isTauri === "function" && isTauri();
}

function modeDescription(mode: DictationMode): string {
  if (mode === "tap") return t("Press the shortcut once to start and again to stop.");
  if (mode === "pushToTalk")
    return t("Hold the shortcut past the hold time while speaking, then release it to finish.");
  return t("Hold the shortcut to start, then press it again to stop.");
}

function destinationDescription(destination: DictationDestination): string {
  if (destination === "copy")
    return t(
      "Shows dictated text in the floating indicator so you can copy it without overwriting your clipboard.",
    );
  if (destination === "insert")
    return t(
      "Tries to insert text into the same verified editable field you started in, and falls back to copy if it cannot be verified.",
    );
  return t(
    "Places dictated text in your last active bycoda chat when you start dictation outside the app.",
  );
}

/** Dictation shortcut, mode, global targeting and floating indicator controls. */
export function DictationShortcutSettings({
  settings,
  change,
}: {
  settings: VoiceSettings;
  change: (patch: Partial<VoiceSettings>) => void;
}) {
  const key = useKeybindingShortcut(DICTATION_COMMAND);
  const revealed = useContext(RevealedSetting);
  const windowsDesktop = isWindowsDesktopDictation();
  const showHoldTime =
    !windowsDesktop || settings.dictationMode !== "tap" || revealed === "dictation-hold-time";
  const showSendOnRelease =
    windowsDesktop &&
    (settings.dictationMode === "pushToTalk" || revealed === "dictation-send-on-release");
  const showDestination =
    windowsDesktop && (settings.dictationGlobal || revealed === "dictation-destination");

  return (
    <>
      <Group title={t("Shortcuts")}>
        <Row
          id="dictation-key"
          label={t("Dictation key")}
          description={
            windowsDesktop
              ? t(
                  "Uses the shortcut assigned in Settings → Shortcuts. Choose how it starts and whether it works outside bycoda.",
                )
              : t("Hold the shortcut in the message box to start. Press it again to stop.")
          }
        >
          <Button
            variant="secondary"
            size="sm"
            aria-label={t("Change {p0} shortcut", { p0: t("Dictation key") })}
            onClick={() => openSettingsSection("keybindings")}
          >
            {key ?? t("Disabled")}
          </Button>
        </Row>
        {windowsDesktop ? (
          <Row
            id="dictation-global"
            label={t("Shortcut scope")}
            description={
              !settings.dictationGlobal
                ? settings.dictationEngine === "local"
                  ? t(
                      "This device only. Choose Windows to use the shortcut outside bycoda with speech recognition on this computer.",
                    )
                  : t(
                      "This device only. Choose Windows to use the shortcut outside bycoda and send audio to {p0}.",
                      {
                        p0: DICTATION_PROVIDER_NAMES[settings.dictationEngine],
                      },
                    )
                : settings.dictationEngine === "local"
                  ? t(
                      "This device only. Windows listens for your dictation shortcut outside bycoda using speech recognition on this computer.",
                    )
                  : t(
                      "This device only. Windows listens for your dictation shortcut outside bycoda and sends audio to {p0}.",
                      { p0: DICTATION_PROVIDER_NAMES[settings.dictationEngine] },
                    )
            }
            descriptionVisible
            modified={settings.dictationGlobal !== DEFAULTS.dictationGlobal}
            onReset={() => change({ dictationGlobal: DEFAULTS.dictationGlobal })}
            feedback={
              settings.dictationGlobal && !key ? (
                <SettingsFeedback
                  state="warning"
                  action={{
                    label: t("Shortcuts"),
                    onClick: () => openSettingsSection("keybindings"),
                  }}
                >
                  {t(
                    "Assign a dictation shortcut in Settings → Shortcuts to use dictation outside bycoda.",
                  )}
                </SettingsFeedback>
              ) : undefined
            }
          >
            <Segmented
              label={t("Shortcut scope")}
              value={settings.dictationGlobal ? "windows" : "app"}
              options={[
                { value: "app", label: t("bycoda") },
                { value: "windows", label: t("Windows") },
              ]}
              onChange={(value) => change({ dictationGlobal: value === "windows" })}
            />
          </Row>
        ) : null}
        {showDestination ? (
          <Row
            id="dictation-destination"
            label={t("When outside bycoda")}
            description={destinationDescription(settings.dictationDestination)}
            descriptionVisible
            modified={settings.dictationDestination !== DEFAULTS.dictationDestination}
            onReset={() => change({ dictationDestination: DEFAULTS.dictationDestination })}
          >
            <Select
              hideLabel
              label={t("When outside bycoda")}
              value={settings.dictationDestination}
              options={[
                { value: "session", label: t("Last active chat") },
                { value: "copy", label: t("Preview and copy") },
                { value: "insert", label: t("Insert into focused field") },
              ]}
              onChange={(value) => change({ dictationDestination: value as DictationDestination })}
            />
          </Row>
        ) : null}
        {windowsDesktop ? (
          <Row
            id="dictation-mode"
            label={t("Shortcut mode")}
            description={modeDescription(settings.dictationMode)}
            modified={settings.dictationMode !== DEFAULTS.dictationMode}
            onReset={() => change({ dictationMode: DEFAULTS.dictationMode })}
          >
            <Select
              hideLabel
              label={t("Shortcut mode")}
              value={settings.dictationMode}
              options={[
                { value: "hold", label: t("Hold to start") },
                { value: "tap", label: t("Tap to toggle") },
                { value: "pushToTalk", label: t("Push to talk") },
              ]}
              onChange={(value) => change({ dictationMode: value as DictationMode })}
            />
          </Row>
        ) : null}
        {showHoldTime ? (
          <Row
            id="dictation-hold-time"
            label={t("Hold time")}
            modified={settings.dictationHoldMs !== DEFAULTS.dictationHoldMs}
            onReset={() => change({ dictationHoldMs: DEFAULTS.dictationHoldMs })}
          >
            <Select
              hideLabel
              label={t("Hold time")}
              value={String(settings.dictationHoldMs)}
              options={DICTATION_HOLD_TIMES.map((ms) => ({
                value: String(ms),
                label:
                  ms === 1000 ? t("1 second") : t("{p0} seconds", { p0: formatNumber(ms / 1000) }),
              }))}
              onChange={(value) => change({ dictationHoldMs: Number(value) })}
            />
          </Row>
        ) : null}
        {windowsDesktop &&
        (settings.dictationMode !== "pushToTalk" ||
          revealed === "dictation-send-on-second-press") ? (
          <Row
            id="dictation-send-on-second-press"
            label={t("Send on second press")}
            modified={settings.dictationSendOnSecondPress !== DEFAULTS.dictationSendOnSecondPress}
            onReset={() =>
              change({ dictationSendOnSecondPress: DEFAULTS.dictationSendOnSecondPress })
            }
          >
            <Toggle
              label={t("Send on second press")}
              on={settings.dictationSendOnSecondPress}
              onChange={(dictationSendOnSecondPress) => change({ dictationSendOnSecondPress })}
            />
          </Row>
        ) : null}
        {showSendOnRelease ? (
          <Row
            id="dictation-send-on-release"
            label={t("Send on release")}
            description={t(
              "In push-to-talk mode, sends the dictated message on release in an eligible bycoda chat. When off, text stays in the draft.",
            )}
            descriptionVisible
            modified={settings.dictationSendOnRelease !== DEFAULTS.dictationSendOnRelease}
            onReset={() => change({ dictationSendOnRelease: DEFAULTS.dictationSendOnRelease })}
          >
            <Toggle
              label={t("Send on release")}
              on={settings.dictationSendOnRelease}
              onChange={(value) => change({ dictationSendOnRelease: value })}
            />
          </Row>
        ) : null}
      </Group>
      {windowsDesktop ? (
        <Group title={t("Floating indicator")}>
          <Row
            id="dictation-island"
            label={t("Show floating indicator")}
            description={t(
              "Automatic shows the floating indicator when dictating outside a visible message box. Always shows it whenever dictation runs.",
            )}
            modified={settings.dictationIsland !== DEFAULTS.dictationIsland}
            onReset={() => change({ dictationIsland: DEFAULTS.dictationIsland })}
          >
            <Segmented
              label={t("Show floating indicator")}
              value={settings.dictationIsland}
              options={[
                { value: "auto", label: t("Automatic") },
                { value: "always", label: t("Always") },
              ]}
              onChange={(value) => change({ dictationIsland: value as DictationIsland })}
            />
          </Row>
          <Row
            id="dictation-island-position"
            label={t("Position")}
            description={t(
              "Choose whether the floating indicator appears at the top or bottom edge of the screen.",
            )}
            modified={settings.dictationIslandPosition !== DEFAULTS.dictationIslandPosition}
            onReset={() => change({ dictationIslandPosition: DEFAULTS.dictationIslandPosition })}
          >
            <Segmented
              label={t("Position")}
              value={settings.dictationIslandPosition}
              options={[
                { value: "top", label: t("Top") },
                { value: "bottom", label: t("Bottom") },
              ]}
              onChange={(value) =>
                change({ dictationIslandPosition: value as DictationIslandPosition })
              }
            />
          </Row>
        </Group>
      ) : null}
    </>
  );
}
