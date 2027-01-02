import { useQueryClient } from "@tanstack/react-query";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { workflowDialogClass } from "../public/WorkflowPrompt";
import { Modal } from "../../../shared/ui/Modal";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import { Pencil, Trash2 } from "../../../shared/ui/icons";
import type { TaskProjectScope } from "../model/taskBoardScope";
import { HostModelSource } from "../../connections/public/HostModelSource";
import { t, useLocale } from "../../../shared/i18n";
import { projectKey } from "../../../shared/lib/paths";
import { type FormEvent, useId, useState } from "react";
import {
  backgroundMachineFor,
  HOST_AUTOMATIONS_QUERY_KEY,
  invalidateHostAutomationReads,
} from "../../automations/public/hostMachines";
import type { RemoteMachine } from "../../connections";
import { isProjectLockedIn, type LockSnapshot } from "../../group-lock/public/lockState";
import { looksLikeProject, type RecentProject } from "../../projects/public/recents";
import {
  defaultSessionChoice,
  firstEnabledHarness,
  modelsFor,
  preferredModelId,
} from "../../sessions/public/models";
import {
  type BoardSteward,
  deleteSteward,
  draftFromSteward,
  newStewardDraft,
  runStewardNow,
  saveSteward,
  setStewardEnabled,
  type StewardDraft,
  stewardProjectName,
} from "../model/stewardClient";
import { isConfigurationConflict } from "../model/configurationConflict";
import type { TaskBoardOperations } from "./useTaskBoardOperations";
import { machineName } from "./TaskFormFields";
import { StewardForm } from "./TaskStewardForm";
import { StewardSummary, matchesSteward, type StewardFilter } from "./StewardSummary";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { StewardRow } from "./TaskStewardRow";
import "./task-ops.css";
import { presentRemoteError } from "../../connections/public/remoteFailure";

/** The stewards on the Automations tab: one row per project with its schedule and
 * last run, and the form that adds or edits one. */
function StewardsPanel({
  stewards,
  existingProjectKeys,
  draft,
  recents,
  machine,
  target,
  saving,
  error,
  acting,
  now,
  onEdit,
  onChange,
  onCancel,
  onSubmit,
  onToggle,
  onRunNow,
  onDelete,
  onBrowseSuggestions,
}: {
  stewards: readonly BoardSteward[];
  existingProjectKeys: ReadonlySet<string>;
  draft: StewardDraft | null;
  recents: RecentProject[];
  /** The machine that would run the draft's steward, when it is connected. */
  machine?: string;
  target?: RemoteMachine;
  saving: boolean;
  /** Why the last save of the open draft failed. */
  error: string | null;
  acting: string | null;
  now: number;
  onEdit: (steward: BoardSteward) => void;
  onChange: (draft: StewardDraft) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent, draft: StewardDraft) => void;
  onToggle: (steward: BoardSteward) => void;
  onRunNow: (steward: BoardSteward) => void;
  onDelete: (steward: BoardSteward) => void;
  onBrowseSuggestions: (steward: BoardSteward) => void;
}) {
  useLocale();
  const listId = useId();
  const [filter, setFilter] = useState<StewardFilter>("all");
  const filtered = stewards.filter((row) => matchesSteward(row, filter));
  const [expanded, setExpanded] = useState(true);
  const [menu, setMenu] = useState<{ key: string; anchor: HTMLButtonElement } | null>(null);
  const menuSteward = menu
    ? filtered.find((steward) => `${steward.machineId}:${steward.id}` === menu.key)
    : undefined;
  const menuBusy = !menuSteward || menuSteward.stale || acting != null;
  return (
    <>
      {draft ? (
        <Modal
          key={draft.id ?? "new"}
          padding="none"
          size="lg"
          className={workflowDialogClass}
          fitViewport={false}
          title={draft.id ? t("Edit steward") : t("New steward")}
          scroll="none"
          closeDisabled={saving}
          onClose={onCancel}
        >
          <StewardForm
            draft={draft}
            recents={recents}
            existingProjectKeys={existingProjectKeys}
            machine={machine}
            target={target}
            saving={saving}
            error={error}
            onChange={onChange}
            onCancel={onCancel}
            onSubmit={onSubmit}
          />
        </Modal>
      ) : null}
      {stewards.length ? (
        <section
          aria-label={t("Stewards")}
          data-collapsed={!expanded || undefined}
          {...surfaceAttributes({ frame: "pane", edge: "block-end" }, "task-ops-panel max-h-[45%]")}
        >
          <SectionLabel
            count={stewards.length}
            collapsible
            expanded={expanded}
            controls={listId}
            onExpandedChange={(open) => {
              setExpanded(open);
              setMenu(null);
            }}
          >
            {t("Stewards")}
          </SectionLabel>
          <div id={listId} hidden={!expanded}>
            <StewardSummary
              stewards={stewards}
              filter={filter}
              onFilter={(value) => {
                setFilter(value);
                setMenu(null);
              }}
            />
            {!filtered.length ? (
              <EmptyState size="inline" description={t("No results match the filters.")} />
            ) : null}
            <ul
              aria-label={t("Steward list")}
              {...surfaceAttributes({ dividers: "pane" }, "task-ops-frame")}
            >
              {filtered.map((steward) => {
                const key = `${steward.machineId}:${steward.id}`;
                return (
                  <li key={key}>
                    <StewardRow
                      steward={steward}
                      acting={acting}
                      now={now}
                      menuOpen={menu?.key === key}
                      onToggle={onToggle}
                      onRunNow={onRunNow}
                      onBrowseSuggestions={onBrowseSuggestions}
                      onOpenMenu={(target, anchor) =>
                        setMenu({ key: `${target.machineId}:${target.id}`, anchor })
                      }
                    />
                  </li>
                );
              })}
            </ul>
          </div>
          {menu && menuSteward ? (
            <DropdownMenu
              anchor={menu.anchor}
              label={t("More actions")}
              items={[
                {
                  kind: "item",
                  id: "edit",
                  label: t("Edit"),
                  disabled: menuBusy,
                  icon: <Pencil className="icon-xs" />,
                },
                {
                  kind: "item",
                  id: "delete",
                  label: t("Delete"),
                  danger: true,
                  disabled: menuBusy,
                  icon: <Trash2 className="icon-xs" />,
                },
              ]}
              onClose={() => setMenu(null)}
              onPick={(id) => {
                if (menuBusy) return;
                if (id === "edit") onEdit(menuSteward);
                else if (id === "delete") onDelete(menuSteward);
              }}
            />
          ) : null}
        </section>
      ) : null}
    </>
  );
}

