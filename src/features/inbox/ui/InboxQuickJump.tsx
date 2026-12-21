import { useEffect, useRef, useState } from "react";
import { t } from "../../../shared/i18n";
import { Modal } from "../../../shared/ui/Modal";
import { Button } from "../../../shared/ui/Button";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { ShortcutKeys } from "../../../shared/ui/ShortcutKbd";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { hasActiveOverlay } from "../../../shared/ui/overlay";
import { isJumpShortcut, jumpMatches, type JumpEntry } from "../model/inboxQuickJump";

export function InboxQuickJump({ entries }: { entries: JumpEntry[] }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- bind Mod+K while the Inbox workspace is visible
  useEffect(() => {
    function key(event: KeyboardEvent) {
      const button = trigger.current;
      if (
        !isJumpShortcut(event) ||
        !button ||
        !button.getClientRects().length ||
        button.closest('[inert],[aria-hidden="true"]') ||
        hasActiveOverlay() ||
        document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(true);
    }
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, []);
  return (
    <>
      <Button ref={trigger} variant="ghost" label={t("Quick jump")} onClick={() => setOpen(true)}>
        <ShortcutKeys className="shrink-0" shortcut="mod+k" />
      </Button>
      {open ? <JumpDialog entries={entries} close={() => setOpen(false)} /> : null}
    </>
  );
}
export function JumpDialog({ entries, close }: { entries: JumpEntry[]; close: () => void }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const matches = jumpMatches(entries, query);
  const active = Math.min(index, matches.length - 1);
  function choose(entry: JumpEntry) {
    close();
    entry.open();
  }
  return (
    <Modal
      title={t("Quick jump")}
      initialFocus="input"
      onClose={close}
      toolbar={<ShortcutKeys className="shrink-0" shortcut="mod+k" />}
    >
      <SearchInput
        aria-activedescendant={matches.length ? "inbox-jump-" + active : undefined}
        autoFocus
        aria-label={t("Quick jump")}
        placeholder={t("Search")}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setIndex(0);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || !matches.length) return;
          if (e.key === "Enter") {
            e.preventDefault();
            choose(matches[active]);
          }
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const next =
              (active + (e.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
            setIndex(next);
            document.getElementById("inbox-jump-" + next)?.scrollIntoView({ block: "nearest" });
          }
        }}
      />
      <div className="flex max-h-[50vh] flex-col overflow-y-auto">
        {matches.map((entry, i) => (
          <Button
            key={entry.id}
            id={"inbox-jump-" + i}
            className="shrink-0"
            variant="item"
            align="start"
            selected={i === active}
            onClick={() => choose(entry)}
          >
            {entry.label}
          </Button>
        ))}
        {!matches.length ? (
          <EmptyState kind="empty" context="panel" title={t("No results")} />
        ) : null}
      </div>
    </Modal>
  );
}
