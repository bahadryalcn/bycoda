import { copyOff, skillOverview } from "../model/skillOverview";
import { subscribeAppForeground } from "../../../shared/lib/foregroundPolling";
import {
  describeRemoteError,
  presentRemoteError,
  type RemoteErrorView,
} from "../../connections/public/remoteFailure";
import { errorText } from "../../../shared/lib/errors";
import { SkillAdvancedDialog } from "./SkillAdvancedDialog";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { SkeletonList } from "../../../shared/ui/SkeletonList";
import { SkillActionsMenu } from "./SkillActionsMenu";
import { SkillLibraryHeader } from "./SkillLibraryHeader";
import { SkillLibraryNav } from "./SkillLibraryNav";
import { SkillRowGroupPicker } from "./SkillRowGroupPicker";
import { SkillStartCostDialog } from "./SkillStartCostDialog";
import { removeSkillFromGroup, useSkillGroups } from "../index";
import { setSkillGroupMembers } from "../model/skillGroups";
import { SkillGroupEditor } from "./SkillGroupEditor";
import { SkillGroupDialogs, type GroupEdit } from "./SkillGroupDialogs";
import { AutoGroupDialog } from "./AutoGroupDialog";
import { useSkillScope } from "./useSkillScope";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { InlineError, InlineMessage } from "../../../shared/ui/InlineError";
import { SkillList } from "./SkillList";
import { useRetainedState } from "../../../shared/hooks/useRetainedState";
import { pathKey } from "../../../shared/lib/paths";
import { CollectionFooter } from "../../../shared/ui/ContinuousList";
import { SkillRow } from "./SkillRow";
import { SkillMachinesPanel, type MachineListState } from "./SkillMachinesPanel";
import { CreateSkillDialog } from "./CreateSkillDialog";
import { NoteMarkdownEditor } from "../../notes/ui/NoteMarkdownEditor";
import { MarkdownSource } from "../../sessions/ui/AgentMarkdown";
import { SkillInspector } from "./SkillInspector";
import { skillReachWarning, useSkillReach } from "./SkillReach";
import styles from "./SkillsPage.module.css";
import { t, useLocale } from "../../../shared/i18n";
import { isImeComposition } from "../../../shared/lib/keyboard";
import { matchesSkillSearchShortcut } from "../model/skillSearchShortcut";
import { availableSkillScope, skillsInScope, type SkillScope } from "../model/skillScope";
import {
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { confirmInApp } from "../../../shared/model/appConfirm";
import { canTransferSkill, SkillExistsError, transferSkill } from "../model/transferSkill";
import { setMarkdownViewMode, useMarkdownMode } from "../../sessions/ui/MarkdownModeToggle";
import { cachedLocalSkills, loadLocalSkills } from "../model/localSkillsCache";
import { RecommendedSkills } from "./RecommendedSkills";
import { copyText } from "../../../platform/tauri/clipboard";
import {
  exportSkill,
  deleteSkill,
  getSkillPolicy,
  setSkillEnabled,
  readTextFile,
  writeTextFile,
  type DiscoveredSkill,
} from "../../../platform/tauri/fs";
import {
  createBlankSkill,
  invalidateSkills,
  loadDisabledSkillPaths,
  saveDisabledSkillPaths,
  SKILLS_CHANGE_EVENT,
} from "../model/skills";
import { isRemoteProjectPath } from "../../projects/model/recents";
import { remoteProjectFor } from "../../connections/model/remoteProjects";
import { knownRemoteMachine, useRemoteMachines } from "../../connections/model/connections";
import { remoteProjectMachines } from "../../connections/model/localSync";
import { machineFailure } from "../model/skillMachineFailure";
import {
  cachedMachineSkills,
  listMachineSkills,
  machineSkillsTruncated,
} from "../model/machineSkills";
import { canDeleteSkill } from "../model/deleteSkill";
import { RevealedSetting, Toggle } from "../../../shared/ui/settings";
import { cacheSkillPolicy, cachedSkillPolicy } from "../model/skillPreferences";
import { parseSkillPolicy, type SkillPolicy } from "../../../integrations/harness/core/skillPolicy";
import { runMachineCommand } from "../../connections/model/remoteCommands";

import {
  copyOn,
  filterSkillEntries,
  installedNames,
  mergeSkillLibrary,
  missingGroupMembers,
  skillPresence,
  type SkillCopy,
  type SkillListFilter,
  type SkillMachine as Machine,
} from "../model/skillLibrary";

export function SkillsPage({
  cwd,
  header,
  revealRequest,
}: {
  cwd: string;
  header?: ReactNode;
  revealRequest?: number;
}): ReactNode {
  useLocale();
  const skillGroups = useSkillGroups();
  const [storedScope, setStoredScope] = useSkillScope();
  /** Narrow pages show either the groups and computers or the list. */
  const [browsing, setBrowsing] = useState(false);
  const [choosingMembers, setChoosingMembers] = useState(false);
  const [groupEdit, setGroupEdit] = useState<GroupEdit | null>(null);
  const [groupError, setGroupError] = useState<string | null>(null);
  const revealed = useContext(RevealedSetting);
  const [advancedOpen, setAdvancedOpen] = useState(revealed === "skill-folders");
  const [startCostOpen, setStartCostOpen] = useState(false);
  const [lastReveal, setLastReveal] = useState({
    id: revealed,
    request: revealRequest,
  });
  if (lastReveal.id !== revealed || lastReveal.request !== revealRequest) {
    setLastReveal({ id: revealed, request: revealRequest });
    if (revealed === "skill-folders") setAdvancedOpen(true);
  }
  const previewId = useId();
  const previewOpener = useRef<string | null>(null);
  const workspace = useRef<HTMLDivElement>(null);
  const previewButtons = useRef(new Map<string, HTMLButtonElement>());
  const filterInput = useRef<HTMLInputElement>(null);
  const closePreview = useRef<HTMLButtonElement>(null);
  const [skills, setSkills] = useState(() => cachedLocalSkills(cwd));
  const [localLoading, setLocalLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const deletePending = useRef(false);
  // Every connected machine's skills are listed under this computer's; the
  // machine that owns the open project also lists that project's skills.
  const remoteProject = remoteProjectFor(cwd);
  const projectMachine = remoteProject?.environmentId;
  const { machines: connected } = useRemoteMachines();
  const otherMachineName = t("Other machine");
  const machines: Machine[] = (() => {
    const list = remoteProjectMachines(connected).map((machine) => ({
      environmentId: machine.environmentId,
      name: machine.name,
      cwd: machine.environmentId === projectMachine ? cwd : "",
    }));
    if (projectMachine && !list.some((entry) => entry.environmentId === projectMachine))
      list.push({
        environmentId: projectMachine,
        name: knownRemoteMachine(projectMachine)?.name ?? otherMachineName,
        cwd,
      });
    return list;
  })();
  const [machineLists, setMachineLists] = useState<
    Record<
      string,
      {
        skills: DiscoveredSkill[] | null;
        truncated?: boolean;
        error: string | null;
        loading?: boolean;
      }
    >
  >({});
  const [query, setQuery] = useRetainedState(`skills:${pathKey(cwd)}:query`, "");
  const [listFilter, setListFilter] = useRetainedState<SkillListFilter>(
    `skills:${pathKey(cwd)}:filter`,
    "all",
  );
  const scope = availableSkillScope(
    storedScope,
    skillGroups,
    machines.map((machine) => machine.environmentId),
  );
  const openGroup =
    (scope.kind === "group" && skillGroups.find((group) => group.id === scope.id)) || null;
  const [detailTab, setDetailTab] = useState<"document" | "machines">("document");
  const [actionsMenu, setActionsMenu] = useState<{
    skill: DiscoveredSkill;
    machine: Machine | null;
    anchor: HTMLElement;
  } | null>(null);
  const [creating, setCreating] = useState(false);
  const [showRecommended, setShowRecommended] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refreshScope = useRef("all");
  const localScope = useRef(cwd);
  const machineScopes = useRef(new Map<string, string>());
  const policyScopes = useRef("");
  const requestRefresh = (target = "all") => {
    refreshScope.current = target;
    setReload((value) => value + 1);
  };
  const [disabledPaths, setDisabledPaths] = useState<string[]>(() => loadDisabledSkillPaths());
  const [policies, setPolicies] = useState<Record<string, SkillPolicy>>({});
  const [policyTarget, setPolicyTarget] = useState<string | null>(null);
  const policySaving = policyTarget !== null;
  const policyPending = useRef(false);
  // Only failures are reported; successful actions show their result in the list itself.
  const [actionIssue, setActionIssue] = useState<{ message: string; details?: string } | null>(
    null,
  );
  const clearFeedback = () => setActionIssue(null);
  const [policyErrors, setPolicyErrors] = useState<Record<string, string>>({});
  /** The machine whose last switch change was not saved: shown wherever the switch was used. */
  const [unsavedPolicy, setUnsavedPolicy] = useState<string | null>(null);
  // Path of the skill being copied to the other machine, if any.
  const [transferring, setTransferring] = useState<string | null>(null);
  const transferPending = useRef(false);
  const [previewSkill, setPreviewSkill] = useState<DiscoveredSkill | null>(null);
  // The machine a previewed skill is read from; null for this computer.
  const [previewMachine, setPreviewMachine] = useState<Machine | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<RemoteErrorView | null>(null);
  const [previewRead, setPreviewRead] = useState(0);
  const [previewMode, setPreviewMode] = useMarkdownMode(`skill:${previewSkill?.path ?? ""}`);
  const previewOpen = previewSkill !== null;
  const [editing, setEditing] = useState(false);
  const [split, setSplit] = useState(false);
  const [drafts, setDrafts] = useRetainedState<Record<string, string>>(
    `skills:${pathKey(cwd)}:drafts`,
    {},
  );
  const [draftBases, setDraftBases] = useRetainedState<Record<string, string>>(
    `skills:${pathKey(cwd)}:draft-bases`,
    {},
  );
  const [saving, setSaving] = useState(false);
  const [savedDocument, setSavedDocument] = useState<{
    path: string;
    content: string;
  } | null>(null);
  const savePending = useRef(false);

  const editable = previewSkill !== null && !previewMachine && canDeleteSkill(previewSkill);
  const editingSource = editable && (editing || previewMode === "source");
  const draft = previewSkill ? (drafts[previewSkill.path] ?? previewText) : null;
  const dirty = draft !== null && previewText !== null && draft !== previewText;

  const onSave = async (): Promise<void> => {
    if (!previewSkill || !editable || draft === null || !dirty || savePending.current) return;
    const path = previewSkill.path;
    const content = draft;
    savePending.current = true;
    setSaving(true);
    setActionIssue(null);
    try {
      // Refuse to overwrite an edit made outside this screen since it was read.
      if ((await readTextFile(path)) !== (draftBases[path] ?? previewText)) {
        setActionIssue({
          message: t(
            "SKILL.md changed on disk. Reopen the skill before saving; your draft is kept.",
          ),
        });
        return;
      }
      await writeTextFile(path, content);
      setPreviewText(content);
      setDraftBases((current) => ({ ...current, [path]: content }));
      setDrafts((current) => {
        if (current[path] !== content) return current;
        const next = { ...current };
        delete next[path];
        return next;
      });
      invalidateSkills();
      window.dispatchEvent(new Event(SKILLS_CHANGE_EVENT));
      setSavedDocument({ path, content });
      requestRefresh("local");
    } catch (err) {
      setActionIssue({ message: t("Could not save the skill."), details: errorText(err) });
    } finally {
      savePending.current = false;
      setSaving(false);
    }
  };

  const onPreview = (skill: DiscoveredSkill, machine: Machine | null = null): void => {
    if (savePending.current) return;
    setActionsMenu(null);
    // Every skill opens on its rendered document; editing and source are one click away.
    setEditing(false);
    setSplit(false);
    setMarkdownViewMode(`skill:${skill.path}`, "preview");
    previewOpener.current = `name:${skill.path}`;
    setPreviewMachine(machine);
    if (previewSkill?.path !== skill.path) {
      setPreviewText(null);
      setPreviewError(null);
    }
    setPreviewSkill(skill);
  };

  const registerPreviewButton =
    (key: string) =>
    (button: HTMLButtonElement | null): void => {
      if (button) previewButtons.current.set(key, button);
      else previewButtons.current.delete(key);
    };

  const restorePreviewFocus = useEffectEvent(() => {
    // A rescan replaces row elements, so restore by skill and trigger identity.
    const opener = previewButtons.current.get(previewOpener.current ?? "");
    const target = opener ?? filterInput.current;
    if (target?.isConnected) target.focus();
  });
  // Move focus into the preview and restore it when the preview closes.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Manages preview Escape listener and DOM focus lifecycle while preview is open.
  useEffect(() => {
    if (!previewOpen) return;
    const close = closePreview.current;
    if (close?.parentElement && getComputedStyle(close.parentElement).display === "none")
      close.closest("header")?.querySelector<HTMLElement>("[data-skill-back]")?.focus();
    else close?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposition(event)) return;
      event.preventDefault();
      event.stopPropagation();
      if (savePending.current) return;
      setPreviewSkill(null);
    };
    // Handle body focus after controls, before Settings' window listener.
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      restorePreviewFocus();
    };
  }, [previewOpen]);

  const focusSearch = useEffectEvent((event: KeyboardEvent) => {
    if (!workspace.current || !matchesSkillSearchShortcut(event, workspace.current)) return;
    event.preventDefault();
    event.stopPropagation();
    if (savePending.current) return;
    // The list may be behind the preview or the group list; leaving the preview then focuses the search.
    previewOpener.current = null;
    setPreviewSkill(null);
    setBrowsing(false);
    requestAnimationFrame(() => filterInput.current?.focus());
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Routes Mod+K to this page's search before the application search handler.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => focusSearch(event);
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads SKILL.md preview content from local filesystem or remote Host when previewSkill changes.
  useEffect(() => {
    let cancelled = false;
    setPreviewText(null);
    setPreviewError(null);
    if (!previewSkill) return;
    // A skill on another machine usually lives in its home folder, outside
    // every project, where the host's file commands cannot read; the export
    // command can, so the preview takes SKILL.md from it.
    const path = previewSkill.path;
    const load = isRemoteProjectPath(path)
      ? exportSkill(path, previewMachine?.cwd ?? "").then((bundle) => {
          const file = bundle.files.find((entry) => entry.path.toLowerCase() === "skill.md");
          if (!file) throw new Error(t("SKILL.md is missing."));
          const bytes = Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0));
          return new TextDecoder().decode(bytes);
        })
      : readTextFile(path);
    void load
      .then((text) => {
        if (!cancelled) setPreviewText(text);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          // The headline is translated; the raw cause sits behind Details, sanitized by describeRemoteError.
          setPreviewError(describeRemoteError(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewSkill, previewMachine, previewRead]);

  const skipLocalRefresh = useEffectEvent(
    () =>
      skills !== null &&
      !localLoading &&
      refreshScope.current !== "all" &&
      refreshScope.current !== "local",
  );
  // Only scope changes and explicit refreshes can start a load.
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads local skills from disk when workspace scope or explicit refresh changes.
  useEffect(() => {
    let cancelled = false;
    const changedScope = localScope.current !== cwd;
    localScope.current = cwd;
    if (!changedScope && skipLocalRefresh()) return;
    if (changedScope) setSkills(cachedLocalSkills(cwd));
    setLocalLoading(true);
    setError(null);
    // This computer's own skills always; with a remote project, without the
    // project folder, which lives on the other machine.
    loadLocalSkills(cwd)
      .then((next) => {
        if (cancelled) return;
        setSkills(next);
        setError(null);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLocalLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, reload]);

  // Each machine loads on its own, so a slow or offline one holds nothing up.
  const machinesKey = machines
    .map((machine) => `${machine.environmentId}\n${machine.cwd}`)
    .join("\0");
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Loads skills per connected remote machine when machinesKey or explicit refresh changes.
  useEffect(() => {
    let cancelled = false;
    for (const machine of machines) {
      const changedScope = machineScopes.current.get(machine.environmentId) !== machine.cwd;
      machineScopes.current.set(machine.environmentId, machine.cwd);
      if (
        !changedScope &&
        machineLists[machine.environmentId]?.skills &&
        !machineLists[machine.environmentId]?.loading &&
        refreshScope.current !== "all" &&
        refreshScope.current !== machine.environmentId
      )
        continue;
      setMachineLists((current) => ({
        ...current,
        [machine.environmentId]: {
          skills: changedScope
            ? cachedMachineSkills(machine.environmentId, machine.cwd)
            : (current[machine.environmentId]?.skills ??
              cachedMachineSkills(machine.environmentId, machine.cwd)),
          truncated: machineSkillsTruncated(machine.environmentId, machine.cwd),
          error: null,
          loading: true,
        },
      }));
      const settle = (value: {
        skills: DiscoveredSkill[] | null;
        truncated: boolean;
        error: string | null;
      }) => {
        if (!cancelled)
          setMachineLists((current) => ({
            ...current,
            [machine.environmentId]: { ...value, loading: false },
          }));
      };
      // Opening reuses the remembered inventory; an explicit reload forces a fresh read.
      const refresh =
        reload > 0 &&
        (refreshScope.current === "all" || refreshScope.current === machine.environmentId);
      listMachineSkills(machine.environmentId, machine.cwd, { refresh })
        .then((skills) =>
          settle({
            skills,
            truncated: machineSkillsTruncated(machine.environmentId, machine.cwd),
            error: null,
          }),
        )
        .catch((err: unknown) => {
          if (!cancelled)
            setMachineLists((current) => ({
              ...current,
              [machine.environmentId]: {
                skills: current[machine.environmentId]?.skills ?? null,
                truncated: current[machine.environmentId]?.truncated,
                error: machineFailure(machine, err),
                loading: false,
              },
            }));
        });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `machines` is keyed by `machinesKey` so a new list of the same machines does not reload.
  }, [machinesKey, reload]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Subscribes to skill change, storage, and app foreground events while mounted.
  useEffect(() => {
    const onChange = (): void => {
      setDisabledPaths(loadDisabledSkillPaths());
      setPolicies((current) => ({ ...current, local: cachedSkillPolicy() }));
    };
    window.addEventListener(SKILLS_CHANGE_EVENT, onChange);
    window.addEventListener("storage", onChange);
    let focusFrame = 0;
    const onFocus = () => {
      if (focusFrame) return;
      focusFrame = requestAnimationFrame(() => {
        focusFrame = 0;
        requestRefresh();
      });
    };
    const stopAppForeground = subscribeAppForeground(onFocus);
    return () => {
      window.removeEventListener(SKILLS_CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onChange);
      stopAppForeground();
      cancelAnimationFrame(focusFrame);
    };
  }, []);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs local and remote skill policy state when machine topology or explicit refresh changes.
  useEffect(() => {
    let cancelled = false;
    const topologyChanged = policyScopes.current !== machinesKey;
    policyScopes.current = machinesKey;
    const settle = (key: string, value: unknown) => {
      const policy = parseSkillPolicy(value);
      if (!cancelled) {
        setPolicies((current) => ({ ...current, [key]: policy }));
        setPolicyErrors((current) => ({ ...current, [key]: "" }));
        if (key === "local") {
          cacheSkillPolicy(policy);
          setDisabledPaths(policy.disabledPaths);
          invalidateSkills();
        }
      }
    };
    if (
      topologyChanged ||
      !policies.local ||
      refreshScope.current === "all" ||
      refreshScope.current === "local"
    )
      void getSkillPolicy("", loadDisabledSkillPaths())
        .then((value) => settle("local", value))
        .catch((error: unknown) => {
          if (!cancelled)
            setPolicyErrors((current) => ({
              ...current,
              local: t("Could not read skill settings. {p0}", {
                p0: presentRemoteError(error, { explicit: true }),
              }),
            }));
        });
    for (const machine of machines) {
      if (
        !topologyChanged &&
        policies[machine.environmentId] &&
        refreshScope.current !== "all" &&
        refreshScope.current !== machine.environmentId
      )
        continue;
      void runMachineCommand(machine.environmentId, "skill_policy_get", {
        cwd: machine.cwd,
        legacyDisabledPaths: loadDisabledSkillPaths(),
      })
        .then((value) => settle(machine.environmentId, value))
        .catch((error: unknown) => {
          if (!cancelled)
            setPolicyErrors((current) => ({
              ...current,
              [machine.environmentId]: machineFailure(machine, error),
            }));
        });
    }
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Machine identity and cwd are represented by machinesKey.
  }, [machinesKey, reload]);

  // This computer first, then each connected machine: the order of presence marks.
  const lists: MachineListState[] = [
    {
      machine: null,
      skills,
      error,
      policyKnown: !!policies.local,
    },
    ...machines.map((machine) => {
      const id = machine.environmentId;
      return {
        machine,
        skills: machineLists[id]?.skills ?? null,
        truncated: machineLists[id]?.truncated ?? false,
        error: machineLists[id]?.error ?? null,
        policyKnown: !!policies[id] && !policyErrors[id],
      };
    }),
  ];
  const isOff = (copy: SkillCopy) => copyOff(copy, policies, disabledPaths, policyErrors);
  const localReach = useSkillReach(remoteProject ? "" : cwd, undefined, policies.local);
  const previewMachineId = previewMachine?.environmentId;
  const previewReach = useSkillReach(
    previewMachine ? previewMachine.cwd : remoteProject ? "" : cwd,
    previewMachineId,
    policies[previewMachineId ?? "local"],
  );
  const entries = mergeSkillLibrary(lists);
  const scopeEntries = skillsInScope(entries, scope, skillGroups);
  const overview = skillOverview(scopeEntries, isOff);
  const [selectedSource, setSource] = useState("");
  const source = overview.sources.includes(selectedSource) ? selectedSource : "";
  const clearFilters = () => {
    setListFilter("all");
    setQuery("");
    setSource("");
  };
  /** Filters belong to the list they were set on, so another list opens complete. */
  const openScope = (next: SkillScope) => {
    if (savePending.current) return;
    setStoredScope(next);
    clearFilters();
    setPreviewSkill(null);
    setBrowsing(false);
    workspace.current?.querySelector("[data-skill-list]")?.scrollTo({ top: 0 });
  };
  // Without other computers there is no "Missing" filter to leave again.
  const statusFilter = listFilter === "missing" && !machines.length ? "all" : listFilter;
  const shownEntries = filterSkillEntries(scopeEntries, query, statusFilter, isOff, lists).filter(
    (entry) => !source || entry.primary.skill.source === source,
  );
  const groups = (["project", "user", "builtin"] as const)
    .map((scope) => ({
      scope,
      entries: shownEntries.filter((entry) => entry.scope === scope),
    }))
    .filter((group) => group.entries.length > 0);
  // One computer's page needs no columns, and a computer whose list never arrived has nothing to compare.
  const columns = lists
    .map((list, index) => ({ list, index }))
    .filter(({ list }) => scope.kind !== "machine" && list.skills !== null);
  const compareMachines = columns.length > 1;
  const libraryLoading = skills === null && !error;
  const onToggle = async (
    skill: DiscoveredSkill,
    enabled: boolean,
    machine: Machine | null,
  ): Promise<void> => {
    if (policyPending.current) return;
    policyPending.current = true;
    setPolicyTarget(JSON.stringify([machine?.environmentId ?? "local", skill.path]));
    try {
      const policy = parseSkillPolicy(
        machine
          ? await runMachineCommand(machine.environmentId, "skill_policy_set", {
              cwd: machine.cwd,
              name: skill.name,
              enabled,
            })
          : await setSkillEnabled("", skill.name, enabled),
      );
      setPolicies((current) => ({
        ...current,
        [machine?.environmentId ?? "local"]: policy,
      }));
      setPolicyErrors((current) => ({
        ...current,
        [machine?.environmentId ?? "local"]: "",
      }));
      setUnsavedPolicy(null);
      if (!machine) {
        cacheSkillPolicy(policy);
        setDisabledPaths(policy.disabledPaths);
        invalidateSkills();
        window.dispatchEvent(new Event(SKILLS_CHANGE_EVENT));
      }
      setActionIssue(null);
    } catch (error) {
      setUnsavedPolicy(machine?.environmentId ?? "local");
      setPolicyErrors((current) => ({
        ...current,
        [machine?.environmentId ?? "local"]: t("Could not save the skill preference. {p0}", {
          p0: presentRemoteError(error, { explicit: true }),
        }),
      }));
    } finally {
      policyPending.current = false;
      setPolicyTarget(null);
    }
  };

  const onReveal = (path: string): void => {
    setActionIssue(null);
    void revealItemInDir(path).catch((err: unknown) => {
      setActionIssue({ message: t("Could not open the folder."), details: errorText(err) });
    });
  };

  const onCopyPath = (path: string): void => {
    setActionIssue(null);
    void copyText(path).catch(() => {
      setActionIssue({ message: t("Could not copy the path to the clipboard.") });
    });
  };

  const onCreate = (name: string, scope: "project" | "user"): void => {
    setBusy(true);
    setCreateError(null);
    void createBlankSkill({ cwd, name, scope })
      .then((path) => {
        onPreview({ path, name, scope, source: "agents", description: "" });
        setDetailTab("document");
        invalidateSkills();
        window.dispatchEvent(new Event(SKILLS_CHANGE_EVENT));
        setCreating(false);
        requestRefresh("local");
      })
      .catch((err: unknown) => {
        setCreateError(errorText(err));
      })
      .finally(() => setBusy(false));
  };

  /** Copies a skill into the personal skills of the other end: `from` and `to`
   * are machines, null being this computer. */
  const onTransfer = async (
    skill: DiscoveredSkill,
    from: Machine | null,
    to: Machine | null,
  ): Promise<void> => {
    if (deletePending.current || transferPending.current || savePending.current) return;
    if (drafts[skill.path] !== undefined) {
      setActionIssue({ message: t("Save or discard the draft before transferring.") });
      return;
    }
    transferPending.current = true;
    const targetName = to?.name ?? t("this computer");
    const move = {
      skill,
      // Listed without the project folder when that lives on another machine.
      sourceCwd: from ? from.cwd : remoteProject ? "" : cwd,
      targetCwd: "",
      ...(to ? { targetMachine: to.environmentId } : {}),
    };
    setActionIssue(null);
    setTransferring(skill.path);
    try {
      try {
        await transferSkill({ ...move, overwrite: false });
      } catch (err) {
        if (!(err instanceof SkillExistsError)) throw err;
        const replace = await confirmInApp({
          title: t("Replace skill?"),
          message: t("A skill named {p0} already exists on {p1}. Its folder will be replaced.", {
            p0: err.skillName,
            p1: targetName,
          }),
          confirmLabel: t("Replace"),
          tone: "danger",
        });
        if (!replace) return;
        await transferSkill({ ...move, overwrite: true });
      }
      requestRefresh(to?.environmentId ?? "local");
    } catch (err) {
      setActionIssue({
        message: t(
          "Copy could not be confirmed for {p0} on {p1}. Check the target before trying again.",
          { p0: skill.name, p1: targetName },
        ),
        details: presentRemoteError(err, { explicit: true }),
      });
      requestRefresh(to?.environmentId ?? "local");
    } finally {
      transferPending.current = false;
      setTransferring(null);
    }
  };

  const onDelete = async (
    skill: DiscoveredSkill,
    machine: Machine | null = null,
  ): Promise<void> => {
    if (deletePending.current) return;
    deletePending.current = true;
    setDeleting(skill.path);
    setActionIssue(null);
    try {
      const confirmed = await confirmInApp({
        title: t("Delete {p0} from {p1}?", {
          p0: skill.name,
          p1: machine?.name ?? t("this computer"),
        }),
        message: t(
          "Its entire folder and supporting files will be permanently deleted. This cannot be undone.\n\n{p0}",
          { p0: skill.path },
        ),
        confirmLabel: t("Delete"),
        tone: "danger",
      });
      if (!confirmed) return;
      await deleteSkill(skill.path, machine?.cwd ?? (remoteProject ? "" : cwd));
      // Read current preferences because a switch may have changed while awaiting confirmation.
      const disabled = loadDisabledSkillPaths();
      try {
        saveDisabledSkillPaths(disabled.filter((path) => path !== skill.path));
      } catch {
        invalidateSkills();
        window.dispatchEvent(new Event(SKILLS_CHANGE_EVENT));
      }
      setPreviewSkill((current) => (current?.path === skill.path ? null : current));
      setActionsMenu((current) => (current?.skill.path === skill.path ? null : current));
      requestRefresh(machine?.environmentId ?? "local");
    } catch (err) {
      setActionIssue({
        message: t("Could not delete {p0}.", { p0: skill.name }),
        details: presentRemoteError(err, { explicit: true }),
      });
    } finally {
      deletePending.current = false;
      setDeleting(null);
    }
  };

  const renderRow = (entry: (typeof shownEntries)[number]) => {
    const { skill, machine } = entry.primary;
    const machineId = machine?.environmentId ?? "local";
    const selected = previewSkill?.path === skill.path;
    const presence = skillPresence(entry.name, lists);
    const off = isOff(entry.primary);
    return (
      <SkillRow
        entry={entry}
        selected={selected}
        modified={drafts[skill.path] !== undefined}
        off={off}
        busy={policyTarget === JSON.stringify([machineId, skill.path])}
        reachWarning={!machine && off === false ? skillReachWarning(localReach, entry.name) : null}
        group={
          <SkillRowGroupPicker
            name={entry.name}
            groups={skillGroups}
            openGroupId={openGroup?.id}
            onNewGroup={() => setGroupEdit({ kind: "create", skillNames: [entry.name] })}
            onError={setGroupError}
          />
        }
        toggle={
          policies[machineId] && off !== null ? (
            <Toggle
              label={t("Enable {p0}", { p0: entry.name })}
              on={!off}
              disabled={policySaving}
              onChange={(enabled) => void onToggle(skill, enabled, machine)}
            />
          ) : null
        }
        cells={
          compareMachines
            ? columns.map(({ list, index }) => ({
                machine: list.machine,
                name: list.machine?.name ?? t("This computer"),
                state: presence[index],
                off:
                  presence[index] === "present"
                    ? isOff({ machine: list.machine, skill: copyOn(list, skill) ?? skill })
                    : undefined,
              }))
            : null
        }
        previewId={previewId}
        previewOpen={previewOpen}
        disabled={saving}
        actionsOpen={actionsMenu?.skill.path === skill.path}
        nameRef={registerPreviewButton(`name:${skill.path}`)}
        onOpen={() => onPreview(skill, machine)}
        onActions={(anchor) => setActionsMenu({ skill, machine, anchor })}
        copy={{
          transferable: canTransferSkill(skill),
          blocked:
            drafts[skill.path] !== undefined
              ? t("Save or discard the draft before transferring.")
              : null,
          loading: transferring === skill.path,
          disabled: transferring !== null || deleting !== null || saving,
          onCopy: (target) => {
            setActionsMenu(null);
            void onTransfer(skill, machine, target);
          },
        }}
      />
    );
  };

  const machineAlerts = lists.flatMap((list) => {
    const id = list.machine?.environmentId ?? "local";
    const unread = list.machine || skills !== null ? list.error : null;
    // A computer that cannot be read is news for the whole library and for its own page, not for
    // every group; a switch that was not saved shows wherever it was used.
    const inView =
      !list.machine || scope.kind === "all" || (scope.kind === "machine" && scope.id === id);
    if (!inView && unsavedPolicy !== id) return [];
    const failure = unsavedPolicy === id ? policyErrors[id] : (unread ?? policyErrors[id]);
    if (!failure && list.machine && list.truncated && list.skills)
      return [
        <InlineMessage key={`${id}:truncated`} tone="warning">
          {t("{p0} has more skills than can be listed. Some are not shown.", {
            p0: list.machine.name,
          })}
        </InlineMessage>,
      ];
    if (!failure) return [];
    return [
      <InlineError
        key={id}
        details={failure}
        action={{ label: t("Retry"), onClick: () => requestRefresh(id) }}
      />,
    ];
  });
  const actionFeedback = actionIssue ? (
    <div {...surfaceAttributes({ frame: "pane", edge: "block-start" }, styles.feedback)}>
      <InlineError
        details={actionIssue.details}
        secondaryAction={{ label: t("Dismiss"), onClick: clearFeedback }}
      >
        {actionIssue.message}
      </InlineError>
    </div>
  ) : null;
  const machineCount = (id: string) =>
    skillsInScope(entries, { kind: "machine", id }, skillGroups).length;
  const scopeTitle =
    openGroup?.name ??
    (scope.kind === "ungrouped"
      ? t("Ungrouped")
      : scope.kind === "machine"
        ? (machines.find((machine) => machine.environmentId === scope.id)?.name ??
          t("This computer"))
        : t("All skills"));
  const changeGroup = (change: () => void) => {
    try {
      change();
      setGroupError(null);
    } catch (cause) {
      setGroupError(errorText(cause));
    }
  };
  const shownCopy: SkillCopy | null = previewSkill
    ? { skill: previewSkill, machine: previewMachine }
    : null;
  const shownOn = previewMachine?.environmentId ?? "local";
  const showMachines = machines.length > 0 && detailTab === "machines";
  const shownList = lists.find((list) => (list.machine?.environmentId ?? "local") === shownOn);
  return (
    <Text
      as="div"
      size="inherit"
      tone="primary"
      ref={workspace}
      data-skills-workspace=""
      data-browsing={browsing || undefined}
      {...surfaceAttributes({ variant: "canvas" }, styles.page)}
    >
      {showRecommended ? (
        <RecommendedSkills
          cwd={cwd}
          machines={machines}
          installed={installedNames(lists)}
          onInstalled={() => requestRefresh()}
          onClose={() => setShowRecommended(false)}
        />
      ) : null}
      {creating ? (
        <CreateSkillDialog
          cwd={cwd}
          error={createError}
          busy={busy}
          onCancel={() => {
            setCreating(false);
            setCreateError(null);
          }}
          onCreate={onCreate}
        />
      ) : null}
      {header}
      <SkillLibraryNav
        scope={scope}
        onSelect={openScope}
        total={skills === null ? null : entries.length}
        ungrouped={
          skills === null ? null : skillsInScope(entries, { kind: "ungrouped" }, skillGroups).length
        }
        groups={skillGroups.map((group) => ({
          ...group,
          count:
            skills === null
              ? null
              : skillsInScope(entries, { kind: "group", id: group.id }, skillGroups).length,
        }))}
        machines={
          machines.length
            ? lists.map((list) => {
                const id = list.machine?.environmentId ?? "local";
                return {
                  id,
                  name: list.machine?.name ?? t("This computer"),
                  count: list.skills === null ? null : machineCount(id),
                  failed: !!(list.error || policyErrors[id]),
                };
              })
            : []
        }
        onNewGroup={() => setGroupEdit({ kind: "create", skillNames: [] })}
        grouping={
          <AutoGroupDialog
            cwd={cwd}
            skills={entries.map((entry) => ({
              name: entry.name,
              description: entry.primary.skill.description,
            }))}
          />
        }
      />
      <section className={styles.library} aria-label={t("Skills")}>
        <SkillLibraryHeader
          title={scopeTitle}
          group={openGroup}
          missing={openGroup ? missingGroupMembers(openGroup.skillNames, lists) : []}
          onRemoveMissing={() => {
            if (openGroup)
              changeGroup(() =>
                setSkillGroupMembers(
                  openGroup.id,
                  [],
                  missingGroupMembers(openGroup.skillNames, lists),
                ),
              );
          }}
          onEditMembers={() => setChoosingMembers(true)}
          onEditGroup={setGroupEdit}
          onBrowse={() => setBrowsing(true)}
          onNewSkill={() => setCreating(true)}
          onDiscover={() => setShowRecommended(true)}
          onFolders={() => setAdvancedOpen(true)}
          onStartCost={() => setStartCostOpen(true)}
          busy={busy}
          searchRef={filterInput}
          query={query}
          onQuery={setQuery}
          filter={statusFilter}
          onFilter={setListFilter}
          counts={
            skills === null
              ? null
              : { all: scopeEntries.length, enabled: overview.enabled, off: overview.off }
          }
          showMissing={machines.length > 0}
          sources={overview.sources}
          source={source}
          onSource={setSource}
        />
        {groupError ? (
          <div className={styles.feedback}>
            <ErrorNotice
              variant="banner"
              title={t("Could not change the skill group.")}
              detail={groupError}
              onDismiss={() => setGroupError(null)}
            />
          </div>
        ) : null}
        {machineAlerts.length ? (
          <div className="grid flex-none gap-1 px-4 pt-1 pb-2">{machineAlerts}</div>
        ) : null}
        {/* An open preview may cover the list, so it shows the outcome itself. */}
        {previewOpen ? null : actionFeedback}
        <SkillList
          cwd={cwd}
          groups={groups}
          machineNames={
            compareMachines ? columns.map(({ list }) => list.machine?.name ?? t("This PC")) : []
          }
          renderRow={renderRow}
          loading={localLoading}
        >
          {libraryLoading ? (
            <SkeletonList
              rows={6}
              lines={1}
              trailing="switch"
              density="compact"
              seed={1}
              label={t("Loading skills…")}
            />
          ) : null}
          {skills === null && error ? (
            <CollectionFooter error={error} onRetry={() => requestRefresh("local")} />
          ) : null}
          {!libraryLoading &&
            shownEntries.length === 0 &&
            (scopeEntries.length ? (
              <EmptyState
                context="list"
                kind="filtered"
                icon={null}
                description={t("No matching skills")}
                onReset={clearFilters}
                resetLabel={t("Clear filters")}
              />
            ) : openGroup ? (
              <EmptyState
                context="list"
                icon={null}
                description={t("No skills in this group yet.")}
                action={{ label: t("Choose skills"), onClick: () => setChoosingMembers(true) }}
              />
            ) : scope.kind === "ungrouped" ? (
              <EmptyState size="inline" description={t("Every skill is in a group.")} />
            ) : scope.kind === "all" && skills !== null ? (
              <EmptyState
                size="inline"
                description={t("No skills yet. New skill creates a starter SKILL.md.")}
              />
            ) : null)}
        </SkillList>
      </section>
      {advancedOpen ? (
        <SkillAdvancedDialog
          cwd={remoteProject ? "" : cwd}
          onClose={() => setAdvancedOpen(false)}
        />
      ) : null}
      {startCostOpen ? (
        <SkillStartCostDialog
          localCwd={remoteProject ? "" : cwd}
          projectMachine={projectMachine}
          machines={machines}
          onClose={() => setStartCostOpen(false)}
        />
      ) : null}
      {choosingMembers && openGroup ? (
        <SkillGroupEditor
          group={openGroup}
          groups={skillGroups}
          entries={entries}
          onClose={() => setChoosingMembers(false)}
        />
      ) : null}
      {previewSkill && shownCopy ? (
        <div className={styles.workspace}>
          <SkillInspector
            previewId={previewId}
            previewSkill={previewSkill}
            previewMachine={previewMachine}
            cwd={cwd}
            closePreview={closePreview}
            policyTarget={policyTarget}
            policyKnown={!!shownList?.policyKnown}
            policyInMachines={
              showMachines &&
              !!shownList &&
              copyOn(shownList, previewSkill)?.path === previewSkill.path
            }
            off={isOff(shownCopy)}
            reach={previewReach}
            policySaving={policySaving}
            onToggle={(enabled) => void onToggle(previewSkill, enabled, previewMachine)}
            saving={saving}
            onClose={() => {
              if (!savePending.current) setPreviewSkill(null);
            }}
            hasMachines={machines.length > 0}
            detailTab={detailTab}
            setDetailTab={setDetailTab}
            showMachines={showMachines}
            machinesPanel={
              <SkillMachinesPanel
                shown={shownCopy}
                lists={lists}
                isOff={isOff}
                policyTarget={policyTarget}
                busy={transferring !== null || deleting !== null || saving}
                transferBlocked={
                  drafts[previewSkill.path] !== undefined
                    ? t("Save or discard the draft before transferring.")
                    : null
                }
                onToggle={(copy, enabled) => void onToggle(copy.skill, enabled, copy.machine)}
                onView={(copy) => onPreview(copy.skill, copy.machine)}
                onCopy={(to) => void onTransfer(previewSkill, previewMachine, to)}
              />
            }
            editingSource={editingSource}
            editable={editable}
            split={split}
            setEditing={setEditing}
            setSplit={setSplit}
            previewMode={previewMode}
            setPreviewMode={setPreviewMode}
            draft={draft}
            dirty={dirty}
            hasDraft={drafts[previewSkill.path] !== undefined}
            savedDocument={savedDocument}
            previewText={previewText}
            previewError={previewError}
            renderEditor={({ value, viewRef, label, onChange, onSave }) => (
              <NoteMarkdownEditor
                value={value}
                viewRef={viewRef}
                minHeight={320}
                label={label}
                onChange={onChange}
                onSave={onSave}
              />
            )}
            renderSource={(text) => <MarkdownSource text={text} />}
            onRetry={() => setPreviewRead((value) => value + 1)}
            onSave={onSave}
            onChange={(text) => {
              setDraftBases((current) => ({
                ...current,
                [previewSkill.path]:
                  drafts[previewSkill.path] === undefined
                    ? (previewText ?? "")
                    : (current[previewSkill.path] ?? previewText ?? ""),
              }));
              setDrafts((current) => ({
                ...current,
                [previewSkill.path]: text,
              }));
            }}
            onDiscard={() => {
              setDraftBases((current) => {
                const next = { ...current };
                delete next[previewSkill.path];
                return next;
              });
              setDrafts((current) => {
                const next = { ...current };
                delete next[previewSkill.path];
                return next;
              });
            }}
          />
          {actionFeedback}
        </div>
      ) : null}
      {groupEdit ? (
        <SkillGroupDialogs
          edit={groupEdit}
          onClose={() => setGroupEdit(null)}
          // A group started from a row already holds that skill; the list stays in view.
          onCreated={(group) => {
            if (groupEdit.kind !== "create" || groupEdit.skillNames.length) return;
            openScope({ kind: "group", id: group.id });
            setChoosingMembers(true);
          }}
          skillNames={new Set(entries.map((entry) => entry.name))}
        />
      ) : null}
      {actionsMenu ? (
        <SkillActionsMenu
          target={actionsMenu}
          onRemoveFromGroup={
            openGroup
              ? (name) => changeGroup(() => removeSkillFromGroup(openGroup.id, name))
              : undefined
          }
          deleteBlocked={deleting !== null || transferring !== null || saving}
          onClose={() => setActionsMenu(null)}
          onCopyPath={onCopyPath}
          onReveal={onReveal}
          onDelete={onDelete}
        />
      ) : null}
    </Text>
  );
}
