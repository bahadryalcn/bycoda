import { Text } from "../../../../shared/ui/Text";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { resolveErrorPresentation } from "../../../../shared/ui/errorPresentation";
import { TriangleAlert } from "../../../../shared/ui/icons";
import { isMicrophoneBlocked } from "../../model/microphoneAccess";
import { voiceError } from "../../model/voiceAssistantNotices";
import { isVoiceEngineSentence } from "../../model/voiceEngineMessages";
import { hostFailureSentence } from "../../model/voiceHostFailure";
import { voiceTurnChoiceFailedText } from "../../model/voiceTurnPolicy";
import { isVoiceSetupError, VoiceRecoveryAction } from "../MicrophoneRecoveryAction";

/** Errors whose text is already the owner's next step, so Reconnect is not. */
function isActionableVoiceError(error: string) {
  return (
    error === t("Conversation was not saved. Retry.") ||
    error ===
      t("Current computer presence could not be verified. Mark yourself here before talking.")
  );
}

/** Failures the app already words for the owner: the sentence itself is the title. */
function isAppSentence(error: string) {
  return (
    isVoiceEngineSentence(error) ||
    error === voiceTurnChoiceFailedText() ||
    [
      t("Voice could not connect."),
      t("Couldn’t connect voice. Try again."),
      t("Local voice could not start."),
      t("Voice could not start: the assistant did not respond."),
      t("Voice could not start: the conversation did not respond."),
      t("Voice runtime registration was not confirmed."),
      t("Conversation history is unavailable."),
      t("No local voice is available for this language. The reply is shown here."),
      t("Select a session and speak again."),
      t("That session is no longer available."),
      t("Availability change was not confirmed."),
      t("The stop request could not be confirmed. Check the Room."),
      t("The floating voice window could not open."),
      t("Voice window could not connect. Return to the app and retry."),
    ].includes(error)
  );
}

/** Failures named by their own sentence: the first line is that title, the raw cause follows. */
const titledErrors = () => [t("Could not create session.")];
const ownTitle = (error: string) => {
  const first = error.split("\n", 1)[0]!;
  return titledErrors().includes(first) ? first : undefined;
};

/** An error whose status line says `title` (one of `titledErrors`); the cause stays behind Details. */
export function voiceTitledError(title: string, cause: unknown) {
  const detail = voiceError(cause, "");
  return detail && detail !== title ? `${title}\n${detail}` : title;
}

/** The technical text behind an error's title. */
export function voiceErrorDetail(error: string) {
  const title = ownTitle(error);
  return title && error.length > title.length ? error.slice(title.length + 1) : error;
}

/** The first line of an error without a sentence of its own. It is shown, never only in Details. */
export function voiceErrorReason(error: string) {
  if (voiceErrorTitle(error) !== t("Voice needs attention")) return "";
  const { title, body } = resolveErrorPresentation({ detail: error, surface: "inline" });
  return title ?? body ?? "";
}

/** Whether Reconnect (start the call again) is a sensible next step for this error. */
export function canReconnectVoiceError(error: string) {
  return !isVoiceSetupError(error) && !isActionableVoiceError(error);
}

/**
 * What the status line and the header mark call the error: the next step itself, a mapped
 * sentence for a known failure, or the generic attention line for raw text.
 */
export function voiceErrorTitle(error: string) {
  const own = ownTitle(error);
  if (own) return own;
  if (isVoiceSetupError(error)) return t("Voice setup is needed");
  if (isActionableVoiceError(error) || isAppSentence(error)) return error;
  if (isMicrophoneBlocked(error)) return t("Microphone access is blocked.");
  return hostFailureSentence(error) ?? t("Voice needs attention");
}

/**
 * Compact header mark for a voice error. It carries `data-voice-error`, which tints the whole card.
 * The compact card has no room for the message, so the mark is a button that expands it; the
 * expanded panel shows the notice itself and no mark.
 */
export function VoiceErrorMark({ error, onShow }: { error: string; onShow: () => void }) {
  const title = voiceErrorTitle(error);
  return (
    <Button
      iconOnly
      variant="ghost"
      tone="danger"
      data-voice-error=""
      label={title}
      onClick={onShow}
    >
      <TriangleAlert className="icon-sm" />
    </Button>
  );
}

/** Details, only when there is more technical text than the title and the reason show. */
export function VoiceErrorDetails({ error }: { error: string }) {
  const title = voiceErrorTitle(error);
  return error.trim() !== title && error.trim() !== voiceErrorReason(error) ? (
    <ErrorDetails title={title} detail={voiceErrorDetail(error)} />
  ) : null;
}

/**
 * The rows under the status line, which already names the error through `voiceErrorTitle`: its
 * reason, then the recovery action and a quiet Dismiss. Reconnect is the call dock's one primary
 * button, not repeated here.
 */
export function VoiceErrorNotice({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const setup = isVoiceSetupError(error);
  const blocked = isMicrophoneBlocked(error);
  const reason = voiceErrorReason(error);
  return (
    <Text
      as="div"
      size="caption"
      tone="inherit"
      className="flex flex-col items-center gap-2 text-center"
    >
      {blocked ? (
        // The owner's next step is the full sentence: show it, no raw detail to hide.
        <Text as="p" size="inherit" tone="secondary" className="break-words select-text">
          {/* oxlint-disable-next-line bycoda/no-raw-error-text -- the blocked-microphone message is our own translated instruction, not a caught exception */}
          {error}
        </Text>
      ) : setup ? null : (
        <>
          {reason ? (
            <Text as="p" size="inherit" tone="secondary" className="break-words select-text">
              {reason}
            </Text>
          ) : null}
          <VoiceErrorDetails error={error} />
        </>
      )}
      <div className="flex flex-wrap items-center justify-center gap-2">
        <VoiceRecoveryAction message={error} />
        <Button variant="ghost" onClick={onDismiss}>
          {t("Dismiss")}
        </Button>
      </div>
    </Text>
  );
}
