import { MetaLine } from "../../../shared/ui/MetaLine";
import { projectKey } from "../../../shared/lib/paths";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { useState } from "react";
import { useDictionaryDraft } from "../model/voiceSettingsDrafts";
import { normalizeVoiceSettings, readVoiceSettingsResult } from "../model/voiceSettings";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { useConfirm } from "../../../shared/ui/ConfirmDialog";
import { ContinuousList } from "../../../shared/ui/ContinuousList";
import { Pencil, Trash2 } from "../../../shared/ui/icons";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineError } from "../../../shared/ui/InlineError";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { TagInput } from "../../../shared/ui/TagInput";
import { TextField } from "../../../shared/ui/TextField";
import { Text } from "../../../shared/ui/Text";
import { Group, Row, Select, SettingsFeedback } from "../../../shared/ui/settings";
import { isProjectLockedIn } from "../../group-lock/public/lockState";
import { useLockSnapshot } from "../../group-lock/public/useGroupLock";
import { useRecents } from "../../projects/public/recents";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import type { VoiceSettings } from "../model/voiceSettings";

type Entry = VoiceSettings["dictationDictionary"][number];

/** Stored dictionaries are clamped to this many entries by the settings model. */
const DICTIONARY_LIMIT = 500;

/** Same spelling in the same scope; case and surrounding spaces do not make a different term. */
function scopedTermKey(entry: Pick<Entry, "term" | "projectId">) {
  return `${entry.projectId ?? ""}\n${entry.term.trim().toLowerCase()}`;
}

function hasDuplicate(entries: readonly Entry[], candidate: Entry, ignoredIndex: number | null) {
  const key = scopedTermKey(candidate);
  return entries.some((entry, index) => index !== ignoredIndex && scopedTermKey(entry) === key);
}

/**
 * Row identity from term and scope, so a row keeps its DOM when other rows change. Legacy
 * duplicates that already exist in storage get an occurrence suffix to keep keys unique.
 */
function rowIdentities(entries: readonly Entry[]) {
  const seen = new Map<string, number>();
  return entries.map((entry, index) => {
    const base = scopedTermKey(entry);
    const occurrence = (seen.get(base) ?? 0) + 1;
    seen.set(base, occurrence);
    return { entry, index, key: occurrence === 1 ? base : `${base}\n${occurrence}` };
  });
}

