import { Text } from "../../../../shared/ui/Text";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { ErrorDetails } from "../../../../shared/ui/ErrorDetails";
import { TriangleAlert } from "../../../../shared/ui/icons";
import { isMicrophoneBlocked } from "../../model/microphoneAccess";
import { voiceError } from "../../model/voiceAssistantNotices";
import { hostFailureSentence } from "../../model/voiceHostFailure";
import { isVoiceSetupError, VoiceRecoveryAction } from "../MicrophoneRecoveryAction";

/** Errors whose text is already the owner's next step; every other error is a technical detail. */
export function isActionableVoiceError(error: string | undefined) {
  return (
    error === t("Conversation was not saved. Retry.") ||
    error ===
      t("Current computer presence could not be verified. Mark yourself here before talking.")
  );
}

/** Connection failures the voice engine already words for the owner; Reconnect is their next step. */
function isConnectionSentence(error: string) {
  return [
    t("Voice connection failed. Start voice again."),
    t("Voice connection closed."),
    t("Voice connection permission denied."),
    t("Voice connection is too slow. Start voice again."),
    t("Voice response timed out. Start voice again."),
    t("Local voice disconnected. Start voice again."),
    t("Voice could not connect."),
    t("Couldn’t connect voice. Try again."),
  ].includes(error);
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

/** Whether Reconnect (start the call again) is a sensible next step for this error. */
export function canReconnectVoiceError(error: string) {
  return !isVoiceSetupError(error) && !isActionableVoiceError(error);
}

/**
 * What the status line and the header mark call the error: the next step itself, a mapped
 * sentence for a known Host or connection failure, or the generic attention line for raw text.
 */
export function voiceErrorTitle(error: string) {
  const own = ownTitle(error);
  if (own) return own;
  if (isVoiceSetupError(error)) return t("Voice setup is needed");
  if (isActionableVoiceError(error) || isConnectionSentence(error)) return error;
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

/**
 * The detail row under the status line, which already names the error through
 * `voiceErrorTitle`: raw transport text behind Details, the recovery action and a quiet Dismiss,
 * side by side. Reconnect is the call dock's one primary button, not repeated here.
 */
export function VoiceErrorNotice({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  const title = voiceErrorTitle(error);
  const setup = isVoiceSetupError(error);
  const blocked = isMicrophoneBlocked(error);
  // Sentences the owner can act on as written have no technical detail to hide.
  const showDetails = !setup && !blocked && title !== error;
  return (
    <Text as="div" size="caption" tone="inherit" className="flex flex-col gap-2">
      {blocked ? (
        // The owner's next step is the full sentence: show it, no raw detail to hide.
        <Text as="p" size="inherit" tone="secondary" className="break-words select-text">
          {/* oxlint-disable-next-line bycoda/no-raw-error-text -- the blocked-microphone message is our own translated instruction, not a caught exception */}
          {error}
        </Text>
      ) : null}
      <div className="flex flex-wrap items-center justify-center gap-2">
        {showDetails ? <ErrorDetails title={title} detail={voiceErrorDetail(error)} /> : null}
        <VoiceRecoveryAction message={error} />
        <Button variant="ghost" onClick={onDismiss}>
          {t("Dismiss")}
        </Button>
      </div>
    </Text>
  );
}