type StewardScope = {
  cwd?: string;
  recents: RecentProject[];
  lock: LockSnapshot;
  selectedProject?: TaskProjectScope;
};

/** Steward drafts and actions. The stewards themselves are the board query's;
 * this keeps the open panel and the form being edited, and puts every
 * host-confirmed steward back into that query. */
export function useTaskStewards({
  ops,
  scope,
  stored,
  capable,
  putSteward,
  removeSteward,
}: {
  ops: TaskBoardOperations;
  scope: StewardScope;
  stored: BoardSteward[];
  capable: RemoteMachine[];
  putSteward: (saved: BoardSteward) => void;
  removeSteward: (removed: BoardSteward) => void;
}) {
  const queryClient = useQueryClient();
  const { saving, setSaving, setError, refresh, act, confirm } = ops;
  const { cwd, recents, lock, selectedProject } = scope;
  const [draft, setDraft] = useState<StewardDraft | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const stewards = stored.filter((steward) => !isProjectLockedIn(lock, steward.cwd));
  const existingProjectKeys = new Set(stored.map((steward) => projectKey(steward.cwd)));

  const invalidateAutomations = (machineId?: string) => {
    if (machineId) invalidateHostAutomationReads(machineId);
    void queryClient.invalidateQueries({ queryKey: HOST_AUTOMATIONS_QUERY_KEY });
  };

  const begin = () => {
    const candidates = [
      selectedProject?.cwd,
      cwd && looksLikeProject(cwd) ? cwd : undefined,
      ...recents
        .filter((entry) => looksLikeProject(entry.path) && !isProjectLockedIn(lock, entry.path))
        .map((entry) => entry.path),
    ].filter((entry): entry is string => Boolean(entry));
    const project =
      candidates.find((entry) => !existingProjectKeys.has(projectKey(entry))) ??
      candidates[0] ??
      "~";
    const preferred = defaultSessionChoice(project);
    const harness = firstEnabledHarness(project, preferred.harness);
    const model =
      (preferred.harness === harness ? preferred.model : undefined) ??
      modelsFor(harness)[0]?.id ??
      preferredModelId(harness);
    setError(null);
    setSaveError(null);
    setDirty(false);
    setDraft(newStewardDraft(project, harness, model));
  };

  const save = async (event: FormEvent, resolvedDraft = draft) => {
    event.preventDefault();
    if (saving || !resolvedDraft) return;
    setSaving(true);
    setSaveError(null);
    try {
      const saved = await saveSteward(capable, resolvedDraft);
      putSteward(saved);
      setDraft(null);
      setDirty(false);
      setError(null);
      void refresh();
      invalidateAutomations(saved.machineId);
    } catch (reason: unknown) {
      const message = presentRemoteError(reason, { explicit: true });
      setSaveError(message);
      // The draft stays open with its edits; the board shows what the other client saved.
      if (isConfigurationConflict(reason)) void refresh();
    } finally {
      setSaving(false);
    }
  };

  const actOn = (steward: BoardSteward, action: () => Promise<BoardSteward>) =>
    act({ id: `steward:${steward.machineId}:${steward.id}` }, action, (saved) => {
      putSteward(saved);
      invalidateAutomations(saved.machineId);
    });

  const remove = async (steward: BoardSteward) => {
    if (
      !(await confirm({
        title: t("Delete steward"),
        message: t("Delete the steward for {p0}? Its suggestions stay on the board.", {
          p0: stewardProjectName(steward),
        }),
        confirmLabel: t("Delete"),
      }))
    )
      return;
    void act(
      { id: `steward:${steward.machineId}:${steward.id}` },
      () => deleteSteward(steward),
      () => {
        removeSteward(steward);
        invalidateAutomations(steward.machineId);
      },
    );
  };

  return {
    stewards,
    existingProjectKeys,
    draft,
    saveError,
    begin,
    save,
    actOn,
    remove,
    startEditing: (steward: BoardSteward) => {
      if (saving) return;
      setError(null);
      setSaveError(null);
      setDirty(false);
      setDraft(draftFromSteward(steward));
    },
    change: (next: StewardDraft) => {
      if (!saving) {
        setDirty(true);
        setDraft(next);
      }
    },
    cancel: () => {
      if (saving) return;
      if (dirty) {
        void confirm({
          title: t("Discard changes"),
          message: t("Discard your unsaved changes to this steward?"),
          confirmLabel: t("Discard"),
        }).then(
          (discard) => {
            if (!discard) return;
            setSaveError(null);
            setDirty(false);
            setDraft(null);
          },
          () => undefined,
        );
        return;
      }
      setSaveError(null);
      setDirty(false);
      setDraft(null);
    },
  };
}

