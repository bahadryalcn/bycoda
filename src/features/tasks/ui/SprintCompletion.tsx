import { Text } from "../../../shared/ui/Text";
import { useId, useRef, useState } from "react";
import { InlineError } from "../../../shared/ui/InlineError";
import { useT } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Checkbox } from "../../../shared/ui/Checkbox";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { SectionLabel } from "../../../shared/ui/SectionLabel";
import {
  defaultRolloverTarget,
  sprintProjectKey,
  sprintTaskKey,
  type SprintReport,
} from "../model/hostSprints";
import type { SprintBoardController } from "../model/sprintClient";
import "./sprints.css";
import { presentRemoteError } from "../../connections/public/remoteFailure";

export type SprintCompletionConflict = {
  message: string;
  locked?: boolean;
};

/** Completing a sprint: freeze the report and optionally roll unfinished tasks over. */
export function SprintCompletion({
  board,
  report,
  conflict,
  onReload,
  onClose,
  onComplete,
}: {
  board: SprintBoardController;
  report: SprintReport;
  conflict?: SprintCompletionConflict;
  onReload?: () => Promise<void>;
  onClose: () => void;
  onComplete: (options: {
    rollover?: { taskKeys: string[]; targetSprintId: string | null };
  }) => Promise<void>;
}) {
  const t = useT();
  const unfinished = report.tasks.filter((task) => task.status !== "done" && !task.deleted);
  // Unfinished work moves on by default, to the same place the Host would choose.
  const [selected, setSelected] = useState(() => unfinished.map(sprintTaskKey));
  const [target, setTarget] = useState(
    () => defaultRolloverTarget(board.sprints, report.sprint.id, unfinished) ?? "backlog",
  );
  const [busy, setBusy] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const reloadPending = useRef(false);
  const formId = useId();
  const locked = Boolean(conflict?.locked);
  const reload = () => {
    if (!onReload || reloadPending.current || pending.current) return;
    reloadPending.current = true;
    setReloading(true);
    setError(null);
    void onReload()
      .catch((reason) => setError(presentRemoteError(reason, { explicit: true })))
      .finally(() => {
        reloadPending.current = false;
        setReloading(false);
      });
  };
  const targets = board.sprints.filter(
    (sprint) =>
      sprint.id !== report.sprint.id &&
      (sprint.state === "planned" || sprint.state === "active") &&
      unfinished
        .filter((task) => selected.includes(sprintTaskKey(task)))
        .every((task) =>
          sprint.projects.some((project) => sprintProjectKey(project) === sprintProjectKey(task)),
        ),
  );
  // A chosen sprint that stops accepting the selected tasks falls back to the
  // backlog; the choice itself stays, so it applies again if it becomes valid.
  const effectiveTarget =
    target !== "backlog" && !targets.some((sprint) => sprint.id === target) ? "backlog" : target;
  return (
    <Modal
      title={t("Complete sprint")}
      onClose={() => {
        if (!busy) onClose();
      }}
      fitViewport
      footer={
        <ModalActions>
          <Button
            type="button"
            variant="ghost"
            disabled={busy || reloading}
            disabledReason={t("Wait for the current operation to finish")}
            onClick={onClose}
          >
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            variant="primary"
            form={formId}
            loading={busy}
            disabled={reloading || locked}
            disabledReason={
              locked ? conflict?.message : t("Wait for the current operation to finish")
            }
          >
            {t("Complete sprint")}
          </Button>
        </ModalActions>
      }
    >
      <form
        id={formId}
        className="sprint-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (pending.current || reloadPending.current || locked) return;
          pending.current = true;
          setBusy(true);
          setError(null);
          try {
            // An explicit empty selection keeps the work; an omitted one would move it.
            await onComplete(
              unfinished.length
                ? {
                    rollover: {
                      taskKeys: selected,
                      targetSprintId:
                        !selected.length || effectiveTarget === "backlog" ? null : effectiveTarget,
                    },
                  }
                : {},
            );
          } catch (reason) {
            setError(presentRemoteError(reason, { explicit: true }));
          } finally {
            pending.current = false;
            setBusy(false);
          }
        }}
      >
        {unfinished.length ? (
          <section className="sprint-form-section">
            <SectionLabel
              count={unfinished.length}
              actions={
                <InfoPopover>
                  {t(
                    "The sprint report will be frozen. Select unfinished tasks to move; other tasks keep their sprint history.",
                  )}
                </InfoPopover>
              }
            >
              {t("Unfinished tasks")}
            </SectionLabel>
            <ul className="sprint-complete-tasks">
              {unfinished.map((task) => {
                const key = sprintTaskKey(task);
                return (
                  <li key={key}>
                    <Checkbox
                      label={task.title}
                      checked={selected.includes(key)}
                      onChange={(event) =>
                        setSelected((value) =>
                          event.currentTarget.checked
                            ? [...value, key]
                            : value.filter((item) => item !== key),
                        )
                      }
                      disabled={busy}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        ) : (
          <Text as="p" size="inherit" tone="secondary">
            {t("The sprint report will be frozen.")}
          </Text>
        )}
        {selected.length ? (
          <SearchableSelect
            label={t("Move selected tasks to")}
            value={effectiveTarget}
            onChange={setTarget}
            options={[
              { value: "backlog", label: t("Backlog") },
              ...targets.map((sprint) => ({ value: sprint.id, label: sprint.name })),
            ]}
            disabled={busy}
          />
        ) : null}
        {conflict ? (
          <InlineError
            details={conflict.message}
            action={
              onReload && !locked
                ? { label: t("Reload latest"), pending: reloading, onClick: reload }
                : undefined
            }
          />
        ) : null}
        {error ? (
          <InlineError
            details={error}
            action={
              onReload && !locked
                ? { label: t("Reload latest"), pending: reloading, onClick: reload }
                : undefined
            }
          />
        ) : null}
      </form>
    </Modal>
  );
}
