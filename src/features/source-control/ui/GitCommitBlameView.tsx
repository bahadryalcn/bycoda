import { Button } from "../../../shared/ui/Button";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { useCallback, useMemo } from "react";
import { gitBlame } from "../../../platform/tauri/fs";
import { t, useLocale } from "../../../shared/i18n/git";
import { useGitResource } from "../hooks/useGitResource";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Skeleton } from "../../../shared/ui/Skeleton";
import { useMinuteNow } from "../../../shared/hooks/useMinuteNow";
import { formatAbsoluteTime, formatRelativeTime } from "../model/gitGraphDisplay";
import { GitFeedback } from "./GitFeedback";

/** Historical attribution paired with the same revision's file content. */
export function GitCommitBlameView({
  cwd,
  sha,
  relative,
  text,
  openCommit,
}: {
  cwd: string;
  sha: string | undefined;
  relative: string;
  text: string;
  /** Jump to a commit in the graph; `has` is false for commits the graph has not loaded. */
  openCommit?: { has: (sha: string) => boolean; open: (sha: string) => void };
}) {
  useLocale();
  const read = useCallback(() => gitBlame(cwd, relative, sha), [cwd, relative, sha]);
  const resource = useGitResource(
    cwd,
    `commit-blame:${cwd}:${sha}:${relative}`,
    !!sha,
    read,
    false,
  );
  const now = useMinuteNow();
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  return (
    <section aria-label={t("Blame at commit")} className="flex min-h-0 flex-1 flex-col">
      {resource.error ? (
        <GitFeedback
          title={t("Couldn’t load file information")}
          detail={resource.error}
          onRetry={resource.refresh}
        />
      ) : null}
      {resource.loading && !resource.data ? (
        <Skeleton label={t("Loading…")} lines={4} className="px-3 py-2" />
      ) : null}
      {!sha ? <EmptyState size="inline" inset="row" description={t("No commits yet")} /> : null}
      <Text
        as="div"
        size="caption"
        tone="inherit"
        leading="inherit"
        className="min-h-0 flex-1 overflow-auto font-mono leading-6"
      >
        {resource.data?.map((entry, index) => {
          const first = resource.data?.[index - 1]?.sha !== entry.sha;
          return (
            <div
              key={entry.line}
              {...surfaceAttributes(
                {
                  frame: first ? "pane" : undefined,
                  edge: first ? "top" : undefined,
                },
                "flex whitespace-pre",
              )}
            >
              <Text
                as="div"
                size="caption"
                tone="secondary"
                {...surfaceAttributes(
                  { variant: "canvas" },
                  "sticky left-0 flex w-40 shrink-0 items-baseline px-1 font-sans",
                )}
              >
                {first ? (
                  <Button
                    variant="ghost"
                    size="xs"
                    motion="none"
                    align="start"
                    truncate
                    className="min-w-0 flex-1"
                    disabled={!openCommit?.has(entry.sha)}
                    disabledReason={
                      openCommit?.has(entry.sha)
                        ? undefined
                        : t("This commit is not in the loaded history.")
                    }
                    onClick={() => openCommit?.open(entry.sha)}
                    tooltip={entry.summary}
                    tooltipDetails={[
                      `${entry.author} · ${entry.shortSha} · ${formatAbsoluteTime(entry.timestamp)}`,
                    ]}
                  >
                    <span className="shrink-0 font-mono">{entry.shortSha}</span>
                    <Text
                      as="span"
                      size="inherit"
                      tone="inherit"
                      truncate
                      className="min-w-0 flex-1 text-end tabular-nums"
                    >
                      {formatRelativeTime(entry.timestamp, now)}
                    </Text>
                  </Button>
                ) : null}
              </Text>
              <Text size="inherit" tone="muted" className="w-10 shrink-0 pe-2 text-end select-none">
                {entry.line}
              </Text>
              <Text size="inherit" tone="primary" className="pe-3">
                {lines[entry.line - 1] ?? ""}
              </Text>
            </div>
          );
        })}
      </Text>
    </section>
  );
}
