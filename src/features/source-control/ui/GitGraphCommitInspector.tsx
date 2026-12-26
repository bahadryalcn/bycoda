import { MetaLine } from "../../../shared/ui/MetaLine";
import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Code } from "../../../shared/ui/Code";
import { DiffStat } from "../../../shared/ui/DiffStat";
import { Text } from "../../../shared/ui/Text";
import { Heading } from "../../../shared/ui/Heading";
import { SearchInput } from "../../../shared/ui/SearchInput";
import { ChevronLeft, ChevronRight, X } from "../../../shared/ui/icons";
import { TabStrip } from "../../../shared/ui/Tabs";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { OverflowTooltip } from "../../../shared/ui/Tooltip";
import { useCallback, useMemo, useState } from "react";
import {
  gitCommitFiles,
  gitCommitFileDiff,
  type GitHistoryCommit,
} from "../../../platform/tauri/fs";
import { t, useLocale } from "../../../shared/i18n/git";
import { useFormat } from "../../../shared/i18n";
import { fileCountLabel } from "../model/gitGraphDisplay";
import { useGitResource } from "../hooks/useGitResource";
import { buildUnifiedFile } from "../model/unifiedDiff";
import { UnifiedDiffView } from "./UnifiedDiffView";
import { GitFeedback, GitLoading } from "./GitFeedback";
import { FileTypeIcon } from "../../files/public/FileTypeIcon";
import { GitCommitBlameView } from "./GitCommitBlameView";

