import { MetaLine } from "../../../shared/ui/MetaLine";
import { errorText } from "../../../shared/lib/errors";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { Text } from "../../../shared/ui/Text";
import { Button } from "../../../shared/ui/Button";
import { useT } from "../../../shared/i18n";
import { useEffect, useRef, useState } from "react";
import { gitDiffIndex } from "../../../platform/tauri/fs";
import { basename } from "../../../platform/tauri/fs";
import { Popover, popupListClassName, type PopoverAnchor } from "../../../shared/ui/Popover";
import {
  readMachineAvailability,
  useMachineReasons,
} from "../../connections/public/machineAvailability";
import { parseRemotePath } from "../../connections/public/remoteProjects";
import { applyProjectDiffStats } from "../../source-control/public/useProjectDiffStats";
import { summarizeGroupGit } from "../model/groupGit";

type Detail =
  | { state: "loading" }
  | { state: "offline" }
  | { state: "error"; message: string }
  | {
      state: "ready";
      branch: string | null;
      files: number;
      ahead: number;
      behind: number;
      hasUpstream: boolean;
    };

/** One project's detail; `null` when `isCancelled` turned true while the index was read. */
async function loadDetail(path: string, isCancelled: () => boolean): Promise<Detail | null> {
  try {
    const index = await gitDiffIndex(path);
    if (isCancelled()) return null;
    applyProjectDiffStats(path, {
      files: index.files.length + (index.conflicts?.length ?? 0),
      additions: index.additions,
      deletions: index.deletions,
    });
    return {
      state: "ready",
      branch: index.branch,
      files: index.files.length + (index.conflicts?.length ?? 0),
      ahead: index.ahead,
      behind: index.behind,
      hasUpstream: index.upstream != null,
    };
  } catch (error) {
    return { state: "error", message: errorText(error) };
  }
}

function machineQueueKey(path: string): string {
  return parseRemotePath(path)?.environmentId ?? "";
}

/**
 * Per-project branch, changed files and ahead/behind for a group. The sync
 * numbers need a full git index per project, so they are read only while this
 * popover is open, one project at a time per machine so an offline or slow
 * computer never stalls other machines' rows.
 */
