import { copyMessage } from "../../../platform/tauri/clipboard";
import { selectedComposerAttachments } from "../../sessions/public/composerMentions";
import { errorText } from "../../../shared/lib/errors";
import { usePickerList } from "../../../shared/ui/picker";
import { Divider } from "../../../shared/ui/Divider";
import { Surface } from "../../../shared/ui/Surface";
import { PickerListRoot } from "../../../shared/ui/picker/PickerList";
import { usePointerMovement } from "../../../shared/ui/picker/usePointerMovement";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Text } from "../../../shared/ui/Text";
import { Alert } from "../../../shared/ui/Alert";
import { ErrorDetails } from "../../../shared/ui/ErrorDetails";
import { IS_MAC, MOD } from "../../../platform/tauri/platform";
import { Button } from "../../../shared/ui/Button";
import { ListRow } from "../../../shared/ui/ListRow";
import { PromptField } from "../../../shared/ui/PromptField";
import { PopoverSearchHeader } from "../../../shared/ui/PopoverSearchHeader";
import { projectDisplayName } from "../../projects/public/projectNames";
import { looksLikeProject } from "../../projects/public/recents";
import { isProjectlessCwd } from "../../sessions/public/projectless";
import { t, useLocale } from "../../../shared/i18n";
import { useComposerSpelling } from "../../settings/public/composerSpelling";
import { PRODUCT_IDENTITY } from "../../../shared/lib/productIdentity";
import { useWorkspaceCreation } from "../../workspaces/model/workspaceCreation";
import { WorkspaceCreationStatus } from "../../workspaces/ui/WorkspaceCreationStatus";
import { QuickWorkspaceControls } from "./QuickWorkspaceControls";
import {
  workspaceForProject,
  quickWorkspaceLaunch,
  type QuickWorkspace,
} from "../model/quickWorkspace";
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type SetStateAction,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { prettyParent } from "../../../shared/lib/paths";
import { messageAfterCommand, trimMessage } from "../../../shared/lib/text/trimMessage";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { Plus, X, ImagePlus, Maximize2 } from "../../../shared/ui/icons";
import { QuickProjectIcon, loadQuickProjectAppearance } from "./QuickProjectIcon";
import {
  getModelSnapshot,
  subscribeModels,
  saveLastModelSettings,
  saveRecentModelChoice,
} from "../../sessions/model/models";
import {
  HARNESS_TITLE,
  RUNTIME_MODE_LABEL,
  unavailableRuntimeModes,
  type HarnessId,
  type RuntimeMode,
  harnessSupportsAttachments,
} from "../../sessions/model/session";
import { Popover, popupListClassName } from "../../../shared/ui/Popover";
import { AttachmentChip } from "../../sessions/ui/AttachmentChip";
import { ComposerHighlight } from "../../sessions/ui/ComposerHighlight";
import { useComposerSkills } from "../../sessions/ui/useComposerSkills";
import {
  cachedSkillPolicy,
  expandSkillGroupTokens,
  skillGroupPickerItems,
  skillGroupUnavailableMessage,
  unavailableSkillGroups,
  useSkillGroups,
} from "../../skills/public/skillGroups";
import { skillTextParts, skillInvocationTokens } from "../../skills/model/skills";
import {
  attachmentDraftTokens,
  compactAttachmentDraftTokens,
  deleteTokenAtCaret,
  attachmentsDroppedByEdit,
  insertAtSelection,
  removeAttachmentFromText,
  tokensForIncoming,
} from "../../sessions/model/attachmentTokens";
import {
  applyMentionDeletion,
  deleteScopedMentionAtCaret,
} from "../../sessions/public/composerMentions";
import { quickLaunchAttachments } from "../model/quickAttachments";
import { useQuickAttachments } from "./useQuickAttachments";
import type { QuickNotice } from "../model/screenCaptureAccess";
import { PermissionRecoveryAction } from "../../permissions";
import { HarnessIcon } from "../../sessions/public/HarnessIcon";
import { QuickPermissionIcon, QuickPermissions } from "./QuickPermissions";
import { QuickModelSelector } from "./QuickModelSelector";
import { useQuickPromptBridge } from "./useQuickPromptBridge";
import { useQuickNativeListeners } from "./useQuickNativeListeners";
import { quickModeCommands, useQuickPickers } from "./useQuickPickers";
import { useQuickPickerMotion } from "./useQuickPickerMotion";
import { OPERATOR_COMMAND } from "../../sessions/model/operatorCommand";
import { ORCHESTRATOR_COMMAND } from "../../sessions/model/orchestratorCommand";
import { PLAN_COMMAND } from "../../sessions/model/plan";
import { DRAFT_COMMAND } from "../../sessions/model/draftCommand";
import { leadingModeCommand, MODE_COMMAND_STYLES } from "../../sessions/ui/modeCommands";
import {
  initialQuickChoice,
  initialQuickProject,
  loadQuickProjects,
  quickLaunchRefusal,
  rememberQuickProject,
  resolveQuickModel,
  type QuickLaunch,
} from "../model/quickComposer";
import { keepQuickSettings, quickLaunchSettings } from "../model/quickHelperChoices";
import { quickSessionModelSettings, quickSessionRuntimeMode } from "../model/quickSessionDefaults";
import { nativeQuickLaunches } from "../model/nativeQuickLaunch";
import {
  quickComposerClosure,
  type QuickComposerClosureRuntime,
  type QuickComposerDraft,
} from "../model/quickComposerClosure";

