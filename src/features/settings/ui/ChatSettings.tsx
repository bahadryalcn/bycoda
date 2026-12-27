import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { t, useLocale } from "../../../shared/i18n";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import {
  TRANSCRIPT_ANCHOR_DEFAULT,
  loadTranscriptAnchor,
  subscribeTranscriptAnchor,
  saveTranscriptAnchor,
} from "../model/appearance";
import {
  AUTO_CONTINUE_INTERRUPTED_DEFAULT,
  MODEL_CONTROLS_DEFAULT,
  RESUME_AT_RESET_DEFAULT,
  loadAutoContinueInterrupted,
  subscribeAutoContinueInterrupted,
  loadModelControls,
  subscribeModelControls,
  loadResumeAtReset,
  subscribeResumeAtReset,
  loadUsageLimitFailover,
  subscribeUsageLimitFailover,
  saveModelControls,
  type ModelControls,
} from "../model/settings";
import { DEFAULT_AGENT_DEFAULTS, type UsageLimitFailover } from "../../tasks/public/agentDefaults";
import { saveAgentDefaultConfirmed } from "../model/agentDefaults";
import {
  Group,
  Row,
  Segmented,
  Toggle,
  useConfirmedPreferences,
} from "../../../shared/ui/settings";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Button } from "../../../shared/ui/Button";
import { OPEN_SESSION_IMPORT_EVENT } from "../../sessions/public/importModel";
import {
  COMPOSER_SPELLING_DEFAULT,
  loadComposerSpelling,
  saveComposerSpelling,
  useComposerSpelling,
} from "../model/composerSpelling";
import { AutoSettleRow } from "./AutoSettleRow";
import { HelperModelsSettings } from "./HelperModelsSettings";
import { RemoteMediaRow } from "./RemoteMediaSettings";
import {
  loadMessageSuggestions,
  MESSAGE_SUGGESTIONS_DEFAULT,
  saveMessageSuggestions,
  useMessageSuggestions,
} from "../model/messageSuggestions";
import { TemplatesSettings } from "./TemplatesSettings";
import "./ChatSettings.css";