/** Owner-saved spelling and spoken aliases, with an explicit project or shared scope. */
export function DictationDictionarySettings({
  settings,
  change,
}: {
  settings: VoiceSettings;
  change: (patch: Partial<VoiceSettings>) => void;
}) {
  useLocale();
  const lock = useLockSnapshot();
  const projects = useRecents().filter(({ path }) => !isProjectLockedIn(lock, path));
  const labels = useProjectLabels();
  const scopeName = (projectId: string) =>
    isProjectLockedIn(lock, projectId)
      ? t("Unavailable")
      : projectDisplayNameFrom(projectId, labels);
  const [{ editing, term, aliases, projectId, editingRevision, conflict }, updateDraft] =
    useDictionaryDraft();
  const [removeError, setRemoveError] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [staleRejection, setStaleRejection] = useState<"full" | "duplicate" | null>(null);
  const { confirm, dialog } = useConfirm();
  const entries = settings.dictationDictionary;
  const rows = rowIdentities(entries);
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  // Filter after assigning storage indices and keys, including for legacy duplicates.
  const visibleRows = needle
    ? rows.filter(({ entry }) =>
        [
          entry.term,
          ...entry.aliases,
          entry.projectId ? scopeName(entry.projectId) : t("Shared across projects"),
        ].some((value) => value.toLowerCase().includes(needle)),
      )
    : rows;
  const editingIndex = typeof editing === "number" ? editing : null;
  const full = entries.length >= DICTIONARY_LIMIT;
  const candidate: Entry = { term: term.trim(), aliases, ...(projectId ? { projectId } : {}) };
  const hasTerm = term.trim() !== "";
  // A conflict re-saves as a new term, so the entry being edited no longer counts as its own copy.
  const duplicateError =
    editing !== null && hasTerm && hasDuplicate(entries, candidate, conflict ? null : editingIndex);
  const duplicateAnywhere = hasTerm && hasDuplicate(entries, candidate, null);
  const begin = (index: number | "new") => {
    const entry = index === "new" ? undefined : entries[index];
    updateDraft({
      term: entry?.term ?? "",
      aliases: entry?.aliases ?? [],
      projectId: entry?.projectId ?? "",
      editing: index,
      editingRevision: JSON.stringify(entries),
      conflict: false,
    });
    setSaveError(false);
    setStaleRejection(null);
  };
  const save = (asNew = false) => {
    if (!term.trim() || editing === null) return;
    // Reread storage at save time so pending storage events from sibling writes are not overwritten.
    // Abort on a failed read rather than falling back to an empty list and wiping saved terms.
    const latestResult = readVoiceSettingsResult();
    if (!latestResult.ok) {
      setSaveError(true);
      return;
    }
    const latestSettings = latestResult.value;
    const current = latestSettings.dictationDictionary;
    const adding = editing === "new" || asNew;
    if (!asNew && editing !== "new" && JSON.stringify(current) !== editingRevision) {
      updateDraft({ conflict: true });
      setStaleRejection(null);
      return;
    }
    if (adding && current.length >= DICTIONARY_LIMIT) {
      setStaleRejection("full");
      return;
    }
    if (hasDuplicate(current, candidate, adding ? null : editingIndex)) {
      setStaleRejection("duplicate");
      return;
    }
    const entry = candidate;
    const patch = {
      dictationDictionary: adding
        ? [...current, entry]
        : current.map((previous, index) => (index === editing ? entry : previous)),
    };
    try {
      change(patch);
      const expected = normalizeVoiceSettings({ ...latestSettings, ...patch }).dictationDictionary;
      const verified = readVoiceSettingsResult();
      if (
        !verified.ok ||
        JSON.stringify(verified.value.dictationDictionary) !== JSON.stringify(expected)
      )
        throw new Error("Preference not persisted");
      updateDraft({ editing: null });
      setSaveError(false);
      setStaleRejection(null);
    } catch {
      setSaveError(true);
    }
  };
  const remove = async (entry: Entry, index: number) => {
    const confirmed = await confirm({
      title: t("Remove {p0}?", { p0: entry.term }),
      message: t("The term and its spoken aliases are removed from the dictionary."),
      confirmLabel: t("Remove"),
      danger: true,
    });
    if (!confirmed) return;
    // The list may have changed while the question was open, so find the entry again.
    const currentResult = readVoiceSettingsResult();
    if (!currentResult.ok) {
      setRemoveError(true);
      return;
    }
    const current = currentResult.value.dictationDictionary;
    const same = (other: Entry) => JSON.stringify(other) === JSON.stringify(entry);
    const target = current[index] && same(current[index]) ? index : current.findIndex(same);
    const dictationDictionary = current.filter((_, item) => item !== target);
    try {
      change({ dictationDictionary });
      const verified = readVoiceSettingsResult();
      setRemoveError(
        !verified.ok ||
          JSON.stringify(verified.value.dictationDictionary) !==
            JSON.stringify(dictationDictionary),
      );
    } catch {
      setRemoveError(true);
    }
  };
  const fullReason = t("The dictionary is full at {p0} terms. Remove a term to add another.", {
    p0: String(DICTIONARY_LIMIT),
  });
  const duplicateReason = t(
    "This term is already saved in this scope. Edit the saved term instead.",
  );
  const scopeOptions = [
    { value: "", label: t("Shared across projects") },
    ...projects.map(({ path }) => ({
      value: projectKey(path),
      label: projectDisplayNameFrom(path, labels),
    })),
    ...(projectId && !projects.some(({ path }) => projectKey(path) === projectId)
      ? [{ value: projectId, label: scopeName(projectId) }]
      : []),
  ];
  return (
    <Group
      id="dictation-dictionary"
      title={t("Dictionary")}
      description={t("Names and technical terms you use often.")}
      action={
        editing === null ? (
          <Button
            variant="secondary"
            size="sm"
            // ui-drift-ignore: disabled-without-reason -- the group warning shows the limit while full
            disabled={full}
            onClick={() => begin("new")}
          >
            {t("Add term")}
          </Button>
        ) : undefined
      }
      feedback={
        removeError ? (
          <SettingsFeedback state="error">
            {t("The term could not be removed. Try Remove again.")}
          </SettingsFeedback>
        ) : full ? (
          <SettingsFeedback state="warning">{fullReason}</SettingsFeedback>
        ) : undefined
      }
    >
      {dialog}
      {editing !== null ? (
        <Row label={editing === "new" ? t("New term") : t("Edit term")} stacked>
          <div className="flex w-full min-w-0 flex-col gap-3">
            <TextField
              label={t("Preferred spelling")}
              value={term}
              maxLength={200}
              onChange={(event) => {
                setStaleRejection(null);
                updateDraft({ term: event.target.value });
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isImeComposition(event.nativeEvent)) save();
              }}
              autoFocus
              autoComplete="off"
            />
            <TagInput
              label={t("Spoken aliases")}
              value={aliases}
              maxTags={30}
              placeholder={t("Type an alias and press Enter")}
              inputProps={{ maxLength: 200 }}
              onValueChange={(aliases) => {
                setStaleRejection(null);
                updateDraft({ aliases });
              }}
            />
            <Select
              label={t("Dictionary scope")}
              value={projectId}
              options={scopeOptions}
              onChange={(projectId) => {
                setStaleRejection(null);
                updateDraft({ projectId });
              }}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                size="sm"
                disabled={!hasTerm || (editing === "new" && full) || duplicateError}
                disabledReason={
                  !hasTerm
                    ? t("Enter a term first.")
                    : duplicateError
                      ? duplicateReason
                      : fullReason
                }
                onClick={() => save()}
              >
                {t("Save")}
              </Button>
              {conflict ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={!hasTerm || full || duplicateAnywhere}
                  disabledReason={
                    !hasTerm
                      ? t("Enter a term first.")
                      : duplicateAnywhere
                        ? duplicateReason
                        : fullReason
                  }
                  onClick={() => save(true)}
                >
                  {t("Add as new term")}
                </Button>
              ) : null}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setStaleRejection(null);
                  updateDraft({ editing: null });
                }}
              >
                {t("Cancel")}
              </Button>
            </div>
            {duplicateError || staleRejection === "duplicate" ? (
              <InlineError>{duplicateReason}</InlineError>
            ) : null}
            {staleRejection === "full" ? <InlineError>{fullReason}</InlineError> : null}
            {saveError ? (
              <InlineError>
                {t("The term could not be saved. Your draft is kept. Try Save again.")}
              </InlineError>
            ) : null}
            {conflict ? (
              <InlineError>
                {t(
                  "The dictionary changed while you were editing. Your draft is kept. Add it as a new term or cancel.",
                )}
              </InlineError>
            ) : null}
          </div>
        </Row>
      ) : null}
      {entries.length === 0 ? (
        editing === null ? (
          <EmptyState size="inline" inset="row" description={t("No terms yet.")} />
        ) : null
      ) : (
        <Row label={t("Terms")} stacked>
          <div className="flex w-full min-w-0 flex-col gap-2">
            <SearchInput
              appearance="field"
              aria-label={t("Search dictionary")}
              placeholder={t("Search dictionary")}
              clearable={visibleRows.length > 0}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {visibleRows.length === 0 ? (
              <EmptyState
                size="inline"
                context="list"
                kind="filtered"
                description={t("No matches")}
                resetLabel={t("Clear search")}
                onReset={() => setQuery("")}
              />
            ) : (
              <ContinuousList
                stateKey="voice-dictation-dictionary"
                label={t("Dictionary")}
                items={visibleRows}
                itemKey={(row) => row.key}
                requiredKey={editingIndex === null ? null : (rows[editingIndex]?.key ?? null)}
                renderItem={({ entry, index }) => (
                  <div className="flex min-w-0 items-start gap-2 py-2">
                    <div className="min-w-0 flex-1">
                      <Text as="div" wrap="anywhere">
                        {entry.term}
                      </Text>
                      {entry.projectId || entry.aliases.length ? (
                        <MetaLine
                          items={[
                            entry.projectId ? scopeName(entry.projectId) : "",
                            entry.aliases.join(", "),
                          ]}
                        />
                      ) : null}
                    </div>
                    <Button
                      iconOnly
                      variant="ghost"
                      size="sm"
                      disabled={editing !== null}
                      disabledReason={t("Save or cancel the term you are editing first.")}
                      label={t("Edit {p0}", { p0: entry.term })}
                      onClick={() => begin(index)}
                    >
                      <Pencil className="icon-sm" />
                    </Button>
                    <Button
                      iconOnly
                      variant="ghost"
                      size="sm"
                      tone="danger"
                      disabled={editing !== null}
                      disabledReason={t("Save or cancel the term you are editing first.")}
                      label={t("Remove {p0}", { p0: entry.term })}
                      onClick={() => void remove(entry, index)}
                    >
                      <Trash2 className="icon-sm" />
                    </Button>
                  </div>
                )}
              />
            )}
          </div>
        </Row>
      )}
    </Group>
  );
}
