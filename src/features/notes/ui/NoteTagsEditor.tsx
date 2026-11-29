import { t, useLocale } from "../../../shared/i18n";
import { useRef, useState } from "react";
import type { NativeInputPublication } from "../../../shared/lib/native-input-observer";
import { TagInput } from "../../../shared/ui/TagInput";
import { Badge } from "../../../shared/ui/Badge";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import { Plus } from "../../../shared/ui/icons";
import { MAX_NOTE_TAGS, normalizeNoteTags } from "../notes";
import {
  NOTE_TAG_PRESETS,
  noteTagPresetLabel,
  noteTagSuggestions,
} from "../model/noteTagSuggestions";
import "./note-editor.css";

/**
 * Tags as compact chips plus a quiet "Add tag" button. The button reveals a short inline input in its
 * place (the chips stay where they are); Enter adds, and Escape or leaving the empty input folds it
 * back. A draft in the input keeps it open; suggestions open in a popover anchored to the input.
 */
export function NoteTagsEditor({
  tags,
  availableTags = [],
  onChange,
  inputObserver,
  inputPublication,
}: {
  tags: string[];
  availableTags?: readonly string[];
  onChange: (tags: string[]) => void;
  inputObserver?: import("../../../shared/lib/native-input-observer").NativeInputObserver;
  inputPublication?: NativeInputPublication;
}) {
  useLocale();
  const root = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const suggestions = noteTagSuggestions(availableTags, tags);
  const canAdd = tags.length < MAX_NOTE_TAGS && suggestions.length > 0;
  const full = tags.length >= MAX_NOTE_TAGS;
  const collapse = (focusButton: boolean) => {
    restoreFocus.current = focusButton;
    setOpen(false);
    setEditing(false);
  };
  // The input exists from the render after editing began, which is before suggestions can open.
  const field = editing && open ? (root.current?.querySelector("input") ?? null) : null;
  return (
    // oxlint-disable-next-line jsx-a11y/no-static-element-interactions -- Escape and blur bubble from the tag input and buttons inside; the wrapper is not a focus target.
    <div
      ref={root}
      className="note-tags"
      onKeyDown={(event) => {
        if (!editing || event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (event.target instanceof HTMLInputElement && event.target.value) {
          // A draft keeps the editor open; only the suggestions step aside (this commits before the event moves on).
          setOpen(false);
          return;
        }
        event.stopPropagation();
        collapse(true);
      }}
      onBlur={(event) => {
        if (!editing || open) return;
        const next = event.relatedTarget;
        if (next instanceof Node && event.currentTarget.contains(next)) return;
        const input = event.currentTarget.querySelector("input");
        if (!input?.value) collapse(false);
      }}
    >
      {editing ? (
        <TagInput
          className="note-tags-input"
          fieldVariant="inline"
          inputObserver={inputObserver}
          inputPublication={inputPublication}
          label={t("Tags")}
          hideLabel
          value={tags}
          maxTags={MAX_NOTE_TAGS}
          normalize={normalizeNoteTags}
          backspaceBehavior="remove"
          formatTag={(tag) => `#${tag}`}
          placeholder={t("Add tag…")}
          removeLabel={(tag) => t("Remove #{p0}", { p0: tag })}
          inputProps={{
            "aria-label": t("Add note tag"),
            spellCheck: false,
            autoComplete: "off",
            autoFocus: true,
            onFocus: () => setOpen(canAdd),
            onClick: () => setOpen(canAdd),
          }}
          onValueChange={(next) => {
            if (!sameTags(next, tags)) onChange(next);
          }}
        />
      ) : (
        <>
          {tags.map((tag) => (
            <Badge
              key={tag}
              size="xs"
              data-tag={tag}
              onRemove={() => onChange(tags.filter((candidate) => candidate !== tag))}
              removeLabel={t("Remove #{p0}", { p0: tag })}
            >
              {`#${tag}`}
            </Badge>
          ))}
          {full ? null : (
            <Button
              ref={(node) => {
                if (node && restoreFocus.current) {
                  restoreFocus.current = false;
                  node.focus();
                }
              }}
              variant="ghost"
              size="sm"
              startIcon={<Plus className="icon-xs" />}
              onClick={() => setEditing(true)}
            >
              {t("Add tag")}
            </Button>
          )}
        </>
      )}
      {field && canAdd ? (
        <Popover
          anchor={field}
          side="bottom"
          align="start"
          width={280}
          padding={8}
          flow="scroll"
          variant="compact"
          passive
          restoreFocus={false}
          dismissOnEscape={false}
          onDismiss={() => setOpen(false)}
        >
          <div role="group" aria-label={t("Suggested tags")} className="flex flex-wrap gap-1">
            {suggestions.map((tag) => {
              const preset = NOTE_TAG_PRESETS.find((candidate) => candidate.value === tag);
              return (
                <Button
                  key={tag}
                  variant="secondary"
                  size="sm"
                  disabled={tags.length >= MAX_NOTE_TAGS}
                  disabledReason={t("Up to {p0} tags per note", { p0: MAX_NOTE_TAGS })}
                  onClick={() => {
                    const next = normalizeNoteTags([...tags, tag]);
                    if (!sameTags(next, tags)) onChange(next);
                  }}
                >
                  {preset ? noteTagPresetLabel(preset.value) : `#${tag}`}
                </Button>
              );
            })}
          </div>
        </Popover>
      ) : null}
    </div>
  );
}

export function sameTags(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((tag, index) => tag === right[index]);
}
