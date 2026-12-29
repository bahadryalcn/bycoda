import { t } from "../../../shared/i18n";

/** The voice engines' own English sentences and their translations. */
const engineSentences = (): [string, string][] => [
  ["Microphone lost.", t("Microphone lost.")],
  [
    "Voice capture reached its limit. Finish this turn before continuing.",
    t("Voice capture reached its limit. Finish this turn before continuing."),
  ],
  [
    "Voice connection is too slow. Start voice again.",
    t("Voice connection is too slow. Start voice again."),
  ],
  [
    "Some of your speech was lost. Please say it again.",
    t("Some of your speech was lost. Please say it again."),
  ],
  ["Voice connection failed. Start voice again.", t("Voice connection failed. Start voice again.")],
  ["Voice connection permission denied.", t("Voice connection permission denied.")],
  ["Voice connection closed.", t("Voice connection closed.")],
  ["The voice request failed.", t("The voice request failed.")],
  [
    "Voice narration response identity was not confirmed.",
    t("Voice narration response identity was not confirmed."),
  ],
  [
    "Semantic voice input identity could not be confirmed.",
    t("Semantic voice input identity could not be confirmed."),
  ],
  ["Semantic voice input timed out.", t("Semantic voice input timed out.")],
  [
    "Semantic voice commit identity could not be confirmed.",
    t("Semantic voice commit identity could not be confirmed."),
  ],
  [
    "Voice input cleanup was not confirmed. Start voice again.",
    t("Voice input cleanup was not confirmed. Start voice again."),
  ],
  [
    "Semantic voice transcript identity could not be confirmed.",
    t("Semantic voice transcript identity could not be confirmed."),
  ],
  [
    "Voice tool result delivery failed. Read its status before retrying.",
    t("Voice tool result delivery failed. Read its status before retrying."),
  ],
  [
    "Voice response timed out. Start voice again.",
    t("Voice response timed out. Start voice again."),
  ],
  [
    "Voice playback is suspended. Start voice again.",
    t("Voice playback is suspended. Start voice again."),
  ],
  [
    "The selected speaker could not be opened. Replies play on the system default.",
    t("The selected speaker could not be opened. Replies play on the system default."),
  ],
  [
    "This system cannot switch speakers. Replies play on the system default.",
    t("This system cannot switch speakers. Replies play on the system default."),
  ],
  [
    "The speaker had a problem. Audio was restarted on the system default.",
    t("The speaker had a problem. Audio was restarted on the system default."),
  ],
  [
    "The selected microphone could not be opened. Voice still uses the previous one.",
    t("The selected microphone could not be opened. Voice still uses the previous one."),
  ],
  [
    "The system default speaker could not be opened. Check it, then start voice again.",
    t("The system default speaker could not be opened. Check it, then start voice again."),
  ],
  ["Invalid speech audio.", t("Invalid speech audio.")],
  [
    "Local voice disconnected. Start voice again.",
    t("Local voice disconnected. Start voice again."),
  ],
  [
    "Speech recognition is busy. Please speak again.",
    t("Speech recognition is busy. Please speak again."),
  ],
  [
    "Local speech recognition failed. Please speak again.",
    t("Local speech recognition failed. Please speak again."),
  ],
  ["Local voice playback completion failed.", t("Local voice playback completion failed.")],
  ["Local voice playback failed.", t("Local voice playback failed.")],
  [
    "Natural voice disconnected. Check voice setup in Voice settings.",
    t("Natural voice disconnected. Check voice setup in Voice settings."),
  ],
  [
    "Natural voice disconnected. Check voice setup in Chat settings.",
    t("Natural voice disconnected. Check voice setup in Voice settings."),
  ],
  [
    "The natural voice could not start. Check the voice installation and available memory in Voice settings.",
    t(
      "The natural voice could not start. Check the voice installation and available memory in Voice settings.",
    ),
  ],
  [
    "The natural voice could not start. Check the voice installation and available memory in Chat settings.",
    t(
      "The natural voice could not start. Check the voice installation and available memory in Voice settings.",
    ),
  ],
  [
    "Local voice playback failed. Check the voice installation in Voice settings.",
    t("Local voice playback failed. Check the voice installation in Voice settings."),
  ],
  [
    "Local voice playback failed. Check the voice installation in Chat settings.",
    t("Local voice playback failed. Check the voice installation in Voice settings."),
  ],
  [
    "Add your ElevenLabs API key in Voice settings.",
    t("Add your ElevenLabs API key in Voice settings."),
  ],
  [
    "Add your ElevenLabs API key in Chat settings.",
    t("Add your ElevenLabs API key in Voice settings."),
  ],
  [
    "ElevenLabs rejected the API key. Update it in Voice settings.",
    t("ElevenLabs rejected the API key. Update it in Voice settings."),
  ],
  [
    "ElevenLabs rejected the API key. Update it in Chat settings.",
    t("ElevenLabs rejected the API key. Update it in Voice settings."),
  ],
  [
    "GPU voice is unavailable. Install GPU support or choose CPU in Voice settings.",
    t("GPU voice is unavailable. Install GPU support or choose CPU in Voice settings."),
  ],
  [
    "GPU voice is unavailable. Install GPU support or choose CPU in Chat settings.",
    t("GPU voice is unavailable. Install GPU support or choose CPU in Voice settings."),
  ],
];

