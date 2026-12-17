import { useEffect, type MutableRefObject } from "react";
import { setNativeFullscreen } from "../../../platform/tauri/fullscreen";
import { invoke } from "@tauri-apps/api/core";
import { IS_MAC, isFullscreenShortcut } from "../../../platform/tauri/platform";
import {
  applyUiScale,
  loadUiScale,
  saveUiScale,
  UI_SCALE_DEFAULT,
  zoomInUiScale,
  zoomOutUiScale,
} from "../../../features/settings/model/uiScale";
import { resolveZoomKeybinding } from "../../../features/settings/model/zoomKeybinding";
import { requestOpenCrewsPage } from "../../../features/crews/model/crewsPage";
import { installUiScaleWheel } from "../../../features/settings/model/uiScaleWheel";
import {
  LAYOUT_SHORTCUTS,
  SETTINGS_SHORTCUTS,
  paneMoveDirection,
  resolveAppShortcut,
} from "../../../features/settings/model/appShortcuts";
import {
  keybindingPressed,
  withKeybindingSnapshot,
} from "../../../features/settings/model/settings";
import { recordWorkspaceKeyboardTiming } from "../../../features/diagnostics/public/uiLog";
import { elapsedSince, monotonicNow } from "../../../shared/lib/time/timestamps";
import {
  isRepeatableTabCommand,
  shouldHandleListNavigation,
  tabCommand,
  tabCommandForKeybinding,
  tabCommandKeybinding,
} from "../../../features/workspace/model/tabKeys";
import { handleEditorFindKey } from "../../../features/files/editor/editorFindBridge";
import { COMPOSER_PICKER_SELECTOR } from "../../../features/sessions/model/composerPickerSelector";
import {
  isTerminalControlKey,
  isTerminalLayoutInput,
  terminalToolShortcut,
} from "../../../features/terminal/model/terminalKeys";
import { focusToastCard, hasActiveModalOverlay } from "../../../shared/ui/overlay";
import { isImeComposition } from "../../../shared/lib/keyboard";
import type { WorkspaceActions, WorkspaceRun } from "./useWorkspaceActions";

export interface WorkspaceKeyboardShortcutDeps {
  actions: MutableRefObject<WorkspaceActions>;
  run: WorkspaceRun;
  nativeFullscreenRef: MutableRefObject<boolean>;
  searchViewOpenRef: MutableRefObject<boolean>;
  settingsOpenRef: MutableRefObject<boolean>;
  inboxViewOpenRef: MutableRefObject<boolean>;
  notesViewOpenRef: MutableRefObject<boolean>;
  automationsViewOpenRef: MutableRefObject<boolean>;
  serversViewOpenRef?: MutableRefObject<boolean>;
  filePickerOpenRef: MutableRefObject<boolean>;
  whatsNewVersionRef: MutableRefObject<string | null>;
  onToggleMaximizePane: (paneId?: string) => void;
}

