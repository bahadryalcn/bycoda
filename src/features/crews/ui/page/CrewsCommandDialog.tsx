import { useId, useLayoutEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { ListBullet, Play, Plus, UserRound, UsersRound } from "../../../../shared/ui/icons";
import { ListRow } from "../../../../shared/ui/ListRow";
import { Modal } from "../../../../shared/ui/Modal";
import { SearchInput } from "../../../../shared/ui/SearchInput";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Text } from "../../../../shared/ui/Text";
import type { LockSnapshot } from "../../../group-lock/public/lockState";
import type { ProjectCrews } from "../../model/crewClient";
import {
  buildCrewJumpItems,
  filterCrewJumpGroups,
  type CrewJumpAction,
  type CrewJumpGroupId,
  type CrewJumpItem,
} from "../../model/crewJump";

export type CrewsCommandDialogProps = {
  cwd: string;
  lock: LockSnapshot;
  data?: Pick<ProjectCrews, "definitions" | "agents" | "runs">;
  onSelect: (action: CrewJumpAction) => void;
  onClose: () => void;
};

function groupHeading(id: CrewJumpGroupId): string {
  switch (id) {
    case "actions":
      return t("Quick actions");
    case "teams":
      return t("Teams");
    case "runs":
      return t("Runs");
    case "members":
      return t("Members");
  }
}

function itemIcon(item: CrewJumpItem): ReactNode {
  switch (item.action.kind) {
    case "action":
      return item.action.id === "view-work" ? (
        <ListBullet className="icon-sm" aria-hidden />
      ) : (
        <Plus className="icon-sm" aria-hidden />
      );
    case "team":
      return <UsersRound className="icon-sm" aria-hidden />;
    case "run":
      return <Play className="icon-sm" aria-hidden />;
    case "member":
      return <UserRound className="icon-sm" aria-hidden />;
  }
}

/**
 * Quick Jump & Search modal (`Mod+K`) for the Crews Control Room.
 * Searches saved teams, library members, loaded runs, and quick actions while respecting project locks.
 */
export function CrewsCommandDialog({
  cwd,
  lock,
  data,
  onSelect,
  onClose,
}: CrewsCommandDialogProps) {
  useLocale();
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const items = buildCrewJumpItems({ cwd, lock, data });
  const groups = filterCrewJumpGroups(items, query);
  const flatItems = groups.flatMap((group) => group.items);
  const clampedIndex = flatItems.length ? Math.min(activeIndex, flatItems.length - 1) : -1;
  const listId = useId();
  const activeId = clampedIndex < 0 ? undefined : listId + "-" + clampedIndex;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the list's DOM scroll position on the highlighted result while focus stays in the input.
  useLayoutEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView?.({ block: "nearest" });
  }, [activeId, query]);

  const runItem = (item: CrewJumpItem) => {
    if (item.disabled) return;
    onSelect(item.action);
    onClose();
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (flatItems.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % flatItems.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
    } else if (event.key === "Enter") {
      const selected = flatItems[clampedIndex];
      if (!selected) return;
      event.preventDefault();
      runItem(selected);
    }
  };

  let runningIndex = 0;

  return (
    <Modal
      title={t("Jump to…")}
      size="md"
      fitViewport={false}
      motion="none"
      initialFocus="[data-crews-command-search]"
      onClose={onClose}
    >
      <div className="flex min-h-0 min-w-0 flex-col gap-3" data-crews-command-dialog="">
        <SearchInput
          appearance="field"
          fieldSize="md"
          value={query}
          placeholder={t("Search teams, members, runs, or actions…")}
          aria-label={t("Jump to…")}
          data-crews-command-search=""
          aria-controls={listId}
          aria-activedescendant={activeId}
          onChange={(event) => {
            setQuery(event.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <div
          id={listId}
          className="flex max-h-[min(24rem,55dvh)] min-h-0 min-w-0 flex-col gap-3 overflow-y-auto"
        >
          {groups.length > 0 ? (
            groups.map((group) => (
              <div
                key={group.id}
                className="flex min-h-0 min-w-0 shrink-0 flex-col gap-1"
                data-crews-command-group={group.id}
              >
                <SectionLabel as="div" variant="inline">
                  {groupHeading(group.id)}
                </SectionLabel>
                {group.items.map((item) => {
                  const index = runningIndex;
                  runningIndex += 1;
                  return (
                    <ListRow
                      key={item.id}
                      id={listId + "-" + index}
                      active={index === clampedIndex}
                      disabled={item.disabled}
                      icon={itemIcon(item)}
                      trailing={
                        item.meta ? (
                          <Text size="caption" tone="secondary" truncate>
                            {item.meta}
                          </Text>
                        ) : undefined
                      }
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => runItem(item)}
                    >
                      <span className="flex min-w-0 flex-auto items-center gap-2">
                        <Text size="secondary" tone="inherit" truncate>
                          {item.label}
                        </Text>
                      </span>
                    </ListRow>
                  );
                })}
              </div>
            ))
          ) : (
            <EmptyState
              size="inline"
              kind="filtered"
              description={t("No matches")}
              onReset={() => {
                setQuery("");
                setActiveIndex(0);
              }}
              resetLabel={t("Clear search")}
            />
          )}
        </div>
      </div>
    </Modal>
  );
}
