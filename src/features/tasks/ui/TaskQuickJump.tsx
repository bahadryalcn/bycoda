import { useEffect, useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import { Modal } from "../../../shared/ui/Modal";
import { ListRow } from "../../../shared/ui/ListRow";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import type { BoardTask } from "../model/taskClient";
import { epicKey, type BoardEpic } from "../model/epicClient";
import { stewardProjectName, type BoardSteward } from "../model/stewardClient";

export function isJumpKey(event: KeyboardEvent) {
  return (
    !event.repeat &&
    !event.defaultPrevented &&
    !isImeComposition(event) &&
    !event.altKey &&
    !event.shiftKey &&
    (event.ctrlKey || event.metaKey) &&
    event.key.toLowerCase() === "k"
  );
}
export function useBoardJump(enabled: boolean) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Bind Mod+K only while the visible Work Board owns keyboard focus.
  useEffect(() => {
    if (!enabled || open) return;
    function handle(event: KeyboardEvent) {
      if (!isJumpKey(event) || hasActiveOverlay()) return;
      const button = trigger.current;
      const root = button?.closest(".bycoda-tasks");
      const target = event.target;
      if (
        !button?.getClientRects().length ||
        !root ||
        root.closest("[hidden],[inert],[aria-hidden=true]")
      )
        return;
      if (
        target instanceof Element &&
        target !== document.body &&
        (!root.contains(target) ||
          target.closest(
            'input,textarea,select,[contenteditable],[role="textbox"],[role="combobox"]',
          ))
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    }
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  }, [enabled, open]);
  return { trigger, open, setOpen };
}
type Entry = { key: string; label: string; meta?: string; pick: () => void };
export function matchingEntries(entries: Entry[], query: string) {
  const needle = query.trim().toLowerCase();
  return entries.filter((item) =>
    [item.label, item.key, item.meta].some((text) => text?.toLowerCase().includes(needle)),
  );
}
export function TaskQuickJump({
  tasks,
  epics,
  sprints,
  stewards,
  onTask,
  onEpic,
  onSprint,
  onSteward,
  onClose,
}: {
  tasks: readonly BoardTask[];
  epics: readonly BoardEpic[];
  sprints: readonly { id: string; name: string; environmentId?: string; meta?: string }[];
  stewards: readonly BoardSteward[];
  onTask: (key: string) => void;
  onEpic: (key: string) => void;
  onSprint: (id: string, environmentId?: string) => void;
  onSteward: (row: BoardSteward) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [query, setQuery] = useState("");
  const groups = [
    {
      label: t("Tasks"),
      items: tasks.map((row) => ({
        key: row.machineId + ":" + row.id,
        label: row.title,
        meta: row.machineName,
        pick: () => onTask(row.machineId + ":" + row.id),
      })),
    },
    {
      label: t("Epics"),
      items: epics.map((row) => ({
        key: epicKey(row.machineId, row.id),
        label: row.title,
        meta: row.machineName,
        pick: () => onEpic(epicKey(row.machineId, row.id)),
      })),
    },
    {
      label: t("Sprints"),
      items: sprints.map((row) => ({
        key: row.environmentId ? `${row.environmentId}:${row.id}` : row.id,
        label: row.name,
        meta: row.meta,
        pick: () => onSprint(row.id, row.environmentId),
      })),
    },
    {
      label: t("Stewards"),
      items: stewards.map((row) => ({
        key: row.machineId + ":" + row.id,
        label: stewardProjectName(row),
        meta: row.machineName,
        pick: () => onSteward(row),
      })),
    },
  ]
    .map((group) => ({ ...group, items: matchingEntries(group.items, query) }))
    .filter((group) => group.items.length);
  function choose(entry: Entry) {
    onClose();
    entry.pick();
  }
  return (
    <Modal title={t("Jump to…")} initialFocus="[data-board-jump]" size="md" onClose={onClose}>
      <div className="flex min-h-0 flex-col gap-3">
        <SearchInput
          appearance="field"
          data-board-jump=""
          aria-label={t("Search")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !isImeComposition(event.nativeEvent) && groups.length) {
              event.preventDefault();
              choose(groups[0].items[0]);
            }
          }}
        />
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto">
          {groups.length ? (
            groups.map((group) => (
              <div className="flex shrink-0 flex-col" key={group.label}>
                <SectionLabel as="div" variant="inline">
                  {group.label}
                </SectionLabel>
                {group.items.map((item) => (
                  <ListRow key={item.key} trailing={item.meta} onClick={() => choose(item)}>
                    <Text truncate>{item.label}</Text>
                  </ListRow>
                ))}
              </div>
            ))
          ) : (
            <EmptyState size="inline" description={t("No results")} />
          )}
        </div>
      </div>
    </Modal>
  );
}
