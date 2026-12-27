import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { LiveText } from "../../../shared/ui/LiveText";
import { Button } from "../../../shared/ui/Button";
import { FilePickerError } from "./FilePickerError";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import {
  isTransientTransportError,
  presentRemoteError,
} from "../../connections/public/remoteFailure";
import { useReloadOnReconnect } from "../../connections/public/useReloadOnReconnect";
import { projectFilesTruncated, type ProjectFile } from "../../../platform/tauri/fs";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { Modal } from "../../../shared/ui/Modal";
import { t, useLocale } from "../../../shared/i18n/technical";
import { Search } from "../../../shared/ui/icons";
import { useKeyedActiveIndex } from "../../../shared/hooks/useKeyedActiveIndex";
import { appName } from "../../../shared/lib/appName";
import { projectDisplayNameFrom, useProjectLabels } from "../../projects/public/projectNames";
import {
  useEffect,
  useId,
  useMemo,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  peekProjectFiles,
  recentOpenedFiles,
  rememberOpenedFile,
  revalidateProjectFiles,
  type RankedFile,
} from "../model/fileIndex";
import { fuzzyMatch } from "../../../shared/lib/fuzzy";
import { useFileRanking } from "../hooks/useFileRanking";
import { isRemoteProjectPath, looksLikeProject } from "../../projects/public/recents";
import type { OpenFileFn } from "../../search/model/search";
import { ActionList, FileList, type Action, type RankedAction } from "./FilePickerLists";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { ALT, MOD, SHIFT } from "../../../platform/tauri/platform";
import { keybindingShortcutLabel, loadNotesEnabled } from "../../settings/public/settings";
import { NOTES_PANEL_COMMAND } from "../../notes/notesPanel";
import { LAYOUT_PRESETS } from "../../workspace/model/layoutPresets";
export function reloadActionHint(mod = MOD, shift = SHIFT) {
  return `${mod}${shift}R`;
}

export const LAYOUT_ACTION_PREFIX = "layout-";

export function layoutPaletteActions(): Action[] {
  return LAYOUT_PRESETS.map((preset) => ({
    id: `${LAYOUT_ACTION_PREFIX}${preset.id}`,
    get label() {
      return t("Layout: {p0}", { p0: preset.label });
    },
  }));
}

/** Destinations that also have a rail icon or menu item; the palette is the keyboard route. */
function destinationActions(): Action[] {
  const hint = (command: string, fallback: string) =>
    keybindingShortcutLabel(command, fallback) ?? undefined;
  return [
    {
      id: "open-settings",
      get label() {
        return t("Open Settings");
      },
      hint: hint("App: Settings", `${MOD},`),
    },
    {
      id: "open-inbox",
      get label() {
        return t("Open Inbox");
      },
      hint: hint("App: Open Inbox", `${MOD}${SHIFT}I`),
    },
    ...(loadNotesEnabled()
      ? [
          {
            id: "open-notes",
            get label() {
              return t("Open Notes");
            },
            hint: hint("App: Open Notes", `${MOD}${SHIFT}L`),
          },
        ]
      : []),
    {
      id: "open-tasks",
      get label() {
        return t("Open {p0}", { p0: t("Workflows") });
      },
      hint: hint("App: Open Tasks", `${MOD}${SHIFT}Y`),
    },
    {
      id: "open-automations",
      get label() {
        return t("Open {p0}", { p0: t("Automations") });
      },
      hint: hint("App: Open Automations", `${MOD}${SHIFT}U`),
    },
  ];
}

function paletteActions(
  cwd: string,
  stopBackgroundWork: boolean,
  arrangeLayout: boolean,
  recoveryAvailable: boolean,
): Action[] {
  const notes = loadNotesEnabled()
    ? [
        {
          id: "toggle-notes",
          get label() {
            return t("Toggle Notes Panel");
          },
          hint: keybindingShortcutLabel(NOTES_PANEL_COMMAND, `${MOD}${ALT}N`) ?? undefined,
        },
      ]
    : [];
  return [
    {
      id: "reload",
      get label() {
        return t("Reload {p0}", { p0: appName() });
      },
      hint: reloadActionHint(),
    },
    {
      id: "open-crews",
      get label() {
        return t("Open Crews");
      },
      hint: keybindingShortcutLabel("App: Open Crews", `${MOD}${SHIFT}E`) ?? undefined,
    },
    ...destinationActions(),
    ...(recoveryAvailable ? [{ id: "open-recovery", label: t("Recovered work") }] : []),
    ...(stopBackgroundWork
      ? [
          {
            id: "stop-background",
            get label() {
              return t("Stop Background Work in This Session");
            },
          },
        ]
      : []),
    ...(isRemoteProjectPath(cwd)
      ? [
          {
            id: "reconnect-remote",
            get label() {
              return t("Reconnect Machine");
            },
          },
        ]
      : []),
    ...notes,
    ...(arrangeLayout ? layoutPaletteActions() : []),
  ];
}

