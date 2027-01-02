import { useRef, useState } from "react";
import { useT } from "../../../shared/i18n";
import { InlineError } from "../../../shared/ui/InlineError";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";
import { presentRemoteError } from "../../connections/public/remoteFailure";
import type { SprintBoardController } from "../model/sprintClient";
import "./sprints.css";

/** Assign an existing epic to an open sprint, move it between sprints, or clear its sprint. */
export function SprintEpicControl({
  board,
  environmentId,
  epicId,
  disabled = false,
  onSaved,
}: {
  board: SprintBoardController;
  environmentId: string;
  epicId: string;
  disabled?: boolean;
  onSaved?: (sprintId: string | null) => void;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pending = useRef(false);
  const currentContext = board.contexts.find(
    (entry) => entry.environmentId === environmentId && entry.epicId === epicId,
  );
  const currentSprintId = currentContext?.sprintId ?? null;
  const currentSprint = currentSprintId
    ? board.sprints.find((sprint) => sprint.id === currentSprintId)
    : undefined;
  const eligible = board.sprints.filter(
    (sprint) =>
      (sprint.state === "planned" || sprint.state === "active") &&
      sprint.projects.some((project) => project.environmentId === environmentId),
  );
  if (!board.supported || (!eligible.length && !currentSprintId)) return null;
  const options = [
    { value: "", label: t("No sprint") },
    ...(currentSprint && !eligible.includes(currentSprint)
      ? [{ value: currentSprint.id, label: currentSprint.name, disabled: true }]
      : []),
    ...eligible.map((sprint) => ({ value: sprint.id, label: sprint.name })),
  ];
  const change = async (value: string) => {
    if (pending.current || disabled) return;
    const nextSprintId = value || null;
    if (nextSprintId === currentSprintId) return;
    pending.current = true;
    setBusy(true);
    setError(null);
    try {
      await board.setEpicContext(environmentId, epicId, nextSprintId);
      onSaved?.(nextSprintId);
    } catch (reason) {
      setError(presentRemoteError(reason, { explicit: true }));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <div className="sprint-form">
      <SearchableSelect
        label={t("Sprint")}
        value={currentSprintId ?? ""}
        options={options}
        onChange={(value) => void change(value)}
        disabled={busy || disabled || !board.supported}
      />
      {error ? <InlineError details={error} /> : null}
    </div>
  );
}