export function GitGraphCommitInspector({
  cwd,
  commit,
  onBranch,
  onClose,
  disabled = false,
  mode = "changes",
  onMode,
  openCommit,
}: {
  openCommit?: { has: (sha: string) => boolean; open: (sha: string) => void };
  cwd: string;
  commit: GitHistoryCommit;
  onBranch: () => void;
  onClose?: () => void;
  disabled?: boolean;
  mode?: "changes" | "blame";
  onMode?: (mode: "changes" | "blame") => void;
}) {
  useLocale();
  const format = useFormat();
  const readFiles = useCallback(() => gitCommitFiles(cwd, commit.sha), [cwd, commit.sha]);
  const files = useGitResource(cwd, `graph-files:${cwd}:${commit.sha}`, true, readFiles, false);
  const [fileQuery, setFileQuery] = useState("");
  const [filesOpen, setFilesOpen] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const relative =
    picked && files.data?.some((f) => f.relative === picked) ? picked : files.data?.[0]?.relative;
  const readDiff = useCallback(
    () => gitCommitFileDiff(cwd, commit.sha, relative!),
    [cwd, commit.sha, relative],
  );
  const diff = useGitResource(
    cwd,
    `graph-diff:${cwd}:${commit.sha}:${relative}`,
    !!relative,
    readDiff,
    false,
  );
  const models = useMemo(() => {
    const value = diff.data;
    if (!value) return [];
    const unified =
      value.binary || value.tooLarge ? null : buildUnifiedFile(value.original, value.current);
    return [
      {
        id: relative!,
        path: value.path,
        label: relative!,
        binary: value.binary,
        tooLarge: value.tooLarge,
        blocks: unified?.blocks ?? [],
        additions: unified?.additions ?? 0,
        deletions: unified?.deletions ?? 0,
      },
    ];
  }, [diff.data, relative]);
  const visibleFiles = (files.data ?? []).filter((file) =>
    file.relative.toLocaleLowerCase().includes(fileQuery.trim().toLocaleLowerCase()),
  );
  const selectedIndex = visibleFiles.findIndex((file) => file.relative === relative);
  const totals = (files.data ?? []).reduce(
    (sum, file) => ({
      additions: sum.additions + file.additions,
      deletions: sum.deletions + file.deletions,
    }),
    { additions: 0, deletions: 0 },
  );
  const deleted = files.data?.find((file) => file.relative === relative)?.status === "deleted";
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header {...surfaceAttributes({ frame: "pane", edge: "bottom" }, "shrink-0 p-3")}>
        <div className="mb-2 flex items-center justify-between gap-2">
          <Code size="caption" tone="accent" className="select-all">
            {commit.shortSha}
          </Code>
          <div className="flex items-center gap-1">
            {onMode ? (
              <TabStrip
                label={t("Commit view")}
                value={mode}
                items={[
                  { value: "changes", label: t("Changes") },
                  { value: "blame", label: t("Blame") },
                ]}
                onValueChange={(value) => onMode(value as "changes" | "blame")}
              />
            ) : null}
            <Button
              variant="ghost"
              size="sm"
              motion="none"
              type="button"
              onClick={onBranch}
              disabled={disabled}
              disabledReason={disabled ? t("Wait for the current operation to finish") : undefined}
            >
              {t("New branch")}
            </Button>
            {onClose ? (
              <Button
                variant="ghost"
                size="sm"
                motion="none"
                iconOnly
                label={t("Close commit details")}
                onClick={onClose}
              >
                <X className="icon-sm" strokeWidth={1.5} />
              </Button>
            ) : null}
          </div>
        </div>
        <Heading size="item" className="break-words">
          {commit.subject}
        </Heading>
        <MetaLine
          items={[
            commit.author,
            format.formatDate(commit.timestamp * 1000, {
              dateStyle: "medium",
              timeStyle: "short",
            }),
          ]}
        />
        <Text as="p" size="caption" tone="secondary" className="flex gap-2 tabular-nums">
          <span>{files.data ? fileCountLabel(files.data.length, format) : "…"}</span>
          <DiffStat additions={totals.additions} deletions={totals.deletions} showZero />
        </Text>
      </header>
      <Disclosure
        size="sm"
        open={filesOpen}
        onOpenChange={setFilesOpen}
        summary={t("Changed files")}
        {...surfaceAttributes(
          { frame: "pane", edge: "bottom" },
          "max-h-[30%] min-h-0 shrink-0 overflow-y-auto px-2 py-1",
        )}
      >
        <SearchInput
          type="search"
          appearance="field"
          containerClassName="mb-1 min-w-0"
          aria-label={t("Filter commit files")}
          placeholder={t("File or folder name")}
          value={fileQuery}
          onChange={(event) => setFileQuery(event.target.value)}
        />
        <section aria-label={t("Changed files")} className="min-h-0">
          {files.loading && !files.data ? <GitLoading text={t("Loading…")} /> : null}
          {visibleFiles.map((file) => (
            <Button
              variant="item"
              motion="none"
              key={file.relative}
              size="sm"
              tooltip={file.relative}
              tooltipWhen="overflow"
              type="button"
              aria-pressed={relative === file.relative}
              fullWidth
              align="start"
              onClick={() => setPicked(file.relative)}
            >
              <FileTypeIcon name={file.relative} isDir={false} size="sm" />
              <Text as="span" size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
                {file.relative}
              </Text>
              <DiffStat additions={file.additions} deletions={file.deletions} showZero />
            </Button>
          ))}
          {files.data && visibleFiles.length === 0 ? (
            <EmptyState
              size="inline"
              kind={fileQuery ? "filtered" : "empty"}
              inset="row"
              description={fileQuery ? t("No matching files") : t("No changed files")}
            />
          ) : null}
        </section>
      </Disclosure>
      {files.error ? (
        <GitFeedback
          title={t("Couldn’t load commit")}
          detail={files.error}
          onRetry={files.refresh}
        />
      ) : null}
      {/* The file list navigates; the diff header names the path. Blame has no header of its own. */}
      {relative && mode === "blame" ? (
        <Text
          as="div"
          size="caption"
          tone="inherit"
          {...surfaceAttributes(
            { frame: "pane", edge: "bottom" },
            "flex min-w-0 shrink-0 items-center gap-1 px-2 py-1",
          )}
        >
          <OverflowTooltip label={relative}>
            <Text as="span" size="inherit" tone="inherit" truncate className="min-w-0 flex-1">
              {relative}
            </Text>
          </OverflowTooltip>
          <Text size="inherit" tone="secondary" className="tabular-nums">
            {selectedIndex < 0 ? "–" : selectedIndex + 1}/{visibleFiles.length}
          </Text>
          <Button
            variant="ghost"
            size="sm"
            motion="none"
            iconOnly
            label={t("Previous file")}
            disabled={selectedIndex <= 0}
            disabledReason={selectedIndex <= 0 ? t("This is the first file.") : undefined}
            onClick={() => setPicked(visibleFiles[selectedIndex - 1].relative)}
          >
            <ChevronLeft className="icon-sm" strokeWidth={1.5} />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            motion="none"
            iconOnly
            label={t("Next file")}
            disabled={selectedIndex < 0 || selectedIndex >= visibleFiles.length - 1}
            disabledReason={
              selectedIndex < 0 || selectedIndex >= visibleFiles.length - 1
                ? t("This is the last file.")
                : undefined
            }
            onClick={() => setPicked(visibleFiles[selectedIndex + 1].relative)}
          >
            <ChevronRight className="icon-sm" strokeWidth={1.5} />
          </Button>
        </Text>
      ) : null}
      {diff.error ? (
        <GitFeedback title={t("Couldn’t load diff")} detail={diff.error} onRetry={diff.refresh} />
      ) : null}
      {diff.loading && !diff.data ? <GitLoading text={t("Loading…")} /> : null}
      <div className="flex min-h-0 flex-1 flex-col">
        {mode === "blame" && relative && diff.data && !diff.data.binary && !diff.data.tooLarge ? (
          <GitCommitBlameView
            key={`${cwd}:${commit.sha}:${relative}:${deleted}`}
            cwd={cwd}
            sha={deleted ? commit.parents[0] : commit.sha}
            relative={relative}
            text={deleted ? diff.data.original : diff.data.current}
            openCommit={openCommit}
          />
        ) : (
          <UnifiedDiffView files={models} />
        )}
      </div>
    </div>
  );
}
