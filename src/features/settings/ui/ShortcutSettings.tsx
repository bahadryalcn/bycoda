import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { Button } from "../../../shared/ui/Button";
import { Popover } from "../../../shared/ui/Popover";
import styles from "./ShortcutSettings.module.css";
import { t, useLocale } from "../../../shared/i18n";
import { invoke, isTauri } from "@tauri-apps/api/core";

import { RotateCcw, ListFilter, X } from "../../../shared/ui/icons";
import { useStoredPreferenceState } from "../../../shared/hooks/useStoredPreferenceState";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";

import { watchDictationKey } from "../../../platform/tauri/dictationKey";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import { errorText } from "../../../shared/lib/errors";
import { isDesktopGlobal } from "../model/desktopStopKeybinding";
import { applyDesktopShortcuts } from "../model/desktopTalkShortcut";

import {
  filterKeybindings,
  KEYBINDINGS,
  currentKeybindings,
  keybindingSettingId,
  keybindingsSharingHoldKey,
  loadKeybindingOverrides,
  loadQuickComposerEnabled,
  loadQuickComposerShortcut,
  saveKeybindingOverride,
  prepareKeybindingOverride,
  validateKeybindingShortcut,
  subscribeKeybindings,
  subscribeQuickComposerEnabled,
  subscribeQuickComposerShortcut,
  type KeybindingOverride,
  type KeybindingRow,
} from "../model/settings";

import { acceptsHoldKey, holdKeyFromModifiers } from "../model/holdKeybinding";
import { persistQuickComposerShortcut } from "../model/quickComposerPersist";
import { keybindingActionLabel } from "../model/keybindingLabel";
import { keybindingCategoryLabel, keybindingWhenLabel } from "../model/keybindingLabels";
import {
  isGlobalShortcut,
  QUICK_COMPOSER_DEFAULT_SHORTCUT,
  quickComposerShortcutLabel,
  quickComposerShortcutPreview,
  shortcutFromKeyEvent,
} from "../../quick-composer/model/quickComposerShortcut";

import {
  Group,
  Row,
  RevealedSetting,
  Select,
  SettingsFeedback,
  useSettingsPageReset,
} from "../../../shared/ui/settings";
import { ShortcutRecorder } from "../../../shared/ui/ShortcutRecorder";
import { isImeComposition } from "../../../shared/lib/keyboard";

export type ShortcutModifier = "metaKey" | "ctrlKey" | "altKey" | "shiftKey";
type ShortcutFeedback =
  | { state: "loading" }
  | { state: "success" }
  | { state: "error"; title: string; detail: string };
type ShortcutFeedbackProps = {
  onFeedbackChange?: (feedback: ShortcutFeedback | null) => void;
};

export function shortcutModifier(event: KeyboardEvent): ShortcutModifier | null {
  if (event.key === "Meta" || event.code.startsWith("Meta")) return "metaKey";
  if (event.key === "Control" || event.code.startsWith("Control")) return "ctrlKey";
  if (event.key === "Alt" || event.code.startsWith("Alt")) return "altKey";
  if (event.key === "Shift" || event.code.startsWith("Shift")) return "shiftKey";
  return null;
}

