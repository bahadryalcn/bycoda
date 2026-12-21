import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Button } from "../../../shared/ui/Button";
import { Modal } from "../../../shared/ui/Modal";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { ShortcutKeys } from "../../../shared/ui/ShortcutKbd";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import type { SkillEntry, SkillMachine } from "../model/skillLibrary";
import type { SkillGroup } from "../index";

export function matchesJump(event: KeyboardEvent, workspace: Element) {
  if (
    event.defaultPrevented ||
    event.repeat ||
    event.altKey ||
    event.shiftKey ||
    !(event.metaKey || event.ctrlKey) ||
    event.key.toLowerCase() !== "k" ||
    isImeComposition(event)
  )
    return false;
  const target = event.target instanceof Element ? event.target : document.activeElement;
  if (
    !target ||
    (target !== document.body && !workspace.contains(target)) ||
    target.closest('input,textarea,select,[contenteditable],.cm-editor,[role="textbox"]')
  )
    return false;
  return (
    !workspace.closest('[hidden],[inert],[aria-hidden="true"]') &&
    !Array.from(
      document.querySelectorAll('[role="dialog"],[role="alertdialog"],[role="menu"],dialog[open]'),
    ).some(
      (node) => !node.contains(workspace) && !node.closest('[hidden],[inert],[aria-hidden="true"]'),
    )
  );
}

export function SkillQuickJump({
  entries,
  groups,
  machines,
  mode,
  setMode,
  onSkill,
  onGroup,
  onMachine,
}: {
  entries: SkillEntry[];
  groups: readonly SkillGroup[];
  machines: SkillMachine[];
  mode: "all" | "machines" | null;
  setMode: (mode: "all" | "machines" | null) => void;
  onSkill: (entry: SkillEntry) => void;
  onGroup: (id: string) => void;
  onMachine: (machine: SkillMachine) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Route the workspace shortcut before the application search handler.
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      const workspace = trigger.current?.closest("[data-skills-workspace]");
      if (!workspace || !matchesJump(event, workspace)) return;
      event.preventDefault();
      event.stopPropagation();
      setMode("all");
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [setMode]);
  const close = () => {
    setIndex(0);
    setQuery("");
    setMode(null);
  };
  const results = mode
    ? [
        ...(mode === "machines"
          ? []
          : [
              ...entries.map((entry) => ({
                key: "s" + entry.key,
                name: entry.name,
                detail: [
                  t("Skill"),
                  entry.primary.skill.source,
                  entry.scope === "user"
                    ? t("All projects")
                    : entry.scope === "project"
                      ? t("Project")
                      : t("Managed skill"),
                ].join(" · "),
                open: () => onSkill(entry),
              })),
              ...groups.map((group) => ({
                key: "g" + group.id,
                name: group.name,
                detail: t("Group"),
                open: () => onGroup(group.id),
              })),
            ]),
        ...machines.map((machine) => ({
          key: "m" + machine.environmentId,
          name: machine.name,
          detail: t("Machine"),
          open: () => onMachine(machine),
        })),
      ].filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    : [];
  const active = Math.min(index, results.length - 1);
  const pick = (item: (typeof results)[number]) => {
    close();
    item.open();
  };
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        ref={trigger}
        label={t("Quick jump")}
        onClick={() => setMode("all")}
      >
        <ShortcutKeys shortcut="Mod+K" className="shrink-0" size="xs" />
      </Button>
      {mode ? (
        <Modal
          title={mode === "machines" ? t("Remote machines") : t("Quick jump")}
          initialFocus="input"
          onClose={close}
          fieldEscape="close"
          footerStart={
            <div className="flex shrink-0 items-center gap-2">
              {["ArrowUp", "ArrowDown", "Enter", "Escape"].map((key) => (
                <ShortcutKeys key={key} className="shrink-0" shortcut={key} size="xs" />
              ))}
            </div>
          }
        >
          <SearchInput
            aria-label={t("Quick jump")}
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setIndex(0);
            }}
            onKeyDown={(event) => {
              if (isImeComposition(event.nativeEvent) || active < 0) return;
              if (event.key === "Enter") {
                event.preventDefault();
                pick(results[active]);
              }
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setIndex(
                  (active + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length,
                );
              }
            }}
          />
          <div className="flex max-h-[min(48dvh,28rem)] flex-col overflow-y-auto [&>*]:shrink-0">
            {results.length ? (
              results.map((item) => (
                <Button
                  key={item.key}
                  ref={(node) => {
                    if (item === results[active]) node?.scrollIntoView?.({ block: "nearest" });
                  }}
                  variant="item"
                  selected={item === results[active]}
                  onClick={() => pick(item)}
                >
                  <Text truncate>{item.name}</Text>
                  <Text size="caption" tone="secondary" truncate>
                    {item.detail}
                  </Text>
                </Button>
              ))
            ) : (
              <EmptyState title={t("No results")} />
            )}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
