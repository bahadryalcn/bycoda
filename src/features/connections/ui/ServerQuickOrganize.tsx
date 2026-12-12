import { useRef, useState, type KeyboardEvent } from "react";
import { t, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { InlineError } from "../../../shared/ui/InlineError";
import { Popover, type PopoverAnchor } from "../../../shared/ui/Popover";
import { Text } from "../../../shared/ui/Text";
import { TextField } from "../../../shared/ui/TextField";
import { Check, Plus } from "../../../shared/ui/icons";
import {
  updateServerMetadata,
  type ServerMetadataPatch,
  type ServerRecord,
} from "../model/serverInventory";

/** Which one-click organizer is open: the group picker or the tag picker. */
export type ServerOrganizeKind = "group" | "tags";

/** Every group name in the inventory, sorted, without blanks or repeats. */
export const serverGroups = (servers: readonly ServerRecord[]) =>
  [
    ...new Set(servers.flatMap((server) => (server.metadata.group ? [server.metadata.group] : []))),
  ].sort((a, b) => a.localeCompare(b));

/** Every tag in the inventory, sorted, without repeats. */
export const serverTags = (servers: readonly ServerRecord[]) =>
  [...new Set(servers.flatMap((server) => server.metadata.tags))].sort((a, b) =>
    a.localeCompare(b),
  );

const fold = (value: string) => value.trim().toLocaleLowerCase();

/** Enter commits the typed name; composing input (IME) never commits half a word. */
const onEnter = (commit: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  commit();
};

/**
 * Group picker: existing groups and "Not in a group" are one click each; typing narrows them and
 * Enter assigns the match or creates a new group with the typed name. Saves immediately, then closes.
 */
export function ServerGroupPicker({
  server,
  groups,
  save,
  onDone,
}: {
  server: ServerRecord;
  groups: readonly string[];
  save: (patch: ServerMetadataPatch) => Promise<void>;
  onDone: () => void;
}) {
  useLocale();
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);
  const current = server.metadata.group ?? "";
  const name = draft.trim();
  const exact = groups.find((group) => fold(group) === fold(name));
  const shown = name ? groups.filter((group) => fold(group).includes(fold(name))) : groups;
  const pick = async (group: string) => {
    if (pending.current) return;
    if (group === current) return onDone();
    pending.current = true;
    setSaving(true);
    setFailed(false);
    try {
      await save({ group });
      onDone();
    } catch {
      setFailed(true);
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };
  const option = (group: string, label: string) => (
    <li key={group || "none"}>
      <Button
        variant="item"
        fullWidth
        selected={group === current}
        aria-current={group === current ? "true" : undefined}
        disabled={saving}
        data-server-group-option={group}
        endIcon={
          group === current ? <Check aria-hidden className="icon-sm" strokeWidth={1.5} /> : null
        }
        onClick={() => void pick(group)}
      >
        <Text as="span" size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
          {label}
        </Text>
      </Button>
    </li>
  );
  return (
    <div className="flex flex-col gap-2">
      <TextField
        hideLabel
        fieldSize="sm"
        label={t("New group name")}
        placeholder={t("New group…")}
        value={draft}
        maxLength={100}
        disabled={saving}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onEnter(() => {
          if (name) void pick(exact ?? name);
        })}
      />
      <ul className="flex max-h-64 min-w-0 flex-col overflow-y-auto">
        {name ? null : option("", t("Not in a group"))}
        {shown.map((group) => option(group, group))}
        {name && !exact ? (
          <li>
            <Button
              variant="item"
              fullWidth
              disabled={saving}
              aria-label={`${t("New group")}: ${name}`}
              startIcon={<Plus aria-hidden className="icon-sm" strokeWidth={1.5} />}
              trailing={
                <Text as="span" size="caption" tone="muted" className="shrink-0">
                  {t("New group")}
                </Text>
              }
              onClick={() => void pick(name)}
            >
              <Text as="span" size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
                {name}
              </Text>
            </Button>
          </li>
        ) : null}
      </ul>
      {failed ? <InlineError>{t("Couldn’t save server organization.")}</InlineError> : null}
    </div>
  );
}