export function ShortcutEditor({
  name,
  display,
  resetVisible,
  disabled = false,
  holdKey = false,
  onFeedbackChange,
  onApply,
  onDisable,
  onEnable,
  onReset,
}: {
  name: string;
  display: string | null;
  resetVisible: boolean;
  disabled?: boolean;
  /** Also records Caps Lock, or two or more modifiers with no other key. */
  holdKey?: boolean;
  onApply: (shortcut: string) => void | Promise<void>;
  onDisable: () => void | Promise<void>;
  onEnable?: () => void | Promise<void>;
  onReset: () => void | Promise<void>;
} & ShortcutFeedbackProps) {
  useLocale();
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const pending = useRef(false);
  // Focus alone (Tab, programmatic focus) never starts capture; only a pointer press
  // or Enter/Space on the recorder is an intentional start.
  const intent = useRef(false);
  const focusing = useRef(false);
  const [error, setError] = useState<{ title: string; detail: string } | null>(null);
  const [preview, setPreview] = useState("");
  const [busyKind, setBusyKind] = useState<"reset" | "enable" | null>(null);
  const savedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Clears the transient Saved feedback timer on unmount.
  useEffect(() => () => clearTimeout(savedTimer.current), []);
  const held = useRef({
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
  });
  const run = async (
    action: () => void | Promise<void>,
    kind: "reset" | "enable" | null = null,
  ) => {
    if (pending.current) return;
    pending.current = true;
    clearTimeout(savedTimer.current);
    setRecording(false);
    setBusy(true);
    setBusyKind(kind);
    setError(null);
    setSaved(false);
    // Reset and Enable buttons own their own loading indicator; key capture (kind === null) has no button so Row feedback owns it.
    onFeedbackChange?.(kind === null ? { state: "loading" } : null);
    try {
      await action();
      setSaved(true);
      onFeedbackChange?.({ state: "success" });
      savedTimer.current = setTimeout(() => {
        setSaved(false);
        onFeedbackChange?.(null);
      }, 2500);
    } catch (reason) {
      const title = t("Could not save shortcut.");
      const detail = errorText(reason);
      setError({ title, detail });
      onFeedbackChange?.({ state: "error", title, detail });
    } finally {
      setBusy(false);
      setBusyKind(null);
      pending.current = false;
    }
  };

  const beginRecording = () => {
    if (disabled || pending.current) return;
    held.current = {
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    };
    setPreview("");
    setError(null);
    setSaved(false);
    onFeedbackChange?.(null);
    setRecording(true);
  };

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps window keyboard and blur listeners in sync with the enabled editor's capture ownership
  useEffect(() => {
    if (!recording) return;
    if (disabled) {
      setRecording(false);
      return;
    }
    const cancelRecording = () => {
      setRecording(false);
      setError(null);
      onFeedbackChange?.(null);
    };
    // The modifiers of this press, until another key joins them.
    let combination: string | null = null;
    let otherKey = false;
    const saveHoldKey = (shortcut: string) => void run(() => onApply(shortcut));
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposition(event)) return;
      // A held chord repeats: swallow the repeats so they cannot reach the app, but record nothing new.
      if (event.repeat) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const bare = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      // Tab and Shift+Tab retain forward/backward keyboard navigation.
      if (!event.metaKey && !event.ctrlKey && !event.altKey && event.code === "Tab") {
        cancelRecording();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      // The Windows listener taps an unassigned key to keep the Start menu closed.
      if (holdKey && !event.code && event.key === "Unidentified") return;
      if (event.code === "Escape") {
        setRecording(false);
        setError(null);
        onFeedbackChange?.(null);
        return;
      }
      // Delete disables, but only on its own so Cmd+Delete still records.
      if (bare && (event.code === "Backspace" || event.code === "Delete")) {
        void run(onDisable);
        return;
      }
      const modifier = shortcutModifier(event);
      if (holdKey && event.code === "CapsLock") {
        saveHoldKey("CapsLock");
        return;
      }
      if (modifier) held.current[modifier] = true;
      // AltGr types characters; on Windows it also looks like Ctrl+Alt.
      else otherKey = true;
      otherKey ||= !!event.getModifierState?.("AltGraph");
      const modifiers = {
        metaKey: event.metaKey || held.current.metaKey,
        ctrlKey: event.ctrlKey || held.current.ctrlKey,
        altKey: event.altKey || held.current.altKey,
        shiftKey: event.shiftKey || held.current.shiftKey,
      };
      setPreview(
        quickComposerShortcutPreview(modifiers, modifier ? undefined : event.code, event.key),
      );
      if (modifier) {
        const pressed = holdKeyFromModifiers(modifiers);
        if (pressed && pressed.length > (combination?.length ?? 0)) combination = pressed;
        return;
      }
      const next = shortcutFromKeyEvent({ ...modifiers, code: event.code });
      if (next) void run(() => onApply(next));
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (isImeComposition(event) || event.repeat) return;
      const modifier = shortcutModifier(event);
      if (!modifier) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      held.current[modifier] = false;
      const modifiers = {
        metaKey: event.metaKey || held.current.metaKey,
        ctrlKey: event.ctrlKey || held.current.ctrlKey,
        altKey: event.altKey || held.current.altKey,
        shiftKey: event.shiftKey || held.current.shiftKey,
      };
      modifiers[modifier] = false;
      setPreview(quickComposerShortcutPreview(modifiers));
      if (Object.values(modifiers).some(Boolean)) return;
      // Saved after the last release, so the Start menu is still kept closed for Win.
      const released = otherKey ? null : combination;
      combination = null;
      otherKey = false;
      if (holdKey && released) saveHoldKey(released);
    };
    // Keeps the Caps Lock light and the Start menu unchanged while recording on Windows.
    const unwatch =
      holdKey && IS_WIN && isTauri()
        ? watchDictationKey(
            "Record",
            0,
            (signal) => {
              if (signal === "press") saveHoldKey("CapsLock");
            },
            // Keys still reach the window without it.
            (reason) => console.warn("Could not start the key listener", reason),
          )
        : undefined;
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", cancelRecording);
    return () => {
      unwatch?.();
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", cancelRecording);
    };
  }, [disabled, holdKey, onApply, onDisable, onFeedbackChange, recording]);

  return (
    <div
      {...surfaceAttributes({ radius: "control" }, styles.editor)}
      aria-busy={busy}
      data-capturing={recording || undefined}
    >
      <div className={styles.control}>
        <div
          className={styles.recorder}
          onPointerDownCapture={() => {
            intent.current = true;
          }}
          onKeyDownCapture={(event) => {
            if (event.key === "Enter" || event.key === " ") intent.current = true;
          }}
          onFocusCapture={() => {
            focusing.current = true;
          }}
          onFocus={() => {
            focusing.current = false;
            intent.current = false;
          }}
          onBlur={() => {
            focusing.current = false;
            intent.current = false;
          }}
        >
          <ShortcutRecorder
            label={t("Change {p0} shortcut", { p0: name })}
            hideLabel
            hideActions
            platform={IS_MAC ? "mac" : "other"}
            disabled={busy || disabled}
            recording={recording}
            displayKeys={
              !recording &&
              !busy &&
              display &&
              display !== t("Unassigned") &&
              !display.includes(" / ") &&
              !display.includes("…") &&
              !display.includes("–")
                ? (display.match(/[⌘⌃⌥⇧]|(?:Ctrl|Control|Alt|Shift|Win)\+|.+/g) ?? [display]).map(
                    (key) => (key.length > 1 ? key.replace(/\+$/, "") : key),
                  )
                : undefined
            }
            onRecordingChange={(next) => {
              if (!next) {
                setRecording(false);
                return;
              }
              if (focusing.current && !intent.current) return;
              beginRecording();
            }}
            displayText={recording ? preview || t("Record shortcut") : (display ?? t("Disabled"))}
          />
        </div>
        <span className={styles.actionSlot}>
          {recording ? (
            <Button
              variant="ghost"
              iconOnly
              label={t("Cancel")}
              tooltip={t("Del disables · Esc cancels")}
              onClick={() => {
                setRecording(false);
                setError(null);
                onFeedbackChange?.(null);
              }}
            >
              <X aria-hidden className="icon-sm" />
            </Button>
          ) : resetVisible ? (
            <Button
              variant="ghost"
              iconOnly
              label={t("Reset {p0} shortcut", { p0: name })}
              loading={busyKind === "reset"}
              disabled={busy || disabled}
              disabledReason={busy ? t("Finish the current change first.") : undefined}
              onClick={() => void run(onReset, "reset")}
            >
              <RotateCcw aria-hidden strokeWidth={1.75} />
            </Button>
          ) : null}
        </span>
      </div>
      {!display && onEnable ? (
        <Button
          variant="ghost"
          loading={busyKind === "enable"}
          loadingLabel={t("Saving…")}
          disabled={busy || disabled}
          disabledReason={busy ? t("Finish the current change first.") : undefined}
          onClick={() => void run(onEnable, "enable")}
        >
          {t("Enable")}
        </Button>
      ) : null}
      {onFeedbackChange ? null : error ? (
        <SettingsFeedback
          state="error"
          extra={<ErrorDetails title={error.title} detail={error.detail} />}
        >
          {error.detail ? `${error.title} ${error.detail}` : error.title}
        </SettingsFeedback>
      ) : (busy && busyKind === null) || saved ? (
        <SettingsFeedback
          state={busy && busyKind === null ? "loading" : "success"}
          immediate={!(busy && busyKind === null)}
        >
          {busy && busyKind === null ? t("Saving…") : t("Saved")}
        </SettingsFeedback>
      ) : null}
    </div>
  );
}