const HOST_ERROR_PREFIX = /^(?:Error:\s*)?(?:Host rejected request:\s*)?/i;

/**
 * The voice engines report failures as English sentences (some are provider text). This maps the
 * engines' own sentences (with or without a Host bridge prefix) to their translations and passes
 * any other text through unchanged.
 */
export function voiceEngineMessage(message: string): string {
  const normalized = message.trim().replace(HOST_ERROR_PREFIX, "");
  return engineSentences().find(([english]) => english === normalized)?.[1] ?? message;
}

/** Whether `text` is a translated engine sentence, so it is written for the owner. */
export function isVoiceEngineSentence(text: string): boolean {
  return engineSentences().some(([, translated]) => translated === text);
}

/** The Host appends the failed step, and sometimes the installer's output, to this sentence. */
const GGUF_INSTALL_FAILURE = "Could not install the local GGUF dictation runtime (";

/** Whether a known message carries specifics its translation leaves out, so Details must show it. */
export function localModelMessageHasDetail(message: string): boolean {
  return message.startsWith(GGUF_INSTALL_FAILURE);
}

/** The local model manager's own sentences, translated; undefined for anything else (raw Host text). */
export function knownLocalModelMessage(message: string): string | undefined {
  if (message.startsWith(GGUF_INSTALL_FAILURE))
    return t("Could not install the local GGUF dictation runtime.");
  switch (message) {
    case "Invalid local transcription model.":
      return t("Invalid local transcription model.");
    case "Voice model directory is not a regular folder.":
      return t("Voice model directory is not a regular folder.");
    case "Voice model management is unavailable while the host is closing.":
      return t("Voice model management is unavailable while the host is closing.");
    case "Invalid model action.":
      return t("Invalid model action.");
    case "Disconnect voice before managing models.":
      return t("Disconnect voice before managing models.");
    case "Another model action is running.":
      return t("Another model action is running.");
    case "Model action cancelled.":
      return t("Model action cancelled.");
    case "Model action failed.":
      return t("Model action failed.");
    case "Download this model before testing it.":
      return t("Download this model before testing it.");
    case "Complete voice setup before managing models.":
      return t("Complete voice setup before managing models.");
    case "Model could not be loaded by the local recognizer.":
      return t("Model could not be loaded by the local recognizer.");
    case "Downloaded model is incomplete.":
      return t("Downloaded model is incomplete.");
    case "Downloaded model is incomplete. Download it again to repair it.":
      return t("Downloaded model is incomplete. Download it again to repair it.");
    case "Not enough disk space for the model download. Free space and try again.":
      return t("Not enough disk space for the model download. Free space and try again.");
    case "The model download could not write to the bycoda voice folder. Check its permissions and try again.":
      return t(
        "The model download could not write to the Bycoda voice folder. Check its permissions and try again.",
      );
    case "The download stalled: no data arrived for several minutes. Check the connection and try again.":
      return t(
        "The download stalled: no data arrived for several minutes. Check the connection and try again.",
      );
    case "The download took longer than the maximum allowed time and was stopped. Try again on a faster connection.":
      return t(
        "The download took longer than the maximum allowed time and was stopped. Try again on a faster connection.",
      );
    case "The voice Python runtime could not be started. Run voice setup again.":
      return t("The voice Python runtime could not be started. Run voice setup again.");
    case "The model downloader produced too much output and was stopped. Try again.":
      return t("The model downloader produced too much output and was stopped. Try again.");
    case "The huggingface_hub package is missing from the voice environment. Run voice setup again.":
      return t(
        "The huggingface_hub package is missing from the voice environment. Run voice setup again.",
      );
    case "A Python package the downloader needs is missing from the voice environment. Run voice setup again.":
      return t(
        "A Python package the downloader needs is missing from the voice environment. Run voice setup again.",
      );
    case "A downloaded model file failed verification. Delete the partial model and download it again.":
      return t(
        "A downloaded model file failed verification. Delete the partial model and download it again.",
      );
    case "A downloaded model file failed verification. Try downloading it again.":
      return t("A downloaded model file failed verification. Try downloading it again.");
    case "The model repository is not available from the download service. Try again later.":
      return t("The model repository is not available from the download service. Try again later.");
    case "The connection to the model download service failed. Check the connection and try again.":
      return t(
        "The connection to the model download service failed. Check the connection and try again.",
      );
    case "The voice model folder could not be prepared for download.":
      return t("The voice model folder could not be prepared for download.");
    case "GGUF dictation models are unavailable on this platform.":
      return t("GGUF dictation models are unavailable on this platform.");
    case "The local dictation runtime folder is invalid.":
      return t("The local dictation runtime folder is invalid.");
    case "Installing GGUF dictation models requires npm on this computer.":
      return t("Installing GGUF dictation models requires npm on this computer.");
    case "Could not install the local GGUF dictation runtime.":
      return t("Could not install the local GGUF dictation runtime.");
    case "Model download exceeded its catalog size.":
      return t("Model download exceeded its catalog size.");
    default:
      return undefined;
  }
}
