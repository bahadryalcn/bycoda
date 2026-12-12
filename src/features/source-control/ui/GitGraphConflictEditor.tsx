import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useReloadOnReconnect } from "../../connections/public/useReloadOnReconnect";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { Button } from "../../../shared/ui/Button";
import { PaneHeader } from "../../../shared/ui/PaneHeader";
import { TextareaField } from "../../../shared/ui/TextareaField";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  gitConflictStages,
  gitResolveConflict,
  gitStageFile,
  readTextFile,
  writeTextFile,
  type GitConflictStages,
} from "../../../platform/tauri/fs";
import { t, useLocale } from "../../../shared/i18n/git";
import { hasConflictMarkers, resolveConflictMarkers } from "../model/conflictMarkers";
import { buildUnifiedFile } from "../model/unifiedDiff";
import { UnifiedDiffView } from "./UnifiedDiffView";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { GitFeedback } from "./GitFeedback";
import type { GraphRun } from "./GitGraphBranches";
import { ConflictLayout, conflictSourcesFromMarkers } from "./ConflictLayout";
import { MergeConflictEditor } from "./MergeConflictEditor";
import { restoreMixedLineEndings } from "../../files/public/editorDoc";

export function GitGraphConflictEditor({
  cwd,
  path,
  relative,
  disabled,
  run,
  onDirty,
  onResolved,
}: {
  cwd: string;
  path: string;
  relative: string;
  disabled: boolean;
  run: GraphRun;
  onDirty: (dirty: boolean) => void;
  onResolved: () => void;
}) {
  useLocale();
  const [loaded, setLoaded] = useState<{
    stages: GitConflictStages;
    disk: string | null;
    oursLabel: string;
    theirsLabel: string;
  } | null>(null);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const [operation, setOperation] = useState<"ours" | "theirs" | "save" | null>(null);
  const pending = useRef(false);
  const expectedDisk = useRef<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    setError(null);
    void gitConflictStages(cwd, relative)
      .then(async (stages) => {
        // Never read binary/oversized data into the editable output.
        const disk =
          stages.binary || stages.tooLarge
            ? null
            : await readTextFile(path).catch((error) => {
                if (stages.ours === null || stages.theirs === null) return null;
                throw error;
              });
        if (!cancelled) {
          expectedDisk.current = disk;
          const sources = conflictSourcesFromMarkers(disk ?? "");
          setLoaded({
            stages,
            disk,
            oursLabel: sources.ours.label,
            theirsLabel: sources.theirs.label,
          });
          setDraft(disk ?? "");
        }
      })
      .catch((error) => {
        if (!cancelled) setError(presentRemoteError(error, { explicit: true }));
      });
    return () => {
      cancelled = true;
    };
  }, [cwd, path, relative, retry]);
  // A failed first load reruns once the machine's link is back.
  useReloadOnReconnect(cwd, () => setRetry((value) => value + 1), { active: error !== null });
  const dirty = loaded !== null && loaded.disk !== null && draft !== loaded.disk;
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
  const models = useMemo(() => {
    if (!loaded || loaded.disk !== null) return [];
    const { stages } = loaded;
    const unified =
      stages.binary || stages.tooLarge
        ? null
        : buildUnifiedFile(stages.ours ?? "", stages.theirs ?? "");
    return [
      {
        id: relative,
        path,
        label: t("Current → incoming"),
        binary: stages.binary,
        tooLarge: stages.tooLarge,
        additions: unified?.additions ?? 0,
        deletions: unified?.deletions ?? 0,
        blocks: unified?.blocks ?? [],
      },
    ];
  }, [loaded, path, relative]);
  const runConflict = async (
    name: "ours" | "theirs" | "save",
    label: string,
    action: () => Promise<unknown>,
  ) => {
    if (disabled || pending.current) return false;
    pending.current = true;
    setOperation(name);
    try {
      return await run(label, action);
    } finally {
      pending.current = false;
      setOperation(null);
    }
  };
  const take = (side: "ours" | "theirs") => {
    if (!loaded || disabled || pending.current) return;
    const value = loaded.stages[side];
    if (loaded.disk === null || value === null) {
      void runConflict(side, t("Resolving conflict…"), async () => {
        await gitResolveConflict(cwd, relative, side);
        onResolved();
      });
    } else setDraft(value);
  };
  const save = async () => {
    if (!loaded || loaded.disk === null || hasConflictMarkers(draft)) return;
    const success = await runConflict("save", t("Saving conflict resolution…"), async () => {
      if ((await readTextFile(path)) !== loaded.disk)
        throw new Error(t("The file changed on disk. Reopen it before saving your resolution."));
      const serialized = restoreMixedLineEndings(draft, loaded.disk);
      await writeTextFile(path, serialized);
      // Keep the editor aligned with disk even if staging subsequently fails.
      setLoaded({ ...loaded, disk: serialized });
      setDraft(serialized);
      await gitStageFile(cwd, relative);
    });
    if (success) {
      onDirty(false);
      onResolved();
    }
  };
  if (error)
    return (
      <GitFeedback
        title={t("Conflict versions unavailable")}
        detail={error}
        onRetry={() => setRetry((value) => value + 1)}
      />
    );
  if (!loaded)
    return <Skeleton label={t("Loading conflict versions")} lines={5} className="px-3 py-2" />;
  if (loaded.disk !== null && hasConflictMarkers(loaded.disk))
    return (
      <MergeConflictEditor
        key={`${cwd}:${path}:${retry}`}
        cwd={cwd}
        path={path}
        value={loaded.disk}
        base={loaded.stages.base}
        active
        disabled={disabled}
        onDirtyChange={onDirty}
        canSave={() => !disabled}
        onResolved={onResolved}
        onSave={async (text) => {
          if ((await readTextFile(path)) !== expectedDisk.current)
            throw new Error(
              t("The file changed on disk. Reopen it before saving your resolution."),
            );
          const serialized = restoreMixedLineEndings(text, expectedDisk.current ?? loaded.disk!);
          await writeTextFile(path, serialized);
          expectedDisk.current = serialized;
        }}
      />
    );
  const editable = loaded.disk !== null;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PaneHeader
        as="header"
        titleAs="div"
        className="conflict-file-header"
        title={
          <OverflowTooltip label={relative}>
            <span className="text-(--ui-tone-warning-fg)">{relative}</span>
          </OverflowTooltip>
        }
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              motion="none"
              type="button"
              loading={operation === "ours"}
              disabled={operation !== "ours" && (disabled || operation !== null)}
              disabledReason={
                operation !== "ours" && (disabled || operation !== null)
                  ? t("Wait for the current operation to finish")
                  : undefined
              }
              onClick={() => take("ours")}
            >
              {t("Use current")}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              motion="none"
              type="button"
              loading={operation === "theirs"}
              disabled={operation !== "theirs" && (disabled || operation !== null)}
              disabledReason={
                operation !== "theirs" && (disabled || operation !== null)
                  ? t("Wait for the current operation to finish")
                  : undefined
              }
              onClick={() => take("theirs")}
            >
              {t("Use incoming")}
            </Button>
            {editable && hasConflictMarkers(draft) ? (
              <Button
                variant="ghost"
                size="sm"
                motion="none"
                type="button"
                disabled={disabled || operation !== null}
                disabledReason={
                  disabled || operation !== null
                    ? t("Wait for the current operation to finish")
                    : undefined
                }
                onClick={() => setDraft(resolveConflictMarkers(draft, "both"))}
              >
                {t("Use both")}
              </Button>
            ) : null}
          </>
        }
      />
      {editable ? (
        <ConflictLayout
          cwd={cwd}
          path={path}
          dirty={dirty}
          resultActions={
            <Button
              variant="primary"
              size="sm"
              motion="none"
              type="button"
              loading={operation === "save"}
              disabled={
                (operation !== "save" && (disabled || operation !== null)) ||
                hasConflictMarkers(draft)
              }
              disabledReason={
                hasConflictMarkers(draft)
                  ? t("Resolve every conflict marker before staging")
                  : operation !== "save" && (disabled || operation !== null)
                    ? t("Wait for the current operation to finish")
                    : undefined
              }
              onClick={() => void save()}
              className="shrink-0"
            >
              {t("Save and stage")}
            </Button>
          }
          ours={{
            text: loaded.stages.ours,
            label: loaded.oursLabel,
            origin: t("Git index · stage 2"),
          }}
          theirs={{
            text: loaded.stages.theirs,
            label: loaded.theirsLabel,
            origin: t("Git index · stage 3"),
          }}
        >
          <div className="flex min-h-0 flex-1 flex-col">
            {hasConflictMarkers(draft) ? (
              <InlineMessage tone="warning" live="off" inset="row">
                {t("Resolve every conflict marker before staging")}
              </InlineMessage>
            ) : null}
            <TextareaField
              id="graph-conflict-output"
              label={t("Resolved output")}
              hideLabel
              appearance="bare"
              fill
              monospace
              value={draft}
              disabled={disabled || operation !== null}
              spellCheck={false}
              onChange={(e) => setDraft(e.target.value)}
              className="conflict-result-textarea"
            />
          </div>
        </ConflictLayout>
      ) : (
        <>
          <div className="flex min-h-0 flex-1 flex-col">
            <UnifiedDiffView files={models} />
          </div>
          <EmptyState
            size="inline"
            inset="row"
            description={t("Choose a whole-file version to resolve this conflict")}
          />
        </>
      )}
    </div>
  );
}
