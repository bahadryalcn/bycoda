import { presentRemoteError } from "../../connections/public/remoteFailure";
import { useReloadOnReconnect } from "../../connections/public/useReloadOnReconnect";
import { FailureState } from "../../../shared/ui/FailureState";
import { useConnectionErrorShownCentrally } from "../../../shared/ui/connectionErrorGate";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { InlineMessage } from "../../../shared/ui/InlineError";
import { Select } from "../../../shared/ui/Select";
import { t, useT } from "../../../shared/i18n/git";
import { useEffect, useMemo, useState } from "react";
import { gitConflictStages, type GitConflictStages } from "../../../platform/tauri/fs";
import { Skeleton } from "../../../shared/ui/Skeleton";
import {
  comparisonsFor,
  missingSideNotes,
  type CompareId,
  type Comparison,
} from "../model/conflictCompare";
import { conflictKindInfo } from "../model/conflictSection";
import { buildUnifiedFile } from "../model/unifiedDiff";
import { GitConflictImages } from "./GitConflictImages";
import { GitGraphDialog } from "./GitGraphDialog";
import { UnifiedDiffView, type UnifiedDiffFileModel } from "./UnifiedDiffView";

type Props = {
  cwd: string;
  relative: string;
  onClose: () => void;
};

type Load =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; stages: GitConflictStages };

/**
 * A read-only look at a conflicted file's three versions, current (stage 2),
 * incoming (stage 3) and the common base (stage 1), as diffs between pairs.
 * Resolving happens in the editor or from the row; nothing here writes.
 */
export function GitConflictCompare({ cwd, relative, onClose }: Props) {
  const translate = useT();
  const [load, setLoad] = useState<Load>({ status: "loading" });
  const shownCentrally = useConnectionErrorShownCentrally(
    load.status === "error" ? load.message : undefined,
  );
  const [pair, setPair] = useState<CompareId>("sides");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoad({ status: "loading" });
    gitConflictStages(cwd, relative).then(
      (stages) => {
        if (!cancelled) setLoad({ status: "ready", stages });
      },
      (error: unknown) => {
        if (!cancelled) {
          setLoad({ status: "error", message: presentRemoteError(error, { explicit: true }) });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cwd, relative, retry]);
  // A failed first load reruns once the machine's link is back.
  useReloadOnReconnect(cwd, () => setRetry((value) => value + 1), {
    active: load.status === "error",
  });

  const comparisons = useMemo(
    // Translated labels follow the Git interface language.
    () => (load.status === "ready" ? comparisonsFor(load.stages, translate) : null),
    [load, translate],
  );
  const selected = comparisons?.find((entry) => entry.id === pair);
  const compareOption = (entry: Comparison) => ({
    value: entry.id,
    label: entry.label,
    disabled: !!entry.unavailable,
    disabledReason: entry.unavailable,
  });
  const model = useMemo<UnifiedDiffFileModel[]>(() => {
    if (load.status !== "ready" || !selected) return [];
    const { stages } = load;
    const unified =
      stages.binary || stages.tooLarge || selected.unavailable
        ? null
        : buildUnifiedFile(selected.original, selected.current);
    return [
      {
        id: `${relative}:${selected.id}`,
        path: stages.path,
        label: `${relative} · ${selected.label}`,
        binary: stages.binary,
        tooLarge: stages.tooLarge,
        emptyMessage: selected.unavailable
          ? selected.unavailable
          : unified && unified.additions === 0 && unified.deletions === 0
            ? t("These two versions are identical")
            : undefined,
        additions: unified?.additions ?? 0,
        deletions: unified?.deletions ?? 0,
        blocks: unified?.blocks ?? [],
      },
    ];
  }, [load, relative, selected]);

  const notes = load.status === "ready" ? missingSideNotes(load.stages) : [];
  const title = `${t("Compare {p0}", { p0: relative })}${
    load.status === "ready" ? ` · ${conflictKindInfo(load.stages.kind).label}` : ""
  }`;

  return (
    <GitGraphDialog
      title={title}
      onClose={onClose}
      toolbar={
        // The three pairs are fixed; they appear once the versions have loaded.
        <Select
          hideLabel
          fieldSize="sm"
          label={t("Versions to compare")}
          value={comparisons ? pair : ""}
          placeholder={load.status === "error" ? t("Unavailable") : t("Loading…")}
          disabled={load.status !== "ready"}
          onValueChange={(value) => setPair(value as CompareId)}
          options={comparisons?.map(compareOption) ?? []}
        />
      }
    >
      {load.status === "loading" ? (
        <div className="min-h-0 flex-1">
          <Skeleton label={t("Loading conflict versions")} lines={5} className="px-3 py-2" />
        </div>
      ) : load.status === "error" ? (
        shownCentrally ? null : (
          <div className="flex min-h-0 flex-1 flex-col">
            <FailureState
              context="panel"
              illustration="load-failed"
              title={t("Couldn’t load the versions")}
              error={load.message}
              onRetry={() => setRetry((value) => value + 1)}
            />
          </div>
        )
      ) : (
        <>
          {notes.length > 0 ? (
            <InlineMessage
              tone="info"
              live="polite"
              text={{ size: "caption" }}
              {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0 px-4 py-1.5")}
            >
              {notes.join(" ")}
            </InlineMessage>
          ) : null}
          <div className="flex min-h-0 flex-1 flex-col">
            {load.stages.images && selected && !selected.unavailable ? (
              <GitConflictImages stages={load.stages} sides={selected.sides} />
            ) : (
              <UnifiedDiffView files={model} initialExpansion="all" />
            )}
          </div>
        </>
      )}
    </GitGraphDialog>
  );
}
