import { ShortcutKbd } from "../../../shared/ui/ShortcutKbd";
import { Text } from "../../../shared/ui/Text";
import { useDraftValue, type DraftTextStore } from "./composerDraftText";
import { matchesSuggestion } from "./useMessageSuggestion";

/** Paint only. The textarea remains the sole owner of the editable, submittable value. */
export function MessageSuggestion({
  id,
  draft,
  text,
  shell,
}: {
  id: string;
  draft: DraftTextStore;
  text: string;
  shell: boolean;
}) {
  const prefix = useDraftValue(draft, (value) => value);
  if (!matchesSuggestion(text, prefix)) return null;
  return (
    <div
      id={id}
      role="status"
      className={`pointer-events-none absolute inset-0 flex items-start gap-2 overflow-hidden px-3 select-none ${shell ? "py-4" : "py-3"}`}
    >
      <Text
        size="body"
        tone="primary"
        truncate
        className="min-w-0 opacity-55 forced-colors:opacity-100"
      >
        <span className="invisible whitespace-pre">{prefix}</span>
        {text.slice(prefix.length)}
      </Text>
      <ShortcutKbd className="mt-0.5 shrink-0">⇥ Tab</ShortcutKbd>
    </div>
  );
}