export function QuickComposerShortcutEditor({
  disabled,
  onSaved,
  onFeedbackChange,
}: { disabled?: boolean; onSaved?: () => void } & ShortcutFeedbackProps = {}) {
  useLocale();
  const [shortcut, setShortcut] = useStoredPreferenceState(
    loadQuickComposerShortcut,
    subscribeQuickComposerShortcut,
  );
  const [enabled, setEnabled] = useStoredPreferenceState(
    loadQuickComposerEnabled,
    subscribeQuickComposerEnabled,
  );
  const persist = async (
    nextEnabled: boolean,
    nextShortcut: string,
    writeShortcut = true,
    writeEnabled = false,
  ) => {
    try {
      await persistQuickComposerShortcut(nextEnabled, nextShortcut, writeShortcut, writeEnabled);
    } finally {
      setShortcut(loadQuickComposerShortcut());
      setEnabled(loadQuickComposerEnabled());
    }
    onSaved?.();
  };
  const apply = async (next: string) => {
    if (!isGlobalShortcut(next))
      throw new Error(t("Quick Composer needs ⌘ or Ctrl as a global hotkey"));
    // Validate before the native call: a rejected chord must not leave the OS
    // holding a registered global hotkey that settings does not know about.
    validateKeybindingShortcut("App: Quick Composer", next);
    // Recording while the feature is off must not silently switch it back on.
    await persist(loadQuickComposerEnabled(), next);
  };
  const reset = async () => {
    // Reset restores the whole default state, including the enabled flag.
    validateKeybindingShortcut("App: Quick Composer", QUICK_COMPOSER_DEFAULT_SHORTCUT);
    await persist(true, QUICK_COMPOSER_DEFAULT_SHORTCUT, true, true);
  };
  return (
    <ShortcutEditor
      name={t("Quick composer")}
      disabled={disabled}
      onFeedbackChange={onFeedbackChange}
      display={enabled ? quickComposerShortcutLabel(shortcut) : null}
      resetVisible={enabled !== true || shortcut !== QUICK_COMPOSER_DEFAULT_SHORTCUT}
      onApply={apply}
      onDisable={async () => {
        await persist(false, loadQuickComposerShortcut(), false, true);
      }}
      onEnable={async () => {
        const current = loadQuickComposerShortcut();
        validateKeybindingShortcut("App: Quick Composer", current);
        await persist(true, current, false, true);
      }}
      onReset={reset}
    />
  );
}