/** Unmodified keys that can trigger workspace fullscreen or editor find without Ctrl/Meta/Alt. */
const UNMODIFIED_WORKSPACE_KEYS = new Set(["Escape", "F3", "F11"]);
/** Bare modifier presses never trigger a workspace shortcut or custom chord. */
const BARE_MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** Window-level keydown dispatch for workspace chords (capture phase). */
export function useWorkspaceKeyboardShortcuts({
  actions,
  run,
  nativeFullscreenRef,
  searchViewOpenRef,
  settingsOpenRef,
  inboxViewOpenRef,
  notesViewOpenRef,
  automationsViewOpenRef,
  serversViewOpenRef,
  filePickerOpenRef,
  whatsNewVersionRef,
  onToggleMaximizePane,
}: WorkspaceKeyboardShortcutDeps): void {
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Bind the window capture listener to the mounted workspace and its current actions.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Skip bare modifiers and unmodified typing/editing/navigation keys before touching the DOM or storage.
      if (BARE_MODIFIER_KEYS.has(e.key)) return;
      if (!e.ctrlKey && !e.metaKey && !e.altKey && !UNMODIFIED_WORKSPACE_KEYS.has(e.key)) return;
      const startedAt = monotonicNow();
      let settingsMs = 0;
      let actionMs = 0;
      let action = "none";
      let matched = false;
      const measureAction = (name: string, fn: () => void) => {
        action = name;
        matched = true;
        const actionStartedAt = monotonicNow();
        try {
          fn();
        } finally {
          actionMs += elapsedSince(actionStartedAt);
        }
      };
      const runAction = (name: string, fn: () => void) => measureAction(name, () => run(name, fn));
      try {
        // The tour and Quick Composer recorder own keyboard input, including
        // bindings that the workspace would normally handle in capture phase.
        if (
          document.querySelector(
            '[data-usage-guide-running="true"], [data-shortcut-recorder-active="true"]',
          )
        )
          return;
        // Never act on a chord while an IME is composing: tabCommand and the
        // editor guards already do, and the app shortcut resolver does too, so
        // this keeps the whole handler consistent for whatever is added next.
        if (isImeComposition(e)) return;
        // Terminal tools own their input and scoped chords. This handler runs on
        // window capture, before the terminal can prevent editor/global shortcuts.
        const terminalTarget = e.target instanceof Element ? e.target : null;
        if (terminalTarget?.closest("[data-terminal-tools]")) return;
        const inTerminal = terminalTarget?.closest(".bycoda-terminal");
        if (
          inTerminal &&
          (isTerminalLayoutInput(e, IS_MAC) || terminalToolShortcut(e, true, IS_MAC))
        )
          return;
        const settingsStartedAt = monotonicNow();
        withKeybindingSnapshot(e, (bindings) => {
          settingsMs = elapsedSince(settingsStartedAt);
          const customCommand = bindings.customCommand;
          // Plain Ctrl+letter is readline input in a focused terminal. Only a chord
          // the owner explicitly recorded still reaches the app from there.
          if (!customCommand && inTerminal && isTerminalControlKey(e)) return;
          const pressed = (command: string, defaultMatch: boolean) =>
            keybindingPressed(command, e, defaultMatch);
          // Request popups float above dialogs, so the way into them must work while a dialog is
          // open. It only moves focus; every decision still needs its own Allow or Deny press.
          const shortcut = resolveAppShortcut(e);
          if (shortcut === "App: Focus Approval Requests") {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) {
              measureAction("focus_approval_requests", () =>
                focusToastCard(".notification-request"),
              );
            }
            return;
          }
          // Dialogs own editing/navigation chords. Window presentation shortcuts
          // remain available; native menu dispatch has its own independent route.
          if (
            hasActiveModalOverlay() &&
            !resolveZoomKeybinding(e) &&
            !pressed("App: Toggle Full Screen", isFullscreenShortcut(e))
          ) {
            // The open picker keeps its query/focus, but its chords must not fall
            // through to WebView printing (Ctrl+P / Ctrl+Shift+P).
            if (filePickerOpenRef.current) {
              if (shortcut === "App: Go to File" || shortcut === "App: Command Palette") {
                action = "picker_guard";
                matched = true;
                e.preventDefault();
              }
            }
            return;
          }
          const layout = customCommand ? LAYOUT_SHORTCUTS[customCommand] : undefined;
          const paneMove =
            layout || (!customCommand && !((e.metaKey || e.ctrlKey) && e.altKey && e.shiftKey))
              ? null
              : paneMoveDirection(e);
          if (layout || paneMove) {
            if (
              searchViewOpenRef.current ||
              settingsOpenRef.current ||
              inboxViewOpenRef.current ||
              notesViewOpenRef.current ||
              automationsViewOpenRef.current ||
              serversViewOpenRef?.current ||
              filePickerOpenRef.current ||
              whatsNewVersionRef.current ||
              document.querySelector('[role="dialog"], [role="menu"], [data-model-picker]')
            )
              return;
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) {
              if (layout)
                runAction(`arrange-${layout}`, () => actions.current.onArrangeActiveTab(layout));
              else if (paneMove)
                runAction(`move-${paneMove}`, () => actions.current.onMovePaneDir(paneMove));
            }
            return;
          }
          if (
            e.key === "Escape" &&
            nativeFullscreenRef.current &&
            !document.querySelector('[role="menu"], [role="dialog"], [data-model-picker]') &&
            !document.documentElement.classList.contains("is-grabbing") &&
            !document.body.style.cursor.includes("resize")
          ) {
            e.preventDefault();
            e.stopPropagation();
            measureAction("exit_fullscreen", () => {
              void setNativeFullscreen(false)
                .then((full) => {
                  nativeFullscreenRef.current = full;
                })
                .catch(console.warn);
            });
            return;
          }
          if (
            pressed(
              "Pane: Toggle Maximized",
              (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key === "Enter",
            )
          ) {
            if (
              !searchViewOpenRef.current &&
              !settingsOpenRef.current &&
              !inboxViewOpenRef.current &&
              !notesViewOpenRef.current &&
              !automationsViewOpenRef.current &&
              !serversViewOpenRef?.current &&
              !filePickerOpenRef.current
            ) {
              e.preventDefault();
              e.stopPropagation();
              if (!e.repeat) measureAction("toggle_maximize_pane", () => onToggleMaximizePane());
            }
            return;
          }
          if (pressed("App: Toggle Full Screen", isFullscreenShortcut(e))) {
            e.preventDefault();
            e.stopPropagation();
            if (!e.repeat) {
              measureAction("toggle_fullscreen", () => {
                void setNativeFullscreen()
                  .then((full) => {
                    nativeFullscreenRef.current = full;
                  })
                  .catch(console.warn);
              });
            }
            return;
          }
          // A rebound zoom chord may be Option-only, so it is resolved outside the
          // Cmd/Ctrl guard that only the browser-standard defaults need.
          const zoom = resolveZoomKeybinding(e);
          if (zoom) {
            e.preventDefault();
            e.stopPropagation();
            measureAction(zoom, () => {
              if (zoom === "zoom-in") {
                const next = saveUiScale(zoomInUiScale(loadUiScale()));
                void applyUiScale(next);
              } else if (zoom === "zoom-out") {
                const next = saveUiScale(zoomOutUiScale(loadUiScale()));
                void applyUiScale(next);
              } else {
                saveUiScale(UI_SCALE_DEFAULT);
                void applyUiScale(UI_SCALE_DEFAULT);
              }
            });
            return;
          }
          const cmd = customCommand ? tabCommandForKeybinding(customCommand, e) : tabCommand(e);
          if (cmd && pressed(tabCommandKeybinding(cmd), !customCommand)) {
            if (cmd === "archive-session") {
              if (e.repeat) return;
              measureAction("archive-session", () => actions.current.onArchiveFocusedSession(e));
              return;
            }
            if (cmd === "toggle-notes") {
              if (e.repeat) return;
              measureAction("toggle-notes", () => actions.current.onToggleNotesPanel(e));
              return;
            }
            const target = terminalTarget;
            const listNavigation =
              cmd === "prev-session" ||
              cmd === "next-session" ||
              cmd === "prev-session-in-tab" ||
              cmd === "next-session-in-tab" ||
              cmd === "prev-project" ||
              cmd === "next-project";
            if (listNavigation) {
              const blockedTarget = Boolean(
                target?.closest(
                  `input, textarea, select, [contenteditable="true"], .cm-editor, .bycoda-terminal, [role="dialog"], [data-model-picker], [data-file-picker], [data-branch-picker], [data-app-search], ${COMPOSER_PICKER_SELECTOR}`,
                ),
              );
              const emptyComposerTarget = Boolean(
                target?.matches('textarea[data-composer-empty="true"]'),
              );
              const surfaceOpen =
                searchViewOpenRef.current ||
                inboxViewOpenRef.current ||
                notesViewOpenRef.current ||
                automationsViewOpenRef.current ||
                serversViewOpenRef?.current ||
                settingsOpenRef.current ||
                filePickerOpenRef.current ||
                Boolean(whatsNewVersionRef.current);
              if (
                !shouldHandleListNavigation({
                  blockedTarget,
                  emptyComposerTarget,
                  surfaceOpen,
                })
              ) {
                return;
              }
            }
            if (
              inTerminal &&
              e.ctrlKey &&
              !e.metaKey &&
              (cmd === "back" || cmd === "forward" || /Mac|iPhone|iPad/.test(navigator.platform))
            ) {
              return;
            }
            if ((cmd === "split-right" || cmd === "split-down") && target?.closest(".cm-editor")) {
              return;
            }
            const inPicker =
              target &&
              target.closest(
                `[data-model-picker], [data-file-picker], [data-branch-picker], [data-app-search], ${COMPOSER_PICKER_SELECTOR}`,
              );
            if (inPicker && typeof cmd === "object" && "activate" in cmd) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            // A held chord runs a one-shot command once; only stepping commands repeat.
            if (e.repeat && !isRepeatableTabCommand(cmd)) return;
            const a = actions.current;
            if (cmd === "new" || cmd === "new-session") runAction("new", a.onNew);
            else if (cmd === "close-others") runAction("close-others", a.onCloseOtherTabs);
            else if (cmd === "close-all") runAction("close-all", a.onCloseAllTabs);
            else if (cmd === "close") runAction("close", a.onClosePane);
            else if (cmd === "next") runAction("next", a.onNext);
            else if (cmd === "prev") runAction("prev", a.onPrev);
            else if (cmd === "cycle-next") runAction("next", a.onNext);
            else if (cmd === "cycle-prev") runAction("prev", a.onPrev);
            else if (cmd === "back") runAction("back", a.onVisitBack);
            else if (cmd === "forward") runAction("forward", a.onVisitForward);
            else if (cmd === "split-right") runAction("split-right", () => a.onSplit("right"));
            else if (cmd === "split-down") runAction("split-down", () => a.onSplit("down"));
            else if (cmd === "new-terminal") runAction("new-terminal", a.onNewTerminal);
            else if (cmd === "new-terminal-tab") runAction("new-terminal-tab", a.onNewTerminalTab);
            else if (cmd === "toggle-terminal")
              runAction("toggle-terminal", a.onToggleProjectTerminal);
            else if (cmd === "prev-session")
              runAction("prev-session", () => a.onNavigateSessionList(-1));
            else if (cmd === "next-session")
              runAction("next-session", () => a.onNavigateSessionList(1));
            else if (cmd === "prev-session-in-tab")
              runAction("prev-session-in-tab", () => a.onNavigateSessionList(-1, true));
            else if (cmd === "next-session-in-tab")
              runAction("next-session-in-tab", () => a.onNavigateSessionList(1, true));
            else if (cmd === "prev-project")
              runAction("prev-project", () => a.onNavigateProjectList(-1));
            else if (cmd === "next-project")
              runAction("next-project", () => a.onNavigateProjectList(1));
            else if (typeof cmd === "object" && "focus" in cmd)
              runAction(`focus-${cmd.focus}`, () => a.onFocusDir(cmd.focus));
            else if (typeof cmd === "object" && "activate" in cmd)
              runAction(`activate-${cmd.activate}`, () => a.onActivate(cmd.activate));
            return;
          }
          if (
            !searchViewOpenRef.current &&
            !inboxViewOpenRef.current &&
            !notesViewOpenRef.current &&
            !automationsViewOpenRef.current &&
            !serversViewOpenRef?.current &&
            !terminalTarget?.closest("[data-session-drop], [data-agent-tab]")
          ) {
            const findStartedAt = monotonicNow();
            if (handleEditorFindKey(e)) {
              action = "editor_find";
              matched = true;
              actionMs += elapsedSince(findStartedAt);
              e.stopPropagation();
              return;
            }
          }
          if (shortcut) {
            if (shortcut === "App: Search" && inTerminal && e.ctrlKey && !e.metaKey) {
              return;
            }
            // In the note editor the same chord makes the selection bold.
            if (
              shortcut === "App: Toggle Sidebar" &&
              e.key.toLowerCase() === "b" &&
              terminalTarget?.closest("[data-note-editor] .cm-content")
            ) {
              return;
            }
            e.preventDefault();
            e.stopPropagation();
            // App shortcuts open windows, pickers and surfaces: once per press.
            if (e.repeat) return;
            const a = actions.current;
            const settingsSection = SETTINGS_SHORTCUTS[shortcut];
            if (settingsSection) {
              runAction(`open_settings_${settingsSection}`, () => a.openSettings(settingsSection));
              return;
            }
            if (shortcut === "App: New Window")
              runAction("new_window", () => void invoke("open_new_window"));
            else if (shortcut === "App: Open Project")
              runAction("open_project", () => void a.pickProject());
            else if (shortcut === "App: Toggle Sidebar")
              runAction("toggle_sidebar", a.onToggleSidebar);
            else if (shortcut === "App: Toggle Session Sidebar")
              runAction("toggle_session_sidebar", a.onToggleSessionSidebar);
            else if (shortcut === "App: Go to File") runAction("go_to_file", a.onGoToFile);
            else if (shortcut === "App: Command Palette")
              runAction("open_command_palette", a.onOpenCommandPalette);
            else if (shortcut === "View: Reload") runAction("reload", a.onReload);
            else if (shortcut === "App: Search") runAction("open_search", a.onOpenSearch);
            else if (shortcut === "App: Settings")
              runAction("open_settings", () => a.openSettings());
            else if (shortcut === "App: Find in Files")
              runAction("find_in_project", a.onFindInProject);
            else if (shortcut === "App: Open Inbox") runAction("open_inbox", () => a.onOpenInbox());
            else if (shortcut === "App: Open Notes") runAction("open_notes", () => a.onOpenNotes());
            else if (shortcut === "App: Open Tasks") runAction("open_tasks", () => a.onOpenTasks());
            else if (shortcut === "App: Open Automations")
              runAction("open_automations", () => a.onOpenAutomations());
            else if (shortcut === "App: Open Crews") runAction("open_crews", requestOpenCrewsPage);
            return;
          }
        });
      } finally {
        const endedAt = monotonicNow();
        const totalMs = elapsedSince(startedAt, endedAt);
        const resolveMs = Math.max(0, totalMs - settingsMs - actionMs);
        recordWorkspaceKeyboardTiming({
          startedAt,
          endedAt,
          totalMs,
          settingsMs,
          resolveMs,
          actionMs,
          action,
          matched,
          repeat: e.repeat,
        });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    actions,
    run,
    nativeFullscreenRef,
    searchViewOpenRef,
    settingsOpenRef,
    inboxViewOpenRef,
    notesViewOpenRef,
    automationsViewOpenRef,
    serversViewOpenRef,
    filePickerOpenRef,
    whatsNewVersionRef,
    onToggleMaximizePane,
  ]);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Attach the window zoom wheel listener only while the workspace is mounted.
  useEffect(() => installUiScaleWheel(window), []);
}
