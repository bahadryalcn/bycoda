import { useRef, useState } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { Popover } from "../../../shared/ui/Popover";
import { TagInput } from "../../../shared/ui/TagInput";
import { Plus, Trash2, X } from "../../../shared/ui/icons";
import { SearchableProjectPicker } from "../../projects/public/SearchableProjectPicker";
import type { RecentProject } from "../../projects/public/recents";
import { MAX_NOTE_TAGS, normalizeNoteTags } from "../notes";
import {
  NOTE_TAG_PRESETS,
  noteTagPresetLabel,
  noteTagSuggestions,
} from "../model/noteTagSuggestions";

/** Actions for the selected library notes: select all, move, tag, delete and cancel. */
export function NoteBulkActions({
  count,
  allSelected,
  someSelected,
  canSelectAll,
  busy,
  busyReason,
  recents,
  activeCwd,
  availableTags,
  onSelectAll,
  onMove,
  onAddTag,
  onDelete,
  onCancel,
}: {
  count: number;
  allSelected: boolean;
  someSelected: boolean;
  canSelectAll: boolean;
  busy: boolean;
  busyReason: string;
  recents: RecentProject[];
  activeCwd?: string;
  availableTags: readonly string[];
  onSelectAll: (checked: boolean) => void;
  onMove: (path: string) => void;
  onAddTag: (tag: string) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  useLocale();
  const tagButton = useRef<HTMLButtonElement>(null);
  const [tagOpen, setTagOpen] = useState(false);
  const suggestions = noteTagSuggestions(availableTags, []);
  const addTag = (tag: string) => {
    const [normalized] = normalizeNoteTags([tag]);
    setTagOpen(false);
    if (normalized) onAddTag(normalized);
  };
  return (
    <div {...surfaceAttributes({ frame: "pane", edge: "block-end" }, "note-bulk-actions")}>
      <Checkbox
        aria-label={t("Select all filtered notes")}
        disabled={busy || !canSelectAll}
        disabledReason={busy ? busyReason : t("No notes to select.")}
        checked={allSelected}
        indeterminate={someSelected && !allSelected}
        onChange={(event) => onSelectAll(event.target.checked)}
        label={t("{p0} selected", { p0: count })}
        size="caption"
        tone="secondary"
        className="note-select-all"
      />
      <SearchableProjectPicker
        cwd="~"
        recents={recents}
        railCwd={activeCwd}
        mode="move"
        chooseLabel={t("Move selected notes to project")}
        disabled={busy}
        disabledReason={busyReason}
        compact
        onSelectProject={onMove}
      />
      <Button
        ref={tagButton}
        variant="ghost"
        disabled={busy}
        disabledReason={busyReason}
        aria-haspopup="dialog"
        aria-expanded={tagOpen}
        startIcon={<Plus className="icon-xs" />}
        onClick={() => setTagOpen((open) => !open)}
      >
        {t("Add tag")}
      </Button>
      <Button
        variant="ghost"
        tone="danger"
        iconOnly
        label={t("Delete selected")}
        tooltip={t("Delete selected")}
        disabled={busy}
        disabledReason={busyReason}
        onClick={onDelete}
      >
        <Trash2 className="icon-sm" />
      </Button>
      <Button
        variant="ghost"
        iconOnly
        label={t("Clear selection")}
        tooltip={t("Clear selection")}
        disabled={busy}
        disabledReason={busyReason}
        onClick={onCancel}
      >
        <X className="icon-sm" />
      </Button>
      {tagOpen ? (
        <Popover
          anchor={tagButton}
          kind="dialog"
          aria-label={t("Add tag to selected notes")}
          width={280}
          padding={8}
          flow="scroll"
          onDismiss={() => setTagOpen(false)}
        >
          <div className="flex flex-col gap-2">
            <TagInput
              fieldVariant="compact"
              label={t("Tags")}
              hideLabel
              value={[]}
              maxTags={MAX_NOTE_TAGS}
              normalize={normalizeNoteTags}
              formatTag={(tag) => `#${tag}`}
              placeholder={t("Add tag…")}
              inputProps={{
                "aria-label": t("Tag for selected notes"),
                spellCheck: false,
                autoComplete: "off",
                autoFocus: true,
              }}
              onValueChange={(next) => {
                const tag = next[next.length - 1];
                if (tag) addTag(tag);
              }}
            />
            <div className="flex flex-wrap gap-1">
              {suggestions.map((tag) => {
                const preset = NOTE_TAG_PRESETS.find((candidate) => candidate.value === tag);
                return (
                  <Button key={tag} variant="secondary" size="sm" onClick={() => addTag(tag)}>
                    {preset ? noteTagPresetLabel(preset.value) : `#${tag}`}
                  </Button>
                );
              })}
            </div>
          </div>
        </Popover>
      ) : null}
    </div>
  );
}