export function GroupGitPopover({
  anchor,
  name,
  paths,
  onSelect,
  onDismiss,
}: {
  anchor: PopoverAnchor;
  name: string;
  paths: readonly string[];
  onSelect: (path: string) => void;
  onDismiss: () => void;
}) {
  const t = useT();
  const [details, setDetails] = useState<Record<string, Detail>>({});
  const detailsRef = useRef(details);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- keeps the newest rows readable by the loader below without restarting it
  useEffect(() => {
    detailsRef.current = details;
  }, [details]);
  const key = paths.join("\0");
  const machines = [...new Set(paths.map(machineQueueKey))].filter(Boolean);
  const availability = useMachineReasons(machines).join(",");

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- reads per-machine Git details while open and reloads rows whose machine becomes available
  useEffect(() => {
    let cancelled = false;
    const allPaths = key ? key.split("\0") : [];
    const byMachine = new Map<string, string[]>();
    const offlinePaths: string[] = [];
    const recoveredPaths: string[] = [];

    for (const path of allPaths) {
      if (!readMachineAvailability(path).available) {
        offlinePaths.push(path);
        continue;
      }
      const existing = detailsRef.current[path];
      if (existing?.state === "ready") continue;
      if (existing?.state === "offline" || existing?.state === "error") {
        recoveredPaths.push(path);
      }
      const queueKey = machineQueueKey(path);
      const list = byMachine.get(queueKey);
      if (list) list.push(path);
      else byMachine.set(queueKey, [path]);
    }

    if (offlinePaths.length > 0 || recoveredPaths.length > 0) {
      setDetails((current) => {
        let changed = false;
        const next = { ...current };
        for (const path of offlinePaths) {
          if (next[path]?.state !== "offline") {
            next[path] = { state: "offline" };
            changed = true;
          }
        }
        for (const path of recoveredPaths) {
          if (next[path]?.state !== "loading") {
            next[path] = { state: "loading" };
            changed = true;
          }
        }
        return changed ? next : current;
      });
    }

    for (const machinePaths of byMachine.values()) {
      void (async () => {
        for (const path of machinePaths) {
          if (cancelled) return;
          if (!readMachineAvailability(path).available) {
            setDetails((current) =>
              current[path]?.state === "offline"
                ? current
                : { ...current, [path]: { state: "offline" } },
            );
            continue;
          }
          const detail = await loadDetail(path, () => cancelled);
          if (!detail || cancelled) return;
          setDetails((current) => ({
            ...current,
            [path]: readMachineAvailability(path).available ? detail : { state: "offline" },
          }));
        }
      })();
    }
    return () => {
      cancelled = true;
    };
  }, [key, availability]);

  const summary = summarizeGroupGit(
    paths.map((path) => {
      const detail = details[path];
      const ready = detail?.state === "ready" ? detail : null;
      return {
        files: ready ? ready.files : null,
        ahead: ready?.hasUpstream ? ready.ahead : null,
        behind: ready?.hasUpstream ? ready.behind : null,
      };
    }),
  );

  return (
    <Popover
      anchor={anchor}
      align="start"
      width={320}
      kind="dialog"
      aria-label={t("{p0} git overview", { p0: name })}
      onDismiss={onDismiss}
      className={popupListClassName}
    >
      <Text as="p" size="caption" tone="muted" className="px-2.5 pb-1 pt-1.5">
        <MetaLine
          items={[
            t("{p0} of {p1} projects loaded", { p0: summary.known, p1: summary.total }),
            summary.dirty > 0 && t("{p0} with uncommitted changes", { p0: summary.dirty }),
            summary.syncKnown > 0 &&
              (summary.ahead > 0 || summary.behind > 0) &&
              `↑${summary.ahead} ↓${summary.behind}`,
          ]}
        />
      </Text>
      <ul>
        {paths.map((path) => {
          const detail = details[path];
          return (
            <li key={path}>
              <Button
                variant="item"
                motion="none"
                type="button"
                tooltip={path}
                onClick={() => onSelect(path)}
                className="flex w-full flex-wrap items-center gap-2 text-start"
              >
                <Text size="inherit" tone="inherit" wrap="anywhere" className="min-w-0 flex-1">
                  {basename(path)}
                </Text>
                {detail?.state === "offline" ? (
                  <Text size="caption" tone="muted" className="shrink-0">
                    {t("Offline")}
                  </Text>
                ) : !detail || detail.state === "loading" ? (
                  <Skeleton inline width="4rem" aria-hidden="true" className="shrink-0" />
                ) : detail.state === "error" ? (
                  <Text size="caption" tone="danger" className="shrink-0">
                    {t("no git info")}
                  </Text>
                ) : (
                  <Text
                    size="caption"
                    tone="muted"
                    className="flex min-w-0 flex-wrap items-center gap-2 tabular-nums"
                  >
                    <Text size="inherit" tone="inherit" wrap="anywhere" className="min-w-0">
                      {detail.branch ?? t("detached")}
                    </Text>
                    <Tooltip
                      label={
                        detail.files === 1
                          ? t("{p0} changed file", { p0: detail.files })
                          : t("{p0} changed files", { p0: detail.files })
                      }
                      asChild
                    >
                      <Text size="inherit" tone={detail.files > 0 ? "warning" : "inherit"}>
                        {detail.files}
                      </Text>
                    </Tooltip>
                    <Tooltip label={t("Ahead / behind upstream")} asChild>
                      <span>
                        {detail.hasUpstream
                          ? `↑${detail.ahead} ↓${detail.behind}`
                          : t("no upstream")}
                      </span>
                    </Tooltip>
                  </Text>
                )}
              </Button>
              {detail?.state === "error" ? (
                <Disclosure summary={t("Details")} size="sm" textSize="caption" className="px-2.5">
                  <Text size="caption" tone="danger" wrap="anywhere">
                    {detail.message}
                  </Text>
                </Disclosure>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Popover>
  );
}
