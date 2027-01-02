import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { DropdownMenu } from "../../../shared/ui/DropdownMenu";
import { ArrowLeft, MoreHorizontal, Plus } from "../../../shared/ui/icons";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import {
  sprintProjectKey,
  type HostSprint,
  type SprintProjectRef,
  type SprintReport,
} from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import { dateNumber, dateValue } from "../model/sprintDates";
import { SprintCatalog } from "./SprintCatalog";
import { SprintCompletion } from "./SprintCompletion";
import { sprintDateRange } from "./sprintDateRange";
import { SprintEditor } from "./SprintEditor";
import { SprintGoalDescription } from "./SprintGoalDescription";
import { SprintHostBar, sprintServerChoice } from "./SprintHostBar";
import { SprintReports } from "./SprintReports";
import { SprintStatusBadge } from "./SprintStatusBadge";
import type { WorkMachineIssueInput } from "../public/WorkConnectionNotice";
import "./sprints.css";
import { presentRemoteError } from "../../connections/public/remoteFailure";

export { dateValue as sprintDateValue, dateNumber as sprintDateNumber };
export { SprintGoalDescription };

/**
 * The sprint list, and the page of one selected sprint: header with its one primary action,
 * dates and goal, then the report. Starting, completing, archiving and editing stay here.
 */