export function KeybindingShortcutEditor({
  command,
  display,
  modified,
  onSave,
  disabled,
  onFeedbackChange,
}: {
  command: string;
  display: string | null;
  modified: boolean;
  disabled?: boolean;
  onSave: (command: string, override: KeybindingOverride) => void | Promise<void>;
} & ShortcutFeedbackProps) {
  useLocale();
  return (
    <ShortcutEditor
      name={command}
      display={display}
      resetVisible={modified}
      disabled={disabled}
      holdKey={acceptsHoldKey(command)}
      onFeedbackChange={onFeedbackChange}
      onApply={(shortcut) => onSave(command, { shortcut })}
      onDisable={() => onSave(command, { disabled: true })}
      onReset={() => onSave(command, {})}
    />
  );
}

const KeybindingSettingsRow = memo(function KeybindingSettingsRow({
  row,
  override,
  modified,
  saving,
  onSave,
  onSaved,
}: {
  row: KeybindingRow;
  override?: KeybindingOverride;
  modified: boolean;
  saving: boolean;
  onSave: (command: string, override: KeybindingOverride) => Promise<void>;
  onSaved: () => void;
}) {
  const [feedback, setFeedback] = useState<ShortcutFeedback | null>(null);
  const disabled = row.keys === "Disabled";
  const sharing = keybindingsSharingHoldKey(row.command).map((command) =>
    keybindingActionLabel(command),
  );
  const overlapWarning = sharing.length
    ? t("Other shortcuts start with these keys: {p0}. Their last key cancels the hold.", {
        p0:
          sharing.length > 3
            ? t("{p0} and {p1} more", {
                p0: sharing.slice(0, 3).join(", "),
                p1: sharing.length - 3,
              })
            : sharing.join(", "),
      })
    : "";
  return (
    <Row
      id={keybindingSettingId(row.command)}
      density="compact"
      label={
        <span className="inline-flex min-w-0 items-center gap-2">
          <Text size="inherit" tone={disabled ? "disabled" : "inherit"}>
            {keybindingActionLabel(row.command)}
          </Text>
          {modified ? (
            <Text as="span" size="caption" tone="accent" weight="medium" leading="inherit">
              {t("Modified")}
            </Text>
          ) : null}
        </span>
      }
      scope={
        row.when === "Always" ? undefined : (
          <OverflowTooltip label={t("When: {p0}", { p0: keybindingWhenLabel(row.when) })}>
            <Text size="inherit" tone="muted" leading="inherit" truncate className={styles.context}>
              {t("When: {p0}", { p0: keybindingWhenLabel(row.when) })}
            </Text>
          </OverflowTooltip>
        )
      }
      description={[
        acceptsHoldKey(row.command) && !disabled ? t("Hold to start. Press again to stop.") : "",
        modified
          ? t("Default: {p0}", {
              p0:
                KEYBINDINGS.find((entry) => entry.command === row.command)?.keys || t("Unassigned"),
            })
          : "",
      ]
        .filter(Boolean)
        .join(" ")}
      feedback={
        feedback ? (
          <SettingsFeedback
            state={feedback.state}
            immediate={feedback.state !== "loading"}
            extra={
              feedback.state === "error" ? (
                <ErrorDetails title={feedback.title} detail={feedback.detail} />
              ) : undefined
            }
          >
            {feedback.state === "error"
              ? feedback.detail
                ? `${feedback.title} ${feedback.detail}`
                : feedback.title
              : feedback.state === "loading"
                ? t("Saving…")
                : t("Saved")}
          </SettingsFeedback>
        ) : overlapWarning ? (
          <SettingsFeedback state="warning">{overlapWarning}</SettingsFeedback>
        ) : undefined
      }
    >
      {row.command === "App: Quick Composer" ? (
        <QuickComposerShortcutEditor
          disabled={saving}
          onSaved={onSaved}
          onFeedbackChange={setFeedback}
        />
      ) : (
        <KeybindingShortcutEditor
          command={row.command}
          display={disabled ? null : row.keys || t("Unassigned")}
          modified={Boolean(override)}
          disabled={saving}
          onSave={onSave}
          onFeedbackChange={setFeedback}
        />
      )}
    </Row>
  );
});