/**
 * Tag picker: every tag in the inventory is a one-click toggle chip, and Enter adds the typed tag.
 * Each change saves at once (in order); the picker stays open for the next tag.
 */
export function ServerTagPicker({
  server,
  tags,
  save,
}: {
  server: ServerRecord;
  tags: readonly string[];
  save: (patch: ServerMetadataPatch) => Promise<void>;
}) {
  useLocale();
  const [applied, setApplied] = useState(server.metadata.tags);
  const [draft, setDraft] = useState("");
  const [failed, setFailed] = useState(false);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const commit = (next: string[]) => {
    setApplied(next);
    setFailed(false);
    queue.current = queue.current.then(() => save({ tags: next })).catch(() => setFailed(true));
  };
  // Tags added here stay listed (and removable) before the inventory reloads.
  const known = [...new Set([...tags, ...applied])];
  const name = draft.trim();
  const shown = name ? known.filter((tag) => fold(tag).includes(fold(name))) : known;
  const toggle = (tag: string) =>
    commit(applied.includes(tag) ? applied.filter((entry) => entry !== tag) : [...applied, tag]);
  const add = () => {
    if (!name) return;
    const existing = known.find((tag) => fold(tag) === fold(name));
    setDraft("");
    if (existing && applied.includes(existing)) return;
    commit([...applied, existing ?? name]);
  };
  return (
    <div className="flex flex-col gap-2">
      <TextField
        hideLabel
        fieldSize="sm"
        label={t("Add a tag")}
        placeholder={t("Add a tag…")}
        value={draft}
        maxLength={100}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onEnter(add)}
      />
      {shown.length > 0 ? (
        <ul aria-label={t("Tags")} className="flex max-h-48 flex-wrap gap-1 overflow-y-auto">
          {shown.map((tag) => {
            const on = applied.includes(tag);
            return (
              <li key={tag} className="min-w-0">
                <Button
                  variant="chip"
                  size="sm"
                  pressed={on}
                  data-server-tag-option={tag}
                  className="max-w-full"
                  startIcon={
                    on ? (
                      <Check aria-hidden className="icon-xs" strokeWidth={1.5} />
                    ) : (
                      <Plus aria-hidden className="icon-xs" strokeWidth={1.5} />
                    )
                  }
                  onClick={() => toggle(tag)}
                >
                  <Text as="span" size="inherit" tone="inherit" truncate>
                    {tag}
                  </Text>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <Text size="caption" tone="muted">
          {t("No tags")}
        </Text>
      )}
      {failed ? <InlineError>{t("Couldn’t save server organization.")}</InlineError> : null}
    </div>
  );
}

/** One popover for either organizer, anchored to the chip, action or menu point that opened it. */
export function ServerOrganizePopover({
  server,
  servers,
  kind,
  anchor,
  onDismiss,
}: {
  server: ServerRecord;
  servers: readonly ServerRecord[];
  kind: ServerOrganizeKind;
  anchor: PopoverAnchor;
  onDismiss: () => void;
}) {
  useLocale();
  const save = (patch: ServerMetadataPatch) => updateServerMetadata(server.id, patch);
  return (
    <Popover
      anchor={anchor}
      align="start"
      width={kind === "tags" ? 300 : 260}
      kind="dialog"
      aria-label={kind === "group" ? t("Move to group") : t("Tags")}
      variant="panel"
      data-server-organize={kind}
      onDismiss={onDismiss}
    >
      {kind === "group" ? (
        <ServerGroupPicker
          server={server}
          groups={serverGroups(servers)}
          save={save}
          onDone={onDismiss}
        />
      ) : (
        <ServerTagPicker server={server} tags={serverTags(servers)} save={save} />
      )}
    </Popover>
  );
}