/** Tallest the prompt grows before it scrolls, in px. */
const PROMPT_MAX_HEIGHT = 220;

function modeNames(): ReadonlySet<string> {
  return new Set([OPERATOR_COMMAND, ...quickModeCommands()].map((command) => command.name));
}
/** Sized for the 16px prompt, as the main composer's indent is for 14px. */
const MODE_INDENT = "15px";
/** The mode a prompt starts with, and the prompt the session should get. */
export function quickPromptMode(text: string): {
  prompt: string;
  mode: string | null;
} {
  const match = text.match(/^\/([a-z]+)(?=\s|$)/);
  const mode = match?.[1] && modeNames().has(match[1]) ? match[1] : null;
  if (!mode || mode === OPERATOR_COMMAND.name) return { prompt: text, mode };
  return { prompt: messageAfterCommand(text.slice(match![0].length)), mode };
}

export function QuickComposer({
  onShown,
  closure = quickComposerClosure,
}: {
  onShown: () => void;
  /** Trusted renderer composition/test isolation, never a renderer RPC grant. */
  closure?: QuickComposerClosureRuntime;
}) {
  useLocale();
  const spelling = useComposerSpelling();
  const [projects, setProjects] = useState(loadQuickProjects);
  const [projectAppearance, setProjectAppearance] = useState(loadQuickProjectAppearance);
  const [availableHarnesses, setAvailableHarnesses] = useState<HarnessId[] | null>(null);
  const [initial] = useState<QuickComposerDraft>(() => {
    const cwd = initialQuickProject(projects);
    return {
      prompt: "",
      attachments: [],
      cwd,
      choice: initialQuickChoice(),
      modelSettings: {},
      pickedRuntimeMode: null,
      workspaceChoice: { cwd },
    };
  });
  const owner = useMemo(() => closure.bind(closure.window(initial)), [closure, initial]);
  useSyncExternalStore(owner.subscribe, owner.version);
  const { cwd, choice, workspaceChoice, modelSettings, pickedRuntimeMode, prompt } = owner.draft();
  const setField = useCallback(
    <K extends keyof QuickComposerDraft>(key: K, action: SetStateAction<QuickComposerDraft[K]>) => {
      if (!owner.canMutate()) return;
      owner.update((draft) => {
        const value =
          typeof action === "function"
            ? (action as (before: QuickComposerDraft[K]) => QuickComposerDraft[K])(draft[key])
            : action;
        return value === draft[key] ? draft : { ...draft, [key]: value };
      });
    },
    [owner],
  );
  const setCwd = useCallback(
    (value: SetStateAction<string | null>) => setField("cwd", value),
    [setField],
  );
  const setChoice = useCallback(
    (value: QuickComposerDraft["choice"]) => setField("choice", value),
    [setField],
  );
  const setWorkspaceChoice = useCallback(
    (value: QuickWorkspace) => setField("workspaceChoice", value),
    [setField],
  );
  const setModelSettings = useCallback(
    (value: Record<string, string>) => setField("modelSettings", value),
    [setField],
  );
  const setPickedRuntimeMode = useCallback(
    (value: RuntimeMode) => setField("pickedRuntimeMode", value),
    [setField],
  );
  const setPrompt = useCallback(
    (value: SetStateAction<string>) => {
      if (!owner.canMutate()) return;
      const next = typeof value === "function" ? value(owner.draft().prompt) : value;
      // Match actual DOM and retained state in the same admitted turn. A pending
      // controlled React commit is not an attachment/result capture barrier.
      if (promptRef.current) promptRef.current.value = next;
      setField("prompt", next);
    },
    [owner, setField],
  );
  const workspaceCwd = cwd && looksLikeProject(cwd) && !isProjectlessCwd(cwd) ? cwd : null;
  const workspace = workspaceForProject(workspaceChoice, workspaceCwd);
  const workspaceCreation = useWorkspaceCreation(
    workspaceCwd ?? "",
    !!workspaceCwd && !workspace.tree,
    workspace.mode,
    workspace.base,
  );
  // Pending is bounded by the policy-read timeout; only an explicit worktree choice
  // makes a failed read a hard stop. Automatic falls back to the current checkout.
  const workspaceBlocked =
    !!workspaceCwd &&
    !workspace.tree &&
    (workspaceCreation.pending || (!!workspaceCreation.error && workspace.mode === "worktree"));
  const [gitOpen, setGitOpen] = useState(false);
  // Re-render when a workspace window's live catalog lands.
  const catalogVersion = useSyncExternalStore(subscribeModels, getModelSnapshot);
  // Only what the user picked is stored. Until then the mode follows the
  // selected harness's default for a new session, so it tracks the limits a
  // workspace window reports after the panel opened.
  const leadingMode = leadingModeCommand(prompt, modeNames());
  const { skills } = useComposerSkills({
    harness: choice.harness,
    executionCwd: cwd ?? "",
    pickerOpen: false,
  });
  const skillGroups = skillGroupPickerItems(useSkillGroups(), skills, cachedSkillPolicy());
  const skillNames = new Set([
    ...skills.filter((skill) => skill.kind !== "template").map((skill) => skill.invocation),
    ...skillGroups.map((group) => group.invocation),
  ]);
  const [error, setError] = useState<QuickNotice | null>(null);
  const [uiBusy, setBusy] = useState(false);
  const busy = uiBusy || owner.launching;
  const submitting = useRef(false);
  const attachmentsSupported = harnessSupportsAttachments(choice.harness);
  const frameRef = useRef<HTMLDivElement>(null);
  const attachments = useQuickAttachments(
    attachmentsSupported && !busy,
    setError,
    (added, previous) => insertPromptText(tokensForIncoming(previous, added)),
    owner,
    frameRef,
  );
  const pickerRef = useRef<HTMLDivElement>(null);
  const plusRef = useRef<HTMLButtonElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useQuickPromptBridge(owner, promptRef);

  /** Text goes at the caret when the prompt has focus, otherwise at the end. */
  function insertPromptText(insertion: string) {
    if (!owner.canMutate()) return;
    const field = promptRef.current;
    if (!insertion) return;
    if (!field) {
      setPrompt((text) => `${text}${text && !/\s$/.test(text) ? " " : ""}${insertion}`);
      return;
    }
    const focused = document.activeElement === field;
    const edit = insertAtSelection(
      field.value,
      focused ? { start: field.selectionStart, end: field.selectionEnd } : null,
      insertion,
    );
    setPrompt(edit.text);
    // A controlled value moves the caret to the end when it is set.
    requestAnimationFrame(() => field.setSelectionRange(edit.caret, edit.caret));
  }

  const focusPrompt = useCallback(() => {
    requestAnimationFrame(() => {
      const field = promptRef.current;
      if (!field) return;
      field.focus({ preventScroll: true });
      field.setSelectionRange(field.value.length, field.value.length);
    });
  }, []);

  const {
    picker,
    query,
    highlight,
    queryRef,
    projectOptions,
    commandOptions,
    optionCount,
    setQuery,
    setHighlight,
    reset: resetPickers,
    hide: hidePicker,
    openPicker,
    closePicker,
    chooseAt,
    syncPromptCommand,
  } = useQuickPickers({
    owner,
    promptRef,
    projects,
    cwd,
    busy,
    gitOpen,
    focusPrompt,
    setPrompt,
    setCwd,
    setWorkspaceChoice,
  });
  // Keyboard scrolling slides rows under a resting pointer; only a real pointer move may take the highlight.
  const pointerMoved = usePointerMovement();
  const resetTransient = useCallback(() => {
    resetPickers();
    setError(null);
  }, [resetPickers]);
  useQuickNativeListeners({
    owner,
    onShown,
    focusPrompt,
    resetTransient,
    setProjects,
    setProjectAppearance,
    setCwd,
    setChoice,
    setModelSettings,
    setAvailableHarnesses,
  });

  // Scroll only the list. scrollIntoView also scrolls the clipped card/root
  // while the native window is still catching up with the expanded content.
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !row) return;
    const listRect = list.getBoundingClientRect();
    const rowRect = row.getBoundingClientRect();
    if (rowRect.top < listRect.top) {
      list.scrollTop += rowRect.top - listRect.top;
    } else if (rowRect.bottom > listRect.bottom) {
      list.scrollTop += rowRect.bottom - listRect.bottom;
    }
  }, [highlight, picker, query, catalogVersion]);

  useLayoutEffect(() => {
    const field = promptRef.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${Math.min(field.scrollHeight, PROMPT_MAX_HEIGHT)}px`;
  }, [prompt, leadingMode?.name]);

  const onGitOpenChange = useCallback(
    (open: boolean) => {
      setGitOpen(open);
      if (open) resetPickers();
    },
    [resetPickers],
  );
  useQuickPickerMotion(frameRef, pickerRef, picker);

  const resolvedModel = resolveQuickModel(choice);
  const model = resolvedModel ?? {
    ...choice,
    id: choice.model,
    name: t("Loading…"),
  };
  const settings = quickSessionModelSettings(model, cwd ?? undefined, modelSettings);
  const runtimeMode = quickSessionRuntimeMode(model.harness, cwd ?? undefined, pickedRuntimeMode);
  useLayoutEffect(() => {
    owner.effective({
      model: resolvedModel ? { harness: model.harness, id: model.id } : null,
      settings,
      runtimeMode,
      workspace: {
        ...workspace,
        resolvedMode: workspaceCreation.mode,
        ...(workspace.base || workspaceCreation.base
          ? { base: workspace.base || workspaceCreation.base }
          : {}),
      },
      workspacePending: workspaceCreation.pending,
      ...(workspaceCreation.error ? { workspaceError: workspaceCreation.error } : {}),
    });
  });
  const removeAttachment = (id: string) => {
    if (!owner.canMutate()) return;
    setPrompt((current) =>
      removeAttachmentFromText(
        current,
        attachments.files,
        attachments.files.findIndex((file) => file.id === id),
      ),
    );
    attachments.remove(id);
  };

  const dismiss = () =>
    void invoke("quick_composer_dismiss").catch((reason) =>
      setError({ title: t("Could not close the quick composer."), message: errorText(reason) }),
    );

  const submit = async (reveal: boolean) => {
    if (!owner.canMutate() || owner.pending) return;
    const current = owner.draft();
    const recoveringLaunch = nativeQuickLaunches.has(owner.rendererWindowId);
    const submittedPrompt = promptRef.current?.value ?? current.prompt;
    const selectedModel = resolveQuickModel(current.choice);
    const selectedWorkspace = workspaceForProject(current.workspaceChoice, current.cwd);
    const selectedSettings = selectedModel
      ? quickSessionModelSettings(selectedModel, current.cwd ?? undefined, current.modelSettings)
      : {};
    const selectedRuntime = quickSessionRuntimeMode(
      current.choice.harness,
      current.cwd ?? undefined,
      current.pickedRuntimeMode,
    );
    const launchMode = quickPromptMode(trimMessage(submittedPrompt));
    const typed = compactAttachmentDraftTokens(launchMode.prompt, current.attachments);
    // A saved group the new session cannot resolve would start it with an unknown command.
    const unavailableGroups = recoveringLaunch ? [] : unavailableSkillGroups(typed, skillGroups);
    if (unavailableGroups.length) {
      setError({ title: skillGroupUnavailableMessage(unavailableGroups) });
      return;
    }
    const text = expandSkillGroupTokens(typed, skillGroups);
    if (
      (!recoveringLaunch && !text && !current.attachments.length) ||
      (!recoveringLaunch && !current.cwd) ||
      submitting.current ||
      attachments.loading ||
      gitOpen ||
      (!recoveringLaunch && workspaceBlocked) ||
      (!recoveringLaunch && !selectedModel) ||
      (!recoveringLaunch &&
        selectedModel &&
        current.attachments.length > 0 &&
        !harnessSupportsAttachments(selectedModel.harness))
    )
      return;
    const intent = launchMode.mode === PLAN_COMMAND.name ? ("plan" as const) : undefined;
    const refusal =
      !recoveringLaunch && selectedModel
        ? quickLaunchRefusal(selectedModel.harness, selectedRuntime, intent)
        : null;
    if (refusal) {
      setError({ title: refusal });
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    const picked = selectedModel
      ? { harness: selectedModel.harness, model: selectedModel.id }
      : current.choice;
    const selectedCwd = current.cwd ?? "";
    // The first explicit action may submit once. Closure retry only observes;
    // a later explicit Start reconciles the retained original Native tuple.
    let explicit = true;
    const lineage: { intentId?: string } = {};
    try {
      const baseRequest = {
        prompt: text,
        ...(launchMode.mode === DRAFT_COMMAND.name ? { draft: true } : {}),
        ...(launchMode.mode === PLAN_COMMAND.name
          ? { intent: "plan" as const }
          : launchMode.mode === ORCHESTRATOR_COMMAND.name
            ? { intent: "orchestrate" as const }
            : {}),
        cwd: selectedCwd,
        ...picked,
        modelSettings: quickLaunchSettings(selectedSettings, current.modelSettings),
        runtimeMode: selectedRuntime,
        attachments: quickLaunchAttachments(current.attachments),
        reveal,
      };
      await owner.prepare(async (accepted) => {
        const launch = nativeQuickLaunches.run({
          key: owner.rendererWindowId,
          intentId: owner.intentId,
          rawPrompt: submittedPrompt,
          explicit,
          lineage,
          prepare: async () =>
            ({
              ...baseRequest,
              ...(await accepted.stage("launch-workspace", () =>
                quickWorkspaceLaunch(selectedWorkspace),
              )),
            }) as QuickLaunch,
        });
        explicit = false;
        const delivered = await launch;
        let cleanup = Promise.resolve();
        accepted.apply(() => {
          rememberQuickProject(delivered.request.cwd);
          saveLastModelSettings(delivered.request.modelSettings ?? {});
          if (delivered.request.model)
            saveRecentModelChoice(delivered.request.harness, delivered.request.model);
          const latestPrompt = owner.currentPrompt();
          const covered = !owner.composing && latestPrompt === delivered.rawPrompt;
          if (covered) setPrompt("");
          else owner.externalPrompt(latestPrompt);
          resetPickers();
          if (covered) cleanup = attachments.clearAfterHandoff(delivered.request.attachments);
        });
        await cleanup;
        accepted.apply(() => {
          nativeQuickLaunches.complete(owner.rendererWindowId, delivered);
          owner.nextIntent();
        });
      }, "launch");
    } catch (reason) {
      setError({ title: t("Could not start the session."), message: errorText(reason) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const onPromptKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeComposition(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      if (picker) closePicker();
      else dismiss();
      return;
    }
    if (!owner.canMutate()) {
      event.preventDefault();
      return;
    }
    const field = event.currentTarget;
    if (
      (event.key === "Backspace" || event.key === "Delete") &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      field.selectionStart === field.selectionEnd
    ) {
      const direction = event.key === "Backspace" ? "back" : "forward";
      const mentionEdit = deleteScopedMentionAtCaret(field.value, field.selectionStart, direction);
      if (mentionEdit) {
        event.preventDefault();
        if (!applyMentionDeletion(field, mentionEdit)) {
          setPrompt(mentionEdit.text);
          syncPromptCommand(field);
        }
        return;
      }
      const edit = deleteTokenAtCaret(
        field.value,
        field.selectionStart,
        direction,
        attachments.files,
        [],
        skillInvocationTokens(field.value).filter((token) => skillNames.has(token.name)),
      );
      if (edit) {
        event.preventDefault();
        const previous = attachments.files;
        const dropped = attachmentsDroppedByEdit(field.value, edit.text, previous);
        let text = edit.text;
        let caret = edit.caret;
        for (const index of dropped.sort((a, b) => b - a)) {
          caret = removeAttachmentFromText(text.slice(0, caret), previous, index).length;
          text = removeAttachmentFromText(text, previous, index);
          attachments.remove(previous[index].id);
        }
        field.value = text;
        field.setSelectionRange(caret, caret);
        setPrompt(text);
        syncPromptCommand(field);
        return;
      }
    }
    if (picker === "commands") {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (optionCount === 0) return;
        const step = event.key === "ArrowDown" ? 1 : -1;
        setHighlight((index) => (index + step + optionCount) % optionCount);
        return;
      }
      if (
        optionCount > 0 &&
        !event.shiftKey &&
        !event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        (event.key === "Enter" || event.key === "Tab")
      ) {
        event.preventDefault();
        chooseAt(Math.min(highlight, optionCount - 1));
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void submit(IS_MAC ? event.metaKey : event.ctrlKey);
      return;
    }
    if ((IS_MAC ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      openPicker("project");
      return;
    }
    if ((IS_MAC ? event.metaKey : event.ctrlKey) && event.key === ".") {
      event.preventDefault();
      openPicker("model");
    }
  };

  const projectList = usePickerList({
    options: projectOptions.map((path) => ({ value: path, title: projectDisplayName(path) })),
    value: null,
    activeValue: projectOptions[Math.min(highlight, projectOptions.length - 1)] ?? null,
    onActiveValueChange: (path) =>
      setHighlight(projectOptions.findIndex((entry) => entry === path)),
    onChange: (path) => chooseAt(projectOptions.indexOf(path)),
    inputRef: queryRef,
    loop: true,
  });

  const canSubmit = Boolean(
    (nativeQuickLaunches.has(owner.rendererWindowId) ||
      ((quickPromptMode(prompt.trim()).prompt.trim() || attachments.files.length) &&
        cwd &&
        !workspaceBlocked &&
        resolvedModel &&
        (attachmentsSupported || !attachments.files.length))) &&
    !busy &&
    !owner.pending &&
    !attachments.loading &&
    !gitOpen,
  );

  const submitDisabledReason =
    canSubmit || busy || attachments.loading || workspaceBlocked
      ? undefined
      : gitOpen
        ? t("Close the workspace options to continue.")
        : owner.pending
          ? t("Working…")
          : !cwd
            ? t("Choose a project first.")
            : !resolvedModel
              ? t("Choose a model first.")
              : !attachmentsSupported && attachments.files.length
                ? t("This conversation does not accept attachments.")
                : undefined;

  return (
    // Selectors expand below the toolbar without moving the prompt.
    <Surface
      ref={frameRef}
      variant="floating"
      frame="pane"
      radius="popup"
      padding="none"
      data-ui-focus-group=""
      data-external-drop-owner="quick-attachments"
      onPaste={attachments.onPaste}
      onDragOver={attachments.onDragOver}
      onDragLeave={attachments.onDragLeave}
      onDrop={attachments.onDrop}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        if (picker) closePicker();
        else dismiss();
      }}
      className="relative flex max-h-[520px] flex-col overflow-clip"
    >
      <div
        className="group absolute inset-x-0 top-0 z-(--layer-pane-sheet) flex h-3 cursor-grab items-start justify-center pt-1 active:cursor-grabbing"
        onMouseDown={(event) => {
          if (event.button !== 0) return;
          event.preventDefault();
          void getCurrentWindow()
            .startDragging()
            .catch(() => undefined);
        }}
      >
        <span className="pointer-events-none h-0.5 w-6 rounded-full bg-(--ui-text-muted) opacity-50 transition-opacity group-hover:opacity-100" />
      </div>
      <Button
        iconOnly
        label={t("Close composer")}
        variant="ghost"
        motion="none"
        shortcut="Esc"
        onClick={dismiss}
        // Above the drag strip.
        className="absolute right-2 top-2 z-(--layer-hover-card) grid place-items-center"
      >
        <X className="icon-xs" />
      </Button>
      <div className="flex shrink-0 items-center gap-2 ps-5 pe-9 pt-3">
        <QuickWorkspaceControls
          key={cwd}
          value={workspace}
          resolvedMode={workspaceCreation.mode}
          resolvedBase={workspaceCreation.base}
          enabled={!busy && !picker}
          canOpen={owner.canMutate}
          prepare={(operation) => owner.prepare(() => operation())}
          onChange={setWorkspaceChoice}
          onError={(message) =>
            setError({ title: t("Could not open the workspace options."), message })
          }
          onOpenChange={onGitOpenChange}
          onClose={focusPrompt}
        />
        <Button
          selected={picker === "project"}
          variant="chip"
          motion="none"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => openPicker("project")}
          disabled={projects.length === 0}
          disabledReason={projects.length === 0 ? t("Open a project first.") : undefined}
          shortcut="mod+p"
          expanded={picker === "project"}
          truncate
          startIcon={
            cwd ? (
              <QuickProjectIcon
                projectPath={cwd}
                appearance={projectAppearance}
                className="size-3 shrink-0"
              />
            ) : undefined
          }
          className="ms-auto min-w-0 max-w-[40%]"
        >
          {cwd ? projectDisplayName(cwd) : t("No project")}
        </Button>
      </div>
      {attachments.files.length ? (
        <div
          aria-label={t("Attachments")}
          className="flex max-h-28 shrink-0 flex-wrap gap-1.5 overflow-y-auto px-5 pt-4 pb-1"
        >
          {attachments.files.map((file, index) => (
            <AttachmentChip
              key={file.id}
              attachment={file}
              token={attachmentDraftTokens(attachments.files)[index]}
              onInsertToken={
                busy
                  ? undefined
                  : () => insertPromptText(attachmentDraftTokens(attachments.files)[index])
              }
              onRemove={busy ? undefined : () => removeAttachment(file.id)}
            />
          ))}
        </div>
      ) : null}
      <PromptField
        label={t("Prompt")}
        framed={false}
        frameClassName="shrink-0"
        autosize={false}
        minRows={2}
        textSize="title"
        inset={{
          blockStart: "1rem",
          blockEnd: "0.5rem",
          inlineStart: "1.25rem",
          inlineEnd: "2.25rem",
        }}
        indent={leadingMode ? MODE_INDENT : undefined}
        editorClassName="scrollbar-none select-text"
        overlayRef={highlightRef}
        overlay={
          <ComposerHighlight
            text={prompt}
            mode={leadingMode}
            modeIndent={MODE_INDENT}
            modeIconClassName="size-4"
            names={skillNames}
            skillParts={skillTextParts}
            skillDetails={
              new Map(skills.map((skill) => [skill.invocation, { description: skill.description }]))
            }
            mentions={new Map()}
            mcpTags={[]}
            attachments={attachments.files}
            citations={0}
            field={promptRef}
          />
        }
        ref={promptRef}
        value={prompt}
        onChange={(event) => {
          setPrompt(event.target.value);
          syncPromptCommand(event.currentTarget);
        }}
        onCopy={(event) => {
          const { value, selectionStart, selectionEnd } = event.currentTarget;
          const selection = selectedComposerAttachments(
            value,
            selectionStart,
            selectionEnd,
            attachments.files,
          );
          if (!selection) return;
          event.preventDefault();
          void copyMessage(selection.text, selection.selected).catch((error: unknown) => {
            if (owner.canMutate())
              setError({ title: t("Could not copy the selection."), message: errorText(error) });
          });
        }}
        onClick={(event) => syncPromptCommand(event.currentTarget)}
        onKeyDown={onPromptKeyDown}
        onKeyUp={(event) => {
          if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
            syncPromptCommand(event.currentTarget);
        }}
        placeholder={
          cwd
            ? t("Start a {p0} session in {p1}…", {
                p0: HARNESS_TITLE[model.harness],
                p1: projectDisplayName(cwd),
              })
            : t("Open a project in {p0} first", {
                p0: PRODUCT_IDENTITY.displayName,
              })
        }
        disabled={!cwd}
        aria-autocomplete="list"
        aria-controls={picker === "commands" ? "quick-composer-commands" : undefined}
        aria-expanded={picker === "commands"}
        aria-activedescendant={
          picker === "commands" && commandOptions[highlight]
            ? `quick-command-${commandOptions[highlight].invocation}`
            : undefined
        }
        spellCheck={spelling}
        autoCorrect={spelling ? "on" : "off"}
      />

      {attachments.files.length && !attachmentsSupported ? (
        <Alert tone="warning">
          {t("Choose a provider that supports attachments, or remove the attached files.")}
        </Alert>
      ) : null}
      {workspaceCwd &&
      !workspace.tree &&
      (workspaceCreation.pending ||
        workspaceCreation.error ||
        workspaceCreation.mode === "worktree") ? (
        <WorkspaceCreationStatus
          preview={workspaceCreation.mode === "worktree" ? workspaceCreation.preview : undefined}
          pending={workspaceCreation.pending}
          error={workspaceCreation.error}
          onRetry={workspaceCreation.refresh}
          onUseCurrentCheckout={
            workspaceCreation.updateRequired
              ? () => setWorkspaceChoice({ cwd, mode: "current" })
              : undefined
          }
        />
      ) : null}
      {error ? (
        <Alert
          tone="danger"
          title={error.title}
          className="mx-3 mb-2 min-w-0 break-words"
          extra={
            <>
              {error.message ? <ErrorDetails title={error.title} detail={error.message} /> : null}
              {error.recovery === "screen-recording" ? (
                <PermissionRecoveryAction id="screen-recording" />
              ) : null}
            </>
          }
        />
      ) : null}
      <Divider decorative />
      <div className="flex shrink-0 items-center gap-1.5 px-3 py-2">
        <Button
          iconOnly
          label={t("Add attachment")}
          selected={picker === "attachments"}
          variant="ghost"
          motion="none"
          ref={plusRef}
          aria-expanded={picker === "attachments"}
          disabled={!attachmentsSupported || attachments.loading || busy}
          disabledReason={
            !attachmentsSupported
              ? t("This provider does not support attachments")
              : attachments.loading
                ? t("Adding attachment…")
                : busy
                  ? t("Working…")
                  : undefined
          }
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => openPicker("attachments")}
          className="shrink-0"
        >
          <Plus className="icon-sm" />
        </Button>
        <Button
          selected={picker === "model"}
          variant="chip"
          motion="none"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => openPicker("model")}
          shortcut="mod+."
          expanded={picker === "model"}
          truncate
          startIcon={<HarnessIcon harness={model.harness} className="icon-sm shrink-0" />}
          className="min-w-0 max-w-[40%]"
        >
          {model.name}
        </Button>
        {model.harness !== "fx" ? (
          <Button
            selected={picker === "permissions"}
            variant="chip"
            motion="none"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => openPicker("permissions")}
            aria-label={t("Permissions")}
            expanded={picker === "permissions"}
            truncate
            startIcon={<QuickPermissionIcon mode={runtimeMode} className="icon-sm shrink-0" />}
            className="min-w-0"
          >
            <span className="max-[450px]:hidden">{RUNTIME_MODE_LABEL[runtimeMode]}</span>
          </Button>
        ) : null}
        <Text size="micro" tone="secondary" className="ms-auto flex shrink-0 items-center gap-3">
          {attachments.loading ? <LoadingText>{t("Adding attachment…")}</LoadingText> : null}
          <Button
            variant="primary"
            tone="accent"
            motion="none"
            shortcut="Enter"
            tooltip={t("{p0}↵ start and open", { p0: MOD })}
            onClick={() => void submit(false)}
            disabled={!canSubmit}
            disabledReason={submitDisabledReason}
            loading={busy}
          >
            {leadingMode?.name === DRAFT_COMMAND.name ? t("Save draft") : t("Start")}
          </Button>
        </Text>
      </div>

      {picker === "attachments" ? (
        <Popover
          anchor={plusRef}
          side="top"
          align="start"
          minWidth={220}
          gap={4}
          autoFocus
          tabIndex={-1}
          onDismiss={closePicker}
          className={popupListClassName}
        >
          <Button
            variant="ghost"
            motion="none"
            disabled={attachments.loading || !attachmentsSupported}
            disabledReason={
              !attachmentsSupported
                ? t("This provider does not support attachments")
                : attachments.loading
                  ? t("Adding attachment…")
                  : undefined
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              hidePicker();
              void attachments.chooseFiles().then(focusPrompt);
            }}
            fullWidth
            startIcon={<ImagePlus className="icon-sm" />}
          >
            {t("Choose files…")}
          </Button>
          <Button
            variant="ghost"
            motion="none"
            disabled={attachments.loading || !attachmentsSupported}
            disabledReason={
              !attachmentsSupported
                ? t("This provider does not support attachments")
                : attachments.loading
                  ? t("Adding attachment…")
                  : undefined
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              hidePicker();
              void attachments.takeScreenshot().then(focusPrompt);
            }}
            fullWidth
            startIcon={<Maximize2 className="icon-sm" />}
          >
            {t("Take screenshot…")}
          </Button>
        </Popover>
      ) : null}
      {picker && picker !== "attachments" ? (
        <div ref={pickerRef} key={picker} className="flex min-h-0 flex-col">
          {picker === "commands" || picker === "project" ? <Divider decorative /> : null}
          {picker === "commands" ? (
            <PickerListRoot
              ref={listRef}
              id="quick-composer-commands"
              label={t("Commands")}
              className="shrink-0 p-2"
            >
              {commandOptions.length === 0 ? (
                <EmptyState
                  size="inline"
                  kind="filtered"
                  inset="row"
                  description={t("No matches")}
                />
              ) : (
                commandOptions.map((command, index) => (
                  <ListRow
                    key={command.invocation}
                    id={`quick-command-${command.invocation}`}
                    role="option"
                    aria-selected={index === highlight}
                    active={index === highlight}
                    tabIndex={-1}
                    onPointerMove={(event) => {
                      if (pointerMoved(event)) setHighlight(index);
                    }}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => chooseAt(index)}
                  >
                    <CommandLabel name={command.name} />
                    <Text size="micro" tone="secondary">
                      {command.description}
                    </Text>
                  </ListRow>
                ))
              )}
            </PickerListRoot>
          ) : null}
          {picker === "model" ? (
            <QuickModelSelector
              cwd={cwd ?? undefined}
              model={model}
              values={settings}
              availableHarnesses={availableHarnesses}
              onChange={(selected) => {
                setChoice({ harness: selected.harness, model: selected.id });
              }}
              onSettingsChange={(next, repicked) =>
                setModelSettings(
                  keepQuickSettings({
                    kept: modelSettings,
                    shown: settings,
                    next,
                    defaults: quickSessionModelSettings(model, cwd ?? undefined, {}),
                    repicked,
                  }),
                )
              }
              onClose={closePicker}
            />
          ) : null}

          {picker === "permissions" ? (
            <QuickPermissions
              value={runtimeMode}
              unavailable={unavailableRuntimeModes(model.harness)}
              onChange={setPickedRuntimeMode}
              onClose={closePicker}
            />
          ) : null}
          {picker === "project" ? (
            <div className="flex min-h-0 flex-col">
              <PopoverSearchHeader
                {...projectList.searchProps}
                value={query}
                label={t("Search projects")}
                placeholder={t("Search projects…")}
                onValueChange={(value) => {
                  setQuery(value);
                  setHighlight(0);
                }}
                onEscape={closePicker}
                onBlur={(event) => {
                  if (!frameRef.current?.contains(event.relatedTarget as Node | null))
                    closePicker();
                }}
                autoFocus={false}
                divider={false}
                spellCheck={false}
                autoComplete="off"
              />
              <PickerListRoot
                ref={listRef}

                id={projectList.listId}
                label={t("Projects")}
                className="min-h-0 max-h-64 overflow-y-auto overscroll-none px-2 pb-2"
              >
                {optionCount === 0 ? (
                  <EmptyState
                    size="inline"
                    kind="filtered"
                    inset="row"
                    description={t("No matches")}
                  />
                ) : (
                  projectOptions.map((path, index) => (
                    <ListRow
                      key={path}
                      id={projectList.optionId(index)}
                      role="option"
                      aria-selected={index === projectList.activeIndex}
                      active={index === projectList.activeIndex}
                      tabIndex={-1}
                      onPointerMove={(event) => {
                        if (pointerMoved(event)) setHighlight(index);
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => chooseAt(index)}
                    >
                      <QuickProjectIcon
                        projectPath={path}
                        appearance={projectAppearance}
                        className="size-3 shrink-0"
                      />
                      <Text size="inherit" tone="inherit" truncate>
                        {projectDisplayName(path)}
                      </Text>
                      <Text truncate size="micro" tone="secondary" className="ms-auto ps-3">
                        {prettyParent(path)}
                      </Text>
                    </ListRow>
                  ))
                )}
              </PickerListRoot>
            </div>
          ) : null}
        </div>
      ) : null}
    </Surface>
  );
}

function CommandLabel({ name }: { name: string }) {
  const locale = useLocale();
  const style = MODE_COMMAND_STYLES[name];
  return (
    <span className="flex items-center gap-1.5">
      {style ? <style.Icon className="size-3.5 shrink-0" tone={style.menu?.tone} /> : null}
      {name.charAt(0).toLocaleUpperCase(locale) + name.slice(1)}
    </span>
  );
}