export type TaskStewardsController = ReturnType<typeof useTaskStewards>;

/** The stewards panel, with the model options of the host the draft would use. */
export function StewardsSection({
  stewards,
  capable,
  recents,
  saving,
  acting,
  now,
  onBrowseSuggestions,
}: {
  stewards: TaskStewardsController;
  capable: RemoteMachine[];
  recents: RecentProject[];
  saving: boolean;
  acting: string | null;
  now: number;
  onBrowseSuggestions: (steward: BoardSteward) => void;
}) {
  if (capable.length === 0) return null;
  const draft = stewards.draft;
  return (
    <HostModelSource
      machine={draft ? backgroundMachineFor(capable, draft.cwd) : undefined}
      cwd={draft?.cwd ?? "~"}
      model={draft?.model ?? ""}
      values={draft?.modelSettings ?? {}}
    >
      <StewardsPanel
        stewards={stewards.stewards}
        existingProjectKeys={stewards.existingProjectKeys}
        draft={draft}
        target={draft ? backgroundMachineFor(capable, draft.cwd) : undefined}
        recents={recents}
        machine={draft ? machineName(capable, draft.cwd) : undefined}
        saving={saving}
        error={stewards.saveError}
        acting={acting}
        now={now}
        onEdit={stewards.startEditing}
        onChange={stewards.change}
        onCancel={stewards.cancel}
        onSubmit={stewards.save}
        onToggle={(steward) =>
          void stewards.actOn(steward, () => setStewardEnabled(steward, !steward.enabled))
        }
        onRunNow={(steward) => void stewards.actOn(steward, () => runStewardNow(steward))}
        onDelete={stewards.remove}
        onBrowseSuggestions={onBrowseSuggestions}
      />
    </HostModelSource>
  );
}