type Props = {
  open: boolean;
  cwd: string;
  openPaths?: string[];
  initialQuery?: string;
  /** The open session has subagents or commands that can be stopped one by one. */
  stopBackgroundWork?: boolean;
  /** The active tab has several panes, so "Layout: …" commands apply. */
  arrangeLayout?: boolean;
  recoveryAvailable?: boolean;
  onOpenFile: OpenFileFn;
  onRunAction: (id: string) => void;
  onClose: () => void;
};

const NO_OPEN_PATHS: string[] = [];
const NO_FILES: ProjectFile[] = [];

export function FilePicker({
  open,
  cwd,
  openPaths = NO_OPEN_PATHS,
  initialQuery = "",
  stopBackgroundWork = false,
  arrangeLayout = false,
  recoveryAvailable = false,
  onOpenFile,
  onRunAction,
  onClose,
}: Props) {
  useLocale();
  const projectLabels = useProjectLabels();
  const peekFiles = () => peekProjectFiles(cwd);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [query, setQuery] = useState(initialQuery);
  const [files, setFiles] = useState(() => peekFiles() ?? NO_FILES);
  const [loading, setLoading] = useState(() => peekFiles() == null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [retrying, setRetrying] = useState(false);

  // Retarget before ranking so the old project's listing never reaches the new worker.
  const sessionKey = open ? `${cwd}|${initialQuery}` : null;
  const [seenSessionKey, setSeenSessionKey] = useState(sessionKey);
  if (seenSessionKey !== sessionKey) {
    setSeenSessionKey(sessionKey);
    if (sessionKey !== null) {
      const cached = peekFiles();
      setFiles(cached ?? NO_FILES);
      setLoading(cached === null && looksLikeProject(cwd));
      setQuery(initialQuery);
      setRetrying(false);
      setError(null);
    }
  }

  const recents = useMemo(() => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const path of [...recentOpenedFiles(cwd), ...openPaths]) {
      if (seen.has(path)) continue;
      seen.add(path);
      out.push(path);
    }
    return out;
  }, [cwd, openPaths, open]);
  const paletteMode = query.trim().startsWith(">");
  const actionQuery = paletteMode ? query.trim().slice(1).trim() : "";

  const { results, pending: rankingPending } = useFileRanking(
    open && !paletteMode,
    cwd,
    files,
    query,
    recents,
  );
  const actionResults = useMemo((): RankedAction[] => {
    if (!paletteMode) return [];
    const actions = paletteActions(cwd, stopBackgroundWork, arrangeLayout, recoveryAvailable);
    if (!actionQuery) {
      return actions.map((action) => ({
        ...action,
        score: 0,
        positions: [],
      }));
    }
    return actions
      .flatMap((action) => {
        const hit = fuzzyMatch(actionQuery, action.label);
        return hit ? [{ ...action, ...hit }] : [];
      })
      .sort((a, b) => b.score - a.score);
  }, [actionQuery, paletteMode, cwd, stopBackgroundWork, arrangeLayout, recoveryAvailable]);
  const optionCount = paletteMode ? actionResults.length : results.length;
  const [activeIndex, setActive] = useKeyedActiveIndex(sessionKey ?? "closed", optionCount);
  const pendingPick = useRef<{ sessionKey: string | null; query: string } | null>(null);
  const waitingForResults = rankingPending || (loading && files.length === 0);

  useEffect(() => {
    if (!open) return;
    const searchable = looksLikeProject(cwd);
    const cached = peekFiles();
    if (cached) {
      setFiles(cached);
      setLoading(false);
    } else {
      setFiles(NO_FILES);
      setLoading(searchable);
    }
    if (!searchable) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    void revalidateProjectFiles(cwd)
      .then((next) => {
        if (cancelled) return;
        setFiles(next);
        setError(null);
        setLoading(false);
        setRetrying(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(
          isTransientTransportError(err)
            ? presentRemoteError(err, { explicit: true })
            : err instanceof Error
              ? err.message
              : String(err),
        );
        setLoading(false);
        setRetrying(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, cwd, initialQuery, retry]);
  useReloadOnReconnect(open ? cwd : undefined, () => setRetry((value) => value + 1), {
    active: error !== null && files.length === 0,
  });

  useEffect(() => {
    if (!open) return;
    search.current?.focus();
  }, [open]);

  const errorShownCentrally = useConnectionErrorShownCentrally(error);
  const pick = (file: RankedFile) => {
    pendingPick.current = null;
    rememberOpenedFile(cwd, file.path);
    onOpenFile(file.path, undefined, { exact: true });
    onClose();
  };
  const finishPendingPick = useEffectEvent(() => {
    const pending = pendingPick.current;
    if (!pending) return;
    if (open && sessionKey === pending.sessionKey && query === pending.query && !paletteMode) {
      if (waitingForResults) return;
      if (results[0]) pick(results[0]);
    }
    pendingPick.current = null;
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Complete the user's pending open-file action when its worker or disk results arrive.
  useEffect(() => {
    finishPendingPick();
  }, [open, sessionKey, query, waitingForResults, results]);

  if (!open) return null;
  const runAction = (action: RankedAction) => {
    onRunAction(action.id);
    onClose();
  };

  const onSearchKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (isImeComposition(e.nativeEvent)) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (optionCount === 0) return;
      setActive((index) => (index + 1) % optionCount);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      if (optionCount === 0) return;
      setActive((index) => (index - 1 + optionCount) % optionCount);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (paletteMode) {
        const action = actionResults[activeIndex];
        if (action) runAction(action);
      } else if (waitingForResults) {
        pendingPick.current = { sessionKey, query };
      } else {
        const file = results[activeIndex];
        if (file) pick(file);
      }
      return;
    }
    if (e.key === "Tab") e.preventDefault();
  };

  const empty = emptyLabel({
    cwd,
    query,
    loading,
    error: errorShownCentrally ? t("Waiting for the machine…") : error,
    fileCount: files.length,
    matchCount: results.length,
    paletteMode,
    actionCount: actionResults.length,
  });

  const pickerLabel = paletteMode ? t("Command Palette") : t("Go to File");
  return (
    <Modal
      padding="none"
      title={pickerLabel}
      context={looksLikeProject(cwd) ? projectDisplayNameFrom(cwd, projectLabels) : undefined}
      size="md"
      fitViewport={false}
      motion="none"
      onClose={onClose}
    >
      <div
        data-file-picker
        aria-label={pickerLabel}
        aria-busy={!paletteMode && loading}
        className="flex flex-col"
      >
        <div className="pb-1.5">
          <Text
            as="div"
            size="inherit"
            tone="secondary"
            {...surfaceAttributes(
              { frame: "pane", edge: "bottom" },
              "flex items-center gap-2 py-2.5 px-2",
            )}
          >
            <Search className="icon-sm shrink-0" strokeWidth={1.5} />
            <SearchInput
              ref={search}
              clearable={false}
              type="text"
              value={query}
              placeholder={t("Search files or type > for commands")}
              aria-label={pickerLabel}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={optionCount > 0}
              aria-controls={optionCount > 0 ? listId : undefined}
              aria-activedescendant={
                optionCount > 0 && !rankingPending
                  ? `${listId}-option-${encodeURIComponent(paletteMode ? (actionResults[activeIndex]?.id ?? "") : (results[activeIndex]?.path ?? ""))}`
                  : undefined
              }
              aria-busy={(!paletteMode && (loading || rankingPending)) || undefined}
              spellCheck={false}
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="off"
              className="min-w-0 flex-1"
              onChange={(e) => {
                pendingPick.current = null;
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onSearchKey}
            />
          </Text>
        </div>
        {!paletteMode && ((error && !errorShownCentrally) || retrying) ? (
          <Text
            as="div"
            size="caption"
            tone="inherit"
            className="flex min-w-0 items-start gap-2 px-3 py-2"
          >
            {error ? <FilePickerError error={error} /> : null}
            <Button
              variant="ghost"
              size="sm"
              loading={retrying}
              onClick={() => {
                setRetrying(true);
                setRetry((value) => value + 1);
              }}
            >
              {t("Retry")}
            </Button>
          </Text>
        ) : null}
        {!paletteMode &&
        !loading &&
        looksLikeProject(cwd) &&
        projectFilesTruncated(files) !== false &&
        results.length === 0 ? (
          <Text as="p" size="caption" tone="secondary" className="px-3 pb-2">
            {projectFilesTruncated(files)
              ? t("File index is incomplete; some files may not appear.")
              : t("File index completeness is unknown; some files may not appear.")}
          </Text>
        ) : null}
        {empty && !rankingPending && !(error && !files.length) ? (
          <Text as="p" size="caption" tone="secondary" className="px-3 pb-3 pt-1">
            <LiveText text={empty} />
          </Text>
        ) : paletteMode ? (
          <ActionList
            id={listId}
            inputRef={search}
            actions={actionResults}
            active={activeIndex}
            query={actionQuery}
            onActive={setActive}
            onRun={runAction}
          />
        ) : (
          <FileList
            id={listId}
            inputRef={search}
            files={results}
            active={activeIndex}
            query={query}
            onActive={setActive}
            onPick={(file) => {
              if (!waitingForResults) pick(file);
            }}
          />
        )}
      </div>
    </Modal>
  );
}

function emptyLabel({
  cwd,
  query,
  loading,
  error,
  fileCount,
  matchCount,
  paletteMode,
  actionCount,
}: {
  cwd: string;
  query: string;
  loading: boolean;
  error: string | null;
  fileCount: number;
  matchCount: number;
  paletteMode: boolean;
  actionCount: number;
}): string | null {
  if (paletteMode) return actionCount === 0 ? t("No matching commands") : null;
  if (error && fileCount === 0) return error;
  if (!looksLikeProject(cwd)) return t("Open a project to search files");
  if (loading && fileCount === 0) return t("Indexing files…");
  if (fileCount === 0) return t("No files found");
  if (matchCount === 0) {
    return query.trim() ? t("No matching files") : t("Type a file name to search");
  }
  return null;
}
