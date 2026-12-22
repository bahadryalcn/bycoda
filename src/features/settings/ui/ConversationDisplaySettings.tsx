import { useSyncExternalStore } from "react";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { t, useLocale } from "../../../shared/i18n";
import {
  loadStreamingTextMode,
  subscribeStreamingTextMode,
  type StreamingTextMode,
} from "../model/settings";
import { DEFAULT_AGENT_DEFAULTS } from "../../tasks/public/agentDefaults";
import { APPEARANCE_DEFAULTS } from "../model/appearancePreferences";
import {
  TRANSCRIPT_LAYOUT_DEFAULT,
  loadTranscriptLayout,
  saveTranscriptLayout,
  subscribeTranscriptLayout,
  type TranscriptLayout,
} from "../model/appearance";
import { saveAgentDefaultConfirmed } from "../model/agentDefaults";
import {
  Row,
  Segmented,
  Select,
  Toggle,
  useConfirmedPreferences,
} from "../../../shared/ui/settings";
import { toolVisibility, type ToolVisibility } from "../model/toolVisibility";
import type { AppearanceSettings } from "./useAppearanceSettings";

/** How the conversation is laid out and animated: transcript layout, width, word wrap and streaming. */
export function ConversationDisplaySettings({ appearance: a }: { appearance: AppearanceSettings }) {
  useLocale();
  const p = a.preferences;
  const { commit, pending, feedback } = useConfirmedPreferences();
  const [visibility, setVisibility] = useStoredPreferenceState(
    toolVisibility.load,
    toolVisibility.subscribe,
  );
  const saveVisibility = (next: ToolVisibility) =>
    commit("tool-visibility", {
      write: () => toolVisibility.save(next),
      verify: () => toolVisibility.load() === next,
      onConfirmed: () => setVisibility(next),
    });
  const saveMode = (next: StreamingTextMode) =>
    commit("streaming-text-mode", {
      // The row reports the failure; a toast would say it a second time.
      write: () => saveAgentDefaultConfirmed("streamingTextMode", next, { silent: true }),
      verify: () => loadStreamingTextMode() === next,
    });
  const [transcriptLayout, setTranscriptLayout] = useStoredPreferenceState(
    loadTranscriptLayout,
    subscribeTranscriptLayout,
  );
  const saveLayout = (next: TranscriptLayout) =>
    commit("transcript-layout", {
      write: () => saveTranscriptLayout(next),
      verify: () => loadTranscriptLayout() === next,
      onConfirmed: () => setTranscriptLayout(next),
    });
  const streamingTextMode = useSyncExternalStore(
    subscribeStreamingTextMode,
    loadStreamingTextMode,
    loadStreamingTextMode,
  );
  return (
    <>
      <Row
        id="transcript-layout"
        feedback={feedback("transcript-layout")}
        label={t("Transcript layout")}
        modified={transcriptLayout !== TRANSCRIPT_LAYOUT_DEFAULT && !pending("transcript-layout")}
        onReset={() => saveLayout(TRANSCRIPT_LAYOUT_DEFAULT)}
        description={t("Choose a wider transcript or compact chat bubbles.")}
      >
        <Segmented
          label={t("Transcript layout")}
          value={transcriptLayout}
          disabled={pending("transcript-layout")}
          options={[
            { value: "full", label: t("Full width") },
            { value: "chat", label: t("Chat") },
          ]}
          onChange={saveLayout}
        />
      </Row>
      <Row
        id="tool-visibility"
        label={t("Tool calls")}
        feedback={feedback("tool-visibility")}
        modified={visibility !== "all" && !pending("tool-visibility")}
        onReset={() => saveVisibility("all")}
      >
        <Select
          hideLabel
          label={t("Tool calls")}
          value={visibility}
          disabled={pending("tool-visibility")}
          options={[
            { value: "all", label: t("Show all") },
            { value: "hide-successful", label: t("Hide successful") },
            { value: "hide-all", label: t("Hide all") },
            { value: "zen", label: t("Summary only") },
          ]}
          onChange={(value) => saveVisibility(value as ToolVisibility)}
        />
      </Row>
      <Row
        id="chat-width"
        label={t("Chat width")}
        modified={p.chatWidth !== APPEARANCE_DEFAULTS.chatWidth}
        onReset={() => a.onPreferences({ ...p, chatWidth: APPEARANCE_DEFAULTS.chatWidth })}
      >
        <Segmented
          label={t("Chat width")}
          value={p.chatWidth}
          options={[
            {
              value: "comfortable",
              get label() {
                return t("Comfortable");
              },
            },
            {
              value: "wide",
              get label() {
                return t("Wide");
              },
            },
            {
              value: "full",
              get label() {
                return t("Full width");
              },
            },
          ]}
          onChange={(value) =>
            a.onPreferences({
              ...p,
              chatWidth: value,
            })
          }
        />
      </Row>
      <Row
        id="code-word-wrap"
        label={t("Word wrap")}
        modified={p.wordWrap !== APPEARANCE_DEFAULTS.wordWrap}
        onReset={() => a.onPreferences({ ...p, wordWrap: APPEARANCE_DEFAULTS.wordWrap })}
      >
        <Toggle
          label={t("Word wrap")}
          on={p.wordWrap}
          onChange={(wordWrap) => a.onPreferences({ ...p, wordWrap })}
        />
      </Row>
      <Row
        id="streaming-text-mode"
        feedback={feedback("streaming-text-mode")}
        label={t("Streaming text animation")}
        modified={
          streamingTextMode !== DEFAULT_AGENT_DEFAULTS.streamingTextMode &&
          !pending("streaming-text-mode")
        }
        onReset={() => saveMode(DEFAULT_AGENT_DEFAULTS.streamingTextMode)}
      >
        <Segmented
          label={t("Streaming text animation")}
          value={streamingTextMode}
          disabled={pending("streaming-text-mode")}
          options={[
            { value: "paced", label: t("Paced") },
            { value: "adaptive", label: t("Adaptive") },
            { value: "instant", label: t("Instant") },
          ]}
          onChange={saveMode}
        />
      </Row>
    </>
  );
}
