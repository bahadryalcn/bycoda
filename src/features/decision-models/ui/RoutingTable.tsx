import "./decisionModels.css";
import {
  useRetainedTransaction,
  retainedTransactionValue,
} from "../../model-routing/public/settings";
import { useId } from "react";
import { routingChangedTasks, routingChanges } from "../model/presentation";
import { Row, SettingsSaveBar, type PendingChange } from "../../../shared/ui/settings";
import { Badge } from "../../../shared/ui/Badge";
import { StatusText } from "../../../shared/ui/StatusText";
import { TextField } from "../../../shared/ui/TextField";
import { InlineAction } from "../../../shared/ui/ActionHost";
import {
  MonitorSmartphone,
  CursorMagicSelection,
  Globe,
  Gauge,
  MessageSquare,
  Shield,
  Inbox,
  CircleHelp,
  RotateCcw,
  Plus,
  Minus,
} from "../../../shared/ui/icons";
import { Text } from "../../../shared/ui/Text";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { useState } from "react";
import { DECISION_TASK_TYPES } from "../../../shared/model/host-contracts/decision-models";
import { formatNumber, t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { SourceOrderPicker } from "./SourceOrderPicker";
import {
  mergeRoutingDraft,
  parseThreshold,
  pruneRemovedSourcesFromDraft,
  resetRoute,
} from "../model/routingEditor";
import type { DecisionRouting, DecisionSource, DecisionTaskType } from "../model/decisionTypes";
import {
  DEFAULT_ROUTE_THRESHOLD,
  setRouteSources,
  setRouteThreshold,
  taskTypeLabel,
} from "../model/decisionView";
import { ErrorNotice } from "./ErrorNotice";
/**
 * Per task type: the sources in fallback order and the confidence threshold. Edits stay in a draft
 * until Save; an invalid threshold blocks saving and is named on its field.
 */
export function RoutingTable({
  hostId,
  routing,
  sources,
  busy,
  onSave,
}: {
  hostId?: string;
  routing: DecisionRouting;
  sources: DecisionSource[] | null;
  busy: boolean;
  onSave: (routing: DecisionRouting) => Promise<unknown>;
}) {
  const instanceId = useId();
  const identity = hostId ?? instanceId;
  const [retainedPending, setRetainedPending] = useRetainedTransaction(
    `decision:${identity}:routing:pending`,
    false,
  );
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useRetainedTransaction<DecisionRouting>(
    `decision:${identity}:routing:draft`,
    routing,
  );
  const [thresholdText, setThresholdText] = useRetainedTransaction<
    Partial<Record<DecisionTaskType, string>>
  >(`decision:${identity}:routing:text`, {});
  const [saveError, setSaveError] = useRetainedTransaction<unknown>(
    `decision:${identity}:routing:error`,
    null,
  );
  const [saved, setSaved] = useRetainedTransaction(`decision:${identity}:routing:saved`, false);
  const [draftSource, setDraftSource] = useRetainedTransaction(
    `decision:${identity}:routing:baseline`,
    routing,
  );
  const [observed, setObserved] = useRetainedTransaction(
    `decision:${identity}:routing:observed`,
    routing,
  );
  const [observedSourceIds, setObservedSourceIds] = useRetainedTransaction<string[] | null>(
    `decision:${identity}:routing:sources`,
    sources ? sources.map((source) => source.id) : null,
  );
  const currentSourceIds = sources ? sources.map((source) => source.id) : null;
  const removedSourceIds =
    observedSourceIds && currentSourceIds
      ? observedSourceIds.filter((id) => !currentSourceIds.includes(id))
      : [];
  const sourcesChanged =
    currentSourceIds !== null &&
    (observedSourceIds === null ||
      observedSourceIds.length !== currentSourceIds.length ||
      observedSourceIds.some((id, index) => id !== currentSourceIds[index]));
  const routingChanged = routingChanges(observed, routing) > 0;
  if ((routingChanged || sourcesChanged) && !retainedPending) {
    let nextDraft = draft;
    if (routingChanged) {
      setObserved(routing);
      setDraftSource(routing);
      nextDraft = mergeRoutingDraft(draftSource, nextDraft, routing);
    }
    if (sourcesChanged) {
      setObservedSourceIds(currentSourceIds);
      if (removedSourceIds.length > 0) {
        nextDraft = pruneRemovedSourcesFromDraft(nextDraft, new Set(removedSourceIds));
      }
    }
    if (routingChanged || removedSourceIds.length > 0) {
      setThresholdText((current) => {
        let changed = false;
        const next = { ...current };
        for (const task of DECISION_TASK_TYPES) {
          if (current[task] === undefined) continue;
          const emptyRoute = !nextDraft[task]?.sourceIds.length;
          const matchesBaseline =
            routingChanged &&
            parseThreshold(current[task]) ===
              (draftSource[task]?.threshold ?? DEFAULT_ROUTE_THRESHOLD);
          if (emptyRoute || matchesBaseline) {
            delete next[task];
            changed = true;
          }
        }
        return changed ? next : current;
      });
    }
    if (nextDraft !== draft) setDraft(nextDraft);
  }
  const invalid = DECISION_TASK_TYPES.some(
    (task) => thresholdText[task] !== undefined && parseThreshold(thresholdText[task]) === null,
  );
  const changedTasks = routingChangedTasks(draft, draftSource);
  const dirty = changedTasks.length > 0 || invalid;
  const pendingChanges: PendingChange[] = changedTasks.map((task) => ({
    id: task,
    label: taskTypeLabel(task),
    detail: draft[task]?.sourceIds.length ? undefined : t("Automatic"),
    revert: () => {
      setDraft((current) => ({ ...current, [task]: draftSource[task] }));
      setThresholdText((current) => {
        const next = { ...current };
        delete next[task];
        return next;
      });
      setSaved(false);
    },
  }));
  // An invalid threshold blocks Save but is not a change yet; the count still names it.
  if (!pendingChanges.length && invalid)
    pendingChanges.push({ id: "threshold", label: t("Confidence threshold") });
  const taskIcons = {
    screen_state: MonitorSmartphone,
    element_choice: CursorMagicSelection,
    audience_classify: Globe,
    interest_score: Gauge,
    sentiment: MessageSquare,
    optout: Shield,
    inbox_priority: Inbox,
    generic: CircleHelp,
  };
  const changeSources = (task: DecisionTaskType, sourceIds: readonly string[]) => {
    setSaved(false);
    setDraft((current) => ({ ...current, [task]: setRouteSources(current[task], sourceIds) }));
    if (sourceIds.length === 0) {
      setThresholdText((current) => {
        if (current[task] === undefined) return current;
        const next = { ...current };
        delete next[task];
        return next;
      });
    }
  };
  const changeThreshold = (task: DecisionTaskType, text: string) => {
    setSaved(false);
    setThresholdText((current) => ({ ...current, [task]: text }));
    const value = parseThreshold(text);
    if (value !== null) {
      setDraft((current) => ({ ...current, [task]: setRouteThreshold(current[task], value) }));
    }
  };
  /** True only once the Host acknowledged exactly the draft that was sent. */
  const save = (): Promise<boolean> => {
    if (
      invalid ||
      !dirty ||
      busy ||
      retainedTransactionValue<boolean>(`decision:${identity}:routing:pending`)
    )
      return Promise.resolve(false);
    setRetainedPending(true);
    setSaveError(null);
    return onSave(draft).then(
      (result) => {
        const acknowledged =
          typeof result === "object" && result !== null && "routing" in result
            ? (result as { routing: DecisionRouting }).routing
            : draft;
        // An edit made while the Host was saving stays in the draft and is not acknowledged;
        // only the baseline moves to what the Host now holds.
        const edited =
          retainedTransactionValue<DecisionRouting>(`decision:${identity}:routing:draft`) !== draft;
        setDraftSource(acknowledged);
        if (!edited) {
          setDraft(acknowledged);
          setThresholdText({});
        }
        setSaved(!edited);
        setRetainedPending(false);
        return !edited;
      },
      (error: unknown) => {
        setSaveError(error);
        setRetainedPending(false);
        return false;
      },
    );
  };
  return (
    <>
      <Row
        label={
          // With a custom route, the automatic order only covers the other tasks.
          DECISION_TASK_TYPES.some((task) => draft[task]?.sourceIds.length)
            ? t("Other tasks: local models first")
            : t("Automatic: local models first")
        }
      >
        {saved && !dirty && saveError === null ? (
          <StatusText tone="done">{t("Saved")}</StatusText>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? t("Done") : t("Customize")}
        </Button>
      </Row>
      <div className="decision-routing-list">
        {[...DECISION_TASK_TYPES]
          .sort(
            (a, b) =>
              Number(Boolean(draft[b]?.sourceIds.length)) -
              Number(Boolean(draft[a]?.sourceIds.length)),
          )
          .filter((task) => expanded || draft[task]?.sourceIds.length)
          .map((task) => {
            const route = draft[task];
            const Icon = taskIcons[task];
            const text =
              thresholdText[task] ??
              formatNumber(route?.threshold ?? DEFAULT_ROUTE_THRESHOLD, {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2,
              });
            const thresholdInvalid =
              thresholdText[task] !== undefined && parseThreshold(text) === null;
            const orderedNames = (route?.sourceIds ?? []).map(
              (id) =>
                (sources ?? []).find((source) => source.id === id)?.name ?? t("Unavailable source"),
            );
            return (
              <div key={task} className="decision-routing-row">
                <div className="decision-routing-task">
                  <Icon className="icon-md" aria-hidden="true" />
                  <Text size="secondary" weight="medium">
                    {taskTypeLabel(task)}
                  </Text>
                </div>
                {expanded ? (
                  <>
                    <div className="min-w-0 self-end">
                      <SourceOrderPicker
                        label={taskTypeLabel(task)}
                        value={route?.sourceIds ?? []}
                        sources={sources ?? []}
                        disabled={busy || retainedPending || sources === null}
                        onChange={(next) => changeSources(task, next)}
                      />
                    </div>
                    {route?.sourceIds.length ? (
                      <div className="flex min-w-0 items-end gap-1">
                        <TextField
                          label={t("Minimum confidence")}
                          fieldSize="sm"
                          inputMode="decimal"
                          value={text}
                          disabled={busy || retainedPending}
                          error={thresholdInvalid ? t("Enter a number from 0 to 1.") : undefined}
                          onChange={(event) => changeThreshold(task, event.target.value)}
                          onBlur={() => {
                            const value = parseThreshold(text);
                            if (value !== null)
                              setThresholdText((current) => ({
                                ...current,
                                [task]: formatNumber(value, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                }),
                              }));
                          }}
                          endAdornment={
                            <span className="flex items-center">
                              <InlineAction
                                reveal="always"
                                label={t("Decrease value")}
                                disabled={busy || (parseThreshold(text) ?? 0) <= 0}
                                disabledReason={t("The value is already at its minimum.")}
                                onClick={() =>
                                  changeThreshold(
                                    task,
                                    formatNumber(
                                      Math.max(
                                        0,
                                        Math.round(((parseThreshold(text) ?? 0) - 0.01) * 100) /
                                          100,
                                      ),
                                      { minimumFractionDigits: 2, maximumFractionDigits: 2 },
                                    ),
                                  )
                                }
                              >
                                <Minus />
                              </InlineAction>
                              <InlineAction
                                reveal="always"
                                label={t("Increase value")}
                                disabled={busy || (parseThreshold(text) ?? 1) >= 1}
                                disabledReason={t("The value is already at its maximum.")}
                                onClick={() =>
                                  changeThreshold(
                                    task,
                                    formatNumber(
                                      Math.min(
                                        1,
                                        Math.round(((parseThreshold(text) ?? 0) + 0.01) * 100) /
                                          100,
                                      ),
                                      { minimumFractionDigits: 2, maximumFractionDigits: 2 },
                                    ),
                                  )
                                }
                              >
                                <Plus />
                              </InlineAction>
                            </span>
                          }
                        />
                        <Button
                          variant="ghost"
                          size="sm"
                          iconOnly
                          label={t("Reset to automatic")}
                          disabled={busy || retainedPending}
                          disabledReason={t("Wait for the current save to finish.")}
                          onClick={() => {
                            setDraft((current) => resetRoute(current, task));
                            setThresholdText((current) => {
                              const next = { ...current };
                              delete next[task];
                              return next;
                            });
                            setSaved(false);
                          }}
                        >
                          <RotateCcw />
                        </Button>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="flex min-w-0 flex-wrap items-center gap-1">
                      {orderedNames.map((name, index) => (
                        <Badge key={index} size="xs" truncate>
                          {formatNumber(index + 1)} {name}
                        </Badge>
                      ))}
                    </div>
                    <div className="flex items-center justify-end gap-2">
                      <Text size="caption">
                        {t("Minimum confidence")}{" "}
                        {formatNumber(route?.threshold ?? DEFAULT_ROUTE_THRESHOLD, {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })}
                      </Text>
                    </div>
                  </>
                )}
              </div>
            );
          })}
      </div>
      {saveError !== null ? (
        <div {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "px-4 py-2.5")}>
          <ErrorNotice title={t("Could not save the routing.")} error={saveError} />
        </div>
      ) : null}
      {dirty || retainedPending ? (
        <SettingsSaveBar
          id={`decision-routing:${identity}`}
          title={t("Task routing")}
          changes={pendingChanges}
          pending={busy || retainedPending}
          saved={false}
          canSave={!invalid}
          saveLabel={t("Save routing")}
          onDiscard={() => {
            setDraft(draftSource);
            setThresholdText({});
            setSaveError(null);
            setSaved(false);
          }}
          onSave={save}
        />
      ) : null}
    </>
  );
}