/** Chat behavior: prompts, spelling, usage limits, interrupted turns, helper models and templates. Its look lives in Appearance > Chat. */
export function ChatPage() {
  useLocale();
  const spelling = useComposerSpelling();
  const [transcriptAnchor, setTranscriptAnchor] = useStoredPreferenceState(
    loadTranscriptAnchor,
    subscribeTranscriptAnchor,
  );
  const [resumeAtReset, setResumeAtReset] = useStoredPreferenceState(
    loadResumeAtReset,
    subscribeResumeAtReset,
  );
  const [usageLimitFailover, setUsageLimitFailover] = useStoredPreferenceState(
    loadUsageLimitFailover,
    subscribeUsageLimitFailover,
  );
  const [autoContinue, setAutoContinue] = useStoredPreferenceState(
    loadAutoContinueInterrupted,
    subscribeAutoContinueInterrupted,
  );
  const { commit, pending, feedback } = useConfirmedPreferences();
  const suggestions = useMessageSuggestions();
  const changeSuggestions = (next: boolean) =>
    commit("message-suggestions", {
      write: () => saveMessageSuggestions(next),
      verify: () => loadMessageSuggestions() === next,
    });
  const [modelControls, setModelControls] = useStoredPreferenceState(
    loadModelControls,
    subscribeModelControls,
  );
  const onTranscriptAnchor = (next: boolean) => {
    commit("anchor-prompts", {
      write: () => saveTranscriptAnchor(next),
      verify: () => loadTranscriptAnchor() === next,
      onConfirmed: () => setTranscriptAnchor(next),
    });
  };
  const onComposerSpelling = (next: boolean) => {
    commit("composer-spelling", {
      write: () => saveComposerSpelling(next),
      verify: () => loadComposerSpelling() === next,
    });
  };
  const onResumeAtReset = (next: boolean) => {
    commit("resume-at-reset", {
      write: () => saveAgentDefaultConfirmed("resumeAtReset", next, { silent: true }),
      verify: () => loadResumeAtReset() === next,
      onConfirmed: () => setResumeAtReset(next),
    });
  };
  const onUsageLimitFailover = (next: UsageLimitFailover) => {
    commit("usage-limit-failover", {
      write: () => saveAgentDefaultConfirmed("usageLimitFailover", next, { silent: true }),
      verify: () => loadUsageLimitFailover() === next,
      onConfirmed: () => setUsageLimitFailover(next),
    });
  };
  const onAutoContinue = (next: boolean) => {
    commit("auto-continue-interrupted", {
      write: () => saveAgentDefaultConfirmed("autoContinueInterrupted", next, { silent: true }),
      verify: () => loadAutoContinueInterrupted() === next,
      onConfirmed: () => setAutoContinue(next),
    });
  };
  const onModelControls = (next: ModelControls) => {
    commit("model-controls", {
      write: () => saveModelControls(next),
      verify: () => loadModelControls() === next,
      onConfirmed: () => setModelControls(next),
    });
  };
  return (
    <div className="chat-settings settings-topics">
      <Group title={t("Conversation")}>
        <Row
          id="anchor-prompts"
          feedback={feedback("anchor-prompts")}
          label={t("Anchor prompts to top")}
          modified={transcriptAnchor !== TRANSCRIPT_ANCHOR_DEFAULT && !pending("anchor-prompts")}
          onReset={() => onTranscriptAnchor(TRANSCRIPT_ANCHOR_DEFAULT)}
          description={t("Keep your latest prompt at the top while the reply appears below.")}
        >
          <Toggle
            label={t("Anchor prompts to top")}
            on={transcriptAnchor}
            onChange={onTranscriptAnchor}
            disabled={pending("anchor-prompts")}
          />
        </Row>
        <Row
          id="composer-spelling"
          feedback={feedback("composer-spelling")}
          label={t("Spelling and autocorrect")}
          modified={spelling !== COMPOSER_SPELLING_DEFAULT && !pending("composer-spelling")}
          onReset={() => onComposerSpelling(COMPOSER_SPELLING_DEFAULT)}
          description={t(
            "Enable spelling checks and automatic correction where supported by your platform.",
          )}
        >
          <Toggle
            label={t("Spelling and autocorrect")}
            on={spelling}
            onChange={onComposerSpelling}
            disabled={pending("composer-spelling")}
          />
        </Row>
        <Row
          id="model-controls"
          feedback={feedback("model-controls")}
          label={t("Extras summary")}
          modified={modelControls !== MODEL_CONTROLS_DEFAULT && !pending("model-controls")}
          onReset={() => onModelControls(MODEL_CONTROLS_DEFAULT)}
          description={t("Choose whether Extras also shows your active options.")}
        >
          <Segmented
            label={t("Extras summary")}
            value={modelControls}
            options={[
              {
                value: "menu",
                get label() {
                  return t("Compact");
                },
              },
              {
                value: "beside",
                get label() {
                  return t("Show active choices");
                },
              },
            ]}
            onChange={(value) => onModelControls(value as ModelControls)}
            disabled={pending("model-controls")}
          />
        </Row>
        <Row
          id="auto-continue-interrupted"
          feedback={feedback("auto-continue-interrupted")}
          label={t("Automatically continue interrupted turns")}
          modified={
            autoContinue !== AUTO_CONTINUE_INTERRUPTED_DEFAULT &&
            !pending("auto-continue-interrupted")
          }
          onReset={() => onAutoContinue(AUTO_CONTINUE_INTERRUPTED_DEFAULT)}
          info={
            <InfoPopover className="shrink-0">
              <p>
                {t(
                  "When {p0} quit in the middle of a turn and the transcript shows it was cut off, send Continue at the next launch. Turns that finished or are still running are never continued, and nothing is sent when you have queued messages. When off, the chat shows an Interrupted - Continue action instead.",
                  { p0: PRODUCT_IDENTITY.displayName },
                )}
              </p>
            </InfoPopover>
          }
        >
          <Toggle
            label={t("Automatically continue interrupted turns")}
            on={autoContinue}
            onChange={onAutoContinue}
            disabled={pending("auto-continue-interrupted")}
          />
        </Row>
        <Row
          id="message-suggestions"
          feedback={feedback("message-suggestions")}
          label={t("Message suggestions")}
          description={t(
            "Send the last exchange to a helper model after each reply. Press Tab to accept the suggestion.",
          )}
          modified={suggestions !== MESSAGE_SUGGESTIONS_DEFAULT && !pending("message-suggestions")}
          onReset={() => changeSuggestions(MESSAGE_SUGGESTIONS_DEFAULT)}
        >
          <Toggle
            label={t("Message suggestions")}
            on={suggestions}
            onChange={changeSuggestions}
            disabled={pending("message-suggestions")}
          />
        </Row>
        <AutoSettleRow />
        <RemoteMediaRow />
        <HelperModelsSettings />
        <Row
          id="import-history"
          label={t("Conversations from other coding agents")}
          description={t(
            "Bring in local conversations from Claude Code, Codex, Cursor, Grok, OpenCode, Pi, omp, Hermes, Antigravity and OpenClaw.",
          )}
        >
          <Button
            size="sm"
            onClick={() => window.dispatchEvent(new Event(OPEN_SESSION_IMPORT_EVENT))}
          >
            {t("Import history")}
          </Button>
        </Row>
      </Group>
      <Group title={t("Limits")}>
        <Row
          id="resume-at-reset"
          feedback={feedback("resume-at-reset")}
          label={t("Resume at reset")}
          modified={resumeAtReset !== RESUME_AT_RESET_DEFAULT && !pending("resume-at-reset")}
          onReset={() => onResumeAtReset(RESUME_AT_RESET_DEFAULT)}
          info={
            <InfoPopover className="shrink-0">
              <p>
                {t(
                  "When a provider stops a turn at its usage limit, continue the session automatically once the limit resets. You can still cancel it from the notice above the composer.",
                )}
              </p>
              <p>
                {t(
                  "Automatic resumption requires the provider to report when its usage limit resets.",
                )}
              </p>
            </InfoPopover>
          }
        >
          <Toggle
            label={t("Resume at reset")}
            on={resumeAtReset}
            onChange={onResumeAtReset}
            disabled={pending("resume-at-reset")}
          />
        </Row>
        <Row
          id="usage-limit-failover"
          feedback={feedback("usage-limit-failover")}
          label={t("At usage limit, continue on")}
          modified={
            usageLimitFailover !== DEFAULT_AGENT_DEFAULTS.usageLimitFailover &&
            !pending("usage-limit-failover")
          }
          onReset={() => onUsageLimitFailover(DEFAULT_AGENT_DEFAULTS.usageLimitFailover)}
          info={
            <InfoPopover className="shrink-0">
              <p>
                {t(
                  "When a provider stops a chat at its usage limit, continue the same conversation elsewhere instead of waiting for the reset.",
                )}
              </p>
              <p>
                {t(
                  "Another account keeps the model and moves to the next signed-in account of the same provider that still has quota. Model order uses the first eligible model in Settings → Accounts and defaults → Automatic models, skipping the limited account.",
                )}
              </p>
              <p>
                {t(
                  "The switch shows in the conversation. If nothing is available, the limit notice stays and Resume at reset still applies.",
                )}
              </p>
              <p>
                {t(
                  "Saved on this computer. Chats running on another computer follow the setting saved there.",
                )}
              </p>
            </InfoPopover>
          }
        >
          <Segmented
            label={t("At usage limit, continue on")}
            value={usageLimitFailover}
            options={[
              {
                value: "off",
                get label() {
                  return t("Off");
                },
              },
              {
                value: "account",
                get label() {
                  return t("Another account");
                },
              },
              {
                value: "order",
                get label() {
                  return t("Model order");
                },
              },
            ]}
            onChange={(value) => onUsageLimitFailover(value as UsageLimitFailover)}
            disabled={pending("usage-limit-failover")}
          />
        </Row>
      </Group>
      <TemplatesSettings />
    </div>
  );
}
