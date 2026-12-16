import { useSyncExternalStore } from "react";
import { storedFlag } from "../../../shared/lib/storedSetting";

export const MESSAGE_SUGGESTIONS_DEFAULT = true;
const suggestions = storedFlag(
  "bycoda.messageSuggestions",
  MESSAGE_SUGGESTIONS_DEFAULT,
  "bycoda:message-suggestions",
  true,
);
export const loadMessageSuggestions = () => suggestions.load() === true;
export const saveMessageSuggestions = suggestions.save;
export function useMessageSuggestions() {
  return useSyncExternalStore(
    suggestions.subscribe,
    loadMessageSuggestions,
    () => MESSAGE_SUGGESTIONS_DEFAULT,
  );
}