export function SprintManagement({
  board,
  projects,
  selectedId,
  onSelect,
  projectKey,
  environmentId,
  unavailableMachines,
}: {
  board: SprintBoardController;
  projects: readonly SprintProjectRef[];
  selectedId: string;
  onSelect: (id: string, sprint?: HostSprint) => void;
  projectKey?: string;
  environmentId?: string;
  unavailableMachines?: readonly WorkMachineIssueInput[];
}) {
  const t = useT();
  const [editing, setEditing] = useState<HostSprint | "new" | null>(null);
  const [createServer, setCreateServer] = useState<string | null>(null);
  const [completing, setCompleting] = useState<{ report: SprintReport; version: number } | null>(
    null,
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ anchor: HTMLButtonElement; includeEdit: boolean } | null>(
    null,
  );
  const [actionError, setActionError] = useState<{ sprintId: string; message: string } | null>(
    null,
  );
  const pending = useRef(false);
  const error = actionError?.sprintId === selectedId ? actionError.message : null;
  const accessible = new Set(projects.map(sprintProjectKey));
  const rows = board.sprints.filter(
    (sprint) =>
      sprint.projects.some((project) => accessible.has(sprintProjectKey(project))) &&
      (!projectKey || sprint.projects.some((project) => sprintProjectKey(project) === projectKey)),
  );
  const selected = rows.find((sprint) => sprint.id === selectedId);
  const fullyAccessible = (sprint: HostSprint) =>
    !sprint.partial &&
    sprint.projects.every((project) => accessible.has(sprintProjectKey(project)));
  const act = async (id: string, operation: () => Promise<unknown>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(id);
    setActionError(null);
    try {
      await operation();
    } catch (reason) {
      setActionError({
        sprintId: selectedId,
        message: presentRemoteError(reason, { explicit: true }),
      });
    } finally {
      pending.current = false;
      setBusy(null);
    }
  };
  const canNew = board.supported && projects.length > 0;
  const lifecycleBlock = selected ? board.lifecycleIssue(selected) : null;
  const server = sprintServerChoice(board, t("Selected Host is unavailable"), t("This computer"));
  const editorServer = server.show
    ? {
        ...server,
        value: createServer ?? server.value,
        onChange: setCreateServer,
      }
    : undefined;
  const manage = selected && fullyAccessible(selected);
  const canEdit = manage && (selected?.state === "planned" || selected?.state === "active");
  const canArchive = manage && (selected?.state === "completed" || selected?.state === "planned");
  const liveEditing =
    editing && editing !== "new"
      ? board.sprints.find((sprint) => sprint.id === editing.id)
      : undefined;
  const editConflict =
    editing && editing !== "new"
      ? !liveEditing
        ? { message: t("This sprint is no longer available."), locked: true }
        : liveEditing.state === "completed" || liveEditing.state === "archived"
          ? {
              message: t("This sprint was completed or archived while you were editing."),
              locked: true,
            }
          : liveEditing.revision !== editing.revision
            ? {
                message: t("This sprint changed since you opened it."),
                onReload: () => setEditing(liveEditing),
              }
            : undefined
      : undefined;
  const liveCompleting = completing
    ? board.sprints.find((sprint) => sprint.id === completing.report.sprint.id)
    : undefined;
  const completeConflict = completing
    ? !liveCompleting
      ? { message: t("This sprint is no longer available."), locked: true }
      : liveCompleting.state !== "active"
        ? { message: t("This sprint is no longer active."), locked: true }
        : liveCompleting.revision !== completing.report.sprint.revision
          ? { message: t("This sprint changed since you opened it.") }
          : undefined
    : undefined;
  const dates = selected ? sprintDateRange(selected, t) : "";
  const projectNames = selected?.projects
    .filter((project) => accessible.has(sprintProjectKey(project)))
    .map((project) => project.name)
    .filter(Boolean)
    .join(", ");
  const moreActions = (includeEdit: boolean) =>
    !includeEdit && !canArchive ? (
      <Button
        variant="ghost"
        iconOnly
        label={t("New sprint")}
        aria-haspopup="dialog"
        disabled={!!busy || !canNew}
        disabledReason={
          busy
            ? t("Wait for the current operation to finish")
            : !board.supported
              ? t("Selected Host is unavailable")
              : !canNew
                ? t("Choose a project first.")
                : undefined
        }
        onClick={() => setEditing("new")}
      >
        <Plus className="icon-sm" />
      </Button>
    ) : (
      <Button
        variant="ghost"
        iconOnly
        label={t("More actions")}
        aria-haspopup="menu"
        aria-expanded={menu?.includeEdit === includeEdit}
        disabled={!!busy}
        onClick={(event) => setMenu({ anchor: event.currentTarget, includeEdit })}
      >
        <MoreHorizontal aria-hidden className="icon-sm" />
      </Button>
    );
  const menuItems = selected
    ? [
        ...(canEdit && menu?.includeEdit
          ? [{ kind: "item" as const, id: "edit", label: t("Edit sprint") }]
          : []),
        ...(canArchive
          ? [{ kind: "item" as const, id: "archive", label: t("Archive sprint") }]
          : []),
        { kind: "item" as const, id: "new", label: t("New sprint"), disabled: !canNew },
      ]
    : [];
  return (
    <Text
      as="section"
      size="secondary"
      tone="primary"
      leading="inherit"
      {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "sprint-management")}
      data-selected={selected ? "" : undefined}
      aria-label={t("Sprints")}
    >
      {selected ? (
        <PaneHeader
          leading={
            <Button
              variant="ghost"
              iconOnly
              label={t("All sprints")}
              disabled={!!busy}
              onClick={() => onSelect("")}
            >
              <ArrowLeft aria-hidden className="icon-sm" strokeWidth={1.5} />
            </Button>
          }
          title={selected.name}
          primaryAction={
            manage && selected.state === "planned" ? (
              <Button
                variant="primary"
                loading={busy === "start"}
                disabled={!!busy || !!lifecycleBlock}
                disabledReason={lifecycleBlock ?? undefined}
                onClick={() => void act("start", () => board.command(selected, "start"))}
              >
                {t("Start sprint")}
              </Button>
            ) : manage && selected.state === "active" ? (
              <Button
                variant="primary"
                loading={busy === "complete"}
                disabled={!!busy || !!lifecycleBlock}
                disabledReason={lifecycleBlock ?? undefined}
                onClick={() =>
                  void act("complete", async () =>
                    setCompleting({ report: await board.report(selected.id), version: 0 }),
                  )
                }
              >
                {t("Complete sprint")}
              </Button>
            ) : undefined
          }
          actions={
            <>
              {canEdit ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={!!busy}
                  onClick={() => setEditing(selected)}
                >
                  {t("Edit sprint")}
                </Button>
              ) : null}
              {moreActions(false)}
            </>
          }
          overflow={canEdit ? moreActions(true) : undefined}
        />
      ) : null}
      <div className="sprint-management-body">
        <SprintHostBar board={board} error={error || (selected ? board.error : null)} />
        {selected ? (
          <DescriptionList size="sm" columns={dates || projectNames ? 2 : 1}>
            <DescriptionItem term={t("Status")}>
              <SprintStatusBadge state={selected.state} />
            </DescriptionItem>
            {dates ? <DescriptionItem term={t("Date range")}>{dates}</DescriptionItem> : null}
            {projectNames ? (
              <DescriptionItem term={t("Projects")} truncate>
                {projectNames}
              </DescriptionItem>
            ) : null}
          </DescriptionList>
        ) : null}
        {selected?.goal ? <SprintGoalDescription goal={selected.goal} /> : null}
        {selected && !fullyAccessible(selected) ? (
          <Text as="p" size="inherit" tone="secondary">
            {t(
              "Only accessible projects are shown. Unlock all sprint projects to manage this sprint.",
            )}
          </Text>
        ) : null}

        {selected && board.supported ? (
          <Disclosure
            key={selected.id}
            defaultOpen={selected.state === "active"}
            summary={t("Report")}
          >
            <SprintReports
              embedded
              board={board}
              sprintId={selected.id}
              projectKey={projectKey}
              environmentId={environmentId}
            />
          </Disclosure>
        ) : null}
        {!selected ? (
          <SprintCatalog
            create={{
              onClick: () => setEditing("new"),
              disabled: !canNew || !!busy,
              disabledReason: busy
                ? t("Wait for the current operation to finish")
                : board.supported
                  ? t("Add a project before creating a sprint.")
                  : t("Selected Host is unavailable"),
            }}
            board={board}
            projects={projects}
            projectKey={projectKey}
            environmentId={environmentId}
            unavailableMachines={unavailableMachines}
            onSelect={onSelect}
          />
        ) : null}
      </div>
      {menu && selected && (menu.includeEdit ? canEdit : canArchive) ? (
        <DropdownMenu
          anchor={menu.anchor}
          label={t("More actions")}
          items={menuItems}
          onClose={() => setMenu(null)}
          onPick={(id) => {
            if (id === "edit") setEditing(selected);
            else if (id === "new") setEditing("new");
            else if (id === "archive")
              void act("archive", () => board.command(selected, "archive"));
          }}
        />
      ) : null}
      {editing ? (
        <SprintEditor
          key={editing === "new" ? "new" : `${editing.id}:${editing.revision}`}
          sprint={editing === "new" ? undefined : editing}
          projects={projects}
          defaultProjectKey={projectKey}
          machines={board.machines}
          server={editorServer}
          conflict={editConflict}
          onClose={() => {
            setEditing(null);
            setCreateServer(null);
          }}
          onSave={async (fields) => {
            const saved =
              editing === "new"
                ? await board.create(fields, createServer ?? undefined)
                : await board.update(editing, {
                    ...fields,
                    goal: fields.goal ?? null,
                    startsAt: fields.startsAt ?? null,
                    endsAt: fields.endsAt ?? null,
                  });
            setEditing(null);
            setCreateServer(null);
            onSelect(saved.id, saved);
          }}
        />
      ) : null}
      {completing ? (
        <SprintCompletion
          key={`${completing.report.sprint.id}:${completing.report.sprint.revision}:${completing.version}`}
          board={board}
          report={completing.report}
          conflict={completeConflict}
          onReload={async () => {
            await board.refresh(false);
            const fresh = await board.report(completing.report.sprint.id);
            setCompleting((current) =>
              current ? { report: fresh, version: current.version + 1 } : null,
            );
          }}
          onClose={() => setCompleting(null)}
          onComplete={async (options) => {
            await board.command(completing.report.sprint, "complete", options);
            setCompleting(null);
          }}
        />
      ) : null}
    </Text>
  );
}