/** Rows change with the overrides and with the Quick composer's own stored state. */
function subscribeKeybindingRows(onChange: () => void) {
  const stopBindings = subscribeKeybindings(onChange);
  const stopEnabled = subscribeQuickComposerEnabled(onChange);
  const stopShortcut = subscribeQuickComposerShortcut(onChange);
  return () => {
    stopBindings();
    stopEnabled();
    stopShortcut();
  };
}

export function KeybindingsPage() {
  const locale = useLocale();
  const revealed = useContext(RevealedSetting);
  const [query, setQuery] = useRetainedState("keybindings:query", "");
  const [category, setCategory] = useRetainedState("keybindings:category", "all");
  const [status, setStatus] = useRetainedState("keybindings:status", "all");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const pendingSave = useRef(false);
  const filterAnchor = useRef<HTMLButtonElement>(null);
  const [lastRevealed, setLastRevealed] = useState(revealed);
  if (revealed !== lastRevealed) {
    setLastRevealed(revealed);
    if (revealed?.startsWith("keybinding-")) {
      setQuery("");
      setCategory("all");
      setStatus("all");
    }
  }
  const [overrides, setOverrides] = useStoredPreferenceState(
    loadKeybindingOverrides,
    subscribeKeybindingRows,
  );
  const allRows = useMemo(() => currentKeybindings(), [overrides, locale]);
  const categories = [...new Set(KEYBINDINGS.map((row) => row.command.split(":")[0]))];
  const isModified = (command: string) =>
    command === "App: Quick Composer"
      ? !loadQuickComposerEnabled() ||
        loadQuickComposerShortcut() !== QUICK_COMPOSER_DEFAULT_SHORTCUT
      : Boolean(overrides[command]);
  const rows = filterKeybindings(allRows, query).filter(
    (row) =>
      (category === "all" || row.command.startsWith(`${category}:`)) &&
      (status === "all" ||
        (status === "modified"
          ? isModified(row.command)
          : status === "unassigned"
            ? !row.keys
            : row.keys === "Disabled")),
  );
  const filtered = category !== "all" || status !== "all";
  const resetFilters = () => {
    setCategory("all");
    setStatus("all");
  };

  const refreshOverrides = useCallback(
    () => setOverrides({ ...loadKeybindingOverrides() }),
    [setOverrides],
  );
  const save = useCallback(async (command: string, override: KeybindingOverride) => {
    if (pendingSave.current) throw new Error(t("Saving…"));
    pendingSave.current = true;
    setSaving(true);
    try {
      const previous = loadKeybindingOverrides();
      const next = prepareKeybindingOverride(command, override);
      let nativeAttempted = false;
      let desktopAttempted = false;
      try {
        if (isDesktopGlobal(command)) {
          desktopAttempted = true;
          await applyDesktopShortcuts(next);
        }
        if (IS_MAC) {
          nativeAttempted = true;
          await invoke("keybindings_set_overrides", { overrides: next });
        }
        saveKeybindingOverride(command, override);
      } catch (error) {
        const rollbackErrors: unknown[] = [];
        if (desktopAttempted) {
          try {
            await applyDesktopShortcuts(previous);
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (nativeAttempted) {
          try {
            await invoke("keybindings_set_overrides", { overrides: previous });
          } catch (rollbackError) {
            rollbackErrors.push(rollbackError);
          }
        }
        if (rollbackErrors.length)
          throw new Error(
            t("Shortcut save failed: {p0}. Restoring the native shortcut also failed: {p1}", {
              p0: errorText(error),
              p1: rollbackErrors.map(errorText).join("; "),
            }),
          );
        throw error;
      }
    } finally {
      pendingSave.current = false;
      setSaving(false);
    }
  }, []);

  const anyModified = allRows.some((row) => isModified(row.command));
  useSettingsPageReset(
    anyModified
      ? async () => {
          for (const command of Object.keys(loadKeybindingOverrides())) {
            await save(command, {});
          }
          if (
            !loadQuickComposerEnabled() ||
            loadQuickComposerShortcut() !== QUICK_COMPOSER_DEFAULT_SHORTCUT
          ) {
            await persistQuickComposerShortcut(true, QUICK_COMPOSER_DEFAULT_SHORTCUT, true, true);
            refreshOverrides();
          }
        }
      : null,
  );

  return (
    <div className={styles.page}>
      <div className={styles.band}>
        <div className={styles.search}>
          <SearchInput
            type="search"
            appearance="quiet"
            aria-label={t("Filter keybindings")}
            placeholder={t("Filter keybindings")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <Button
          ref={filterAnchor}
          variant="ghost"
          iconOnly
          label={t("Filters")}
          selected={filtered}
          aria-expanded={filtersOpen}
          aria-haspopup="dialog"
          onClick={() => setFiltersOpen(!filtersOpen)}
        >
          <ListFilter aria-hidden strokeWidth={1.75} />
        </Button>
        {query.trim() || filtered ? (
          <InlineMessage
            tone="neutral"
            icon={null}
            live="polite"
            className={`${styles.summary} tabular-nums`}
          >
            {t("Showing {p0} of {p1} bindings", { p0: rows.length, p1: allRows.length })}
          </InlineMessage>
        ) : null}
        {filtersOpen ? (
          <Popover
            anchor={filterAnchor}
            kind="dialog"
            aria-label={t("Filters")}
            width={280}
            variant="panel"
            flow="scroll"
            onDismiss={() => setFiltersOpen(false)}
          >
            <Text as="div" size="caption" tone="secondary" leading="inherit">
              <div className={styles.filterStack}>
                <Text as="span" size="secondary" weight="medium" tone="primary">
                  {t("Category")}
                </Text>
                <Select
                  hideLabel
                  label={t("Category")}
                  value={category}
                  onChange={setCategory}
                  options={[
                    { value: "all", label: t("All categories") },
                    ...categories.map((value) => ({
                      value,
                      label: keybindingCategoryLabel(value),
                    })),
                  ]}
                />
                <Text as="span" size="secondary" weight="medium" tone="primary">
                  {t("Status")}
                </Text>
                <Select
                  hideLabel
                  label={t("Status")}
                  value={status}
                  onChange={setStatus}
                  options={[
                    { value: "all", label: t("All bindings") },
                    { value: "modified", label: t("Modified") },
                    { value: "disabled", label: t("Disabled") },
                    { value: "unassigned", label: t("Unassigned") },
                  ]}
                />
                <Button
                  variant="ghost"
                  onClick={resetFilters}
                  disabled={!filtered}
                  disabledReason={t("No filters are set.")}
                >
                  {t("Reset filters")}
                </Button>
              </div>
            </Text>
          </Popover>
        ) : null}
      </div>
      {filtered ? (
        <Text as="div" size="caption" tone="secondary" leading="inherit">
          <div className={styles.activeFilters}>
            <span>
              {[
                category !== "all"
                  ? `${t("Category")}: ${keybindingCategoryLabel(category)}`
                  : null,
                status !== "all"
                  ? `${t("Status")}: ${status === "modified" ? t("Modified") : status === "disabled" ? t("Disabled") : t("Unassigned")}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              {t("Reset filters")}
            </Button>
          </div>
        </Text>
      ) : null}
      <div className={styles.list}>
        {rows.length === 0 ? (
          <SettingsFeedback
            state="empty"
            action={{
              label: t("Clear search and filters"),
              onClick: () => {
                setQuery("");
                resetFilters();
              },
            }}
          >
            {t("No matching bindings")}
          </SettingsFeedback>
        ) : (
          categories.map((group) => {
            const entries = rows.filter((row) => row.command.startsWith(`${group}:`));
            if (!entries.length) return null;
            return (
              <Group
                key={group}
                title={
                  <span>
                    {keybindingCategoryLabel(group)}{" "}
                    <Text size="caption" tone="muted" leading="inherit" className="tabular-nums">
                      · {entries.length}
                    </Text>
                  </span>
                }
              >
                {entries.map((row) => (
                  <KeybindingSettingsRow
                    key={row.command}
                    row={row}
                    override={overrides[row.command]}
                    modified={isModified(row.command)}
                    saving={saving}
                    onSave={save}
                    onSaved={refreshOverrides}
                  />
                ))}
              </Group>
            );
          })
        )}
      </div>
    </div>
  );
}
