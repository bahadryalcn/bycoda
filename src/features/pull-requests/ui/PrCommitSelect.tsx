import { useT } from "../../../shared/i18n";
import type { PullRequestActivity } from "../../../shared/model/host-contracts/pull-requests";
import { SearchableSelect } from "../../../shared/ui/SearchableSelect";

type Commit = PullRequestActivity["commits"][number];

/** Commit SHAs are 40 hex characters, so this value never names a commit. */
const ALL = "all";

/**
 * Which changes the Code tab shows: every commit of the pull request, or one of them. The owner
 * drops a choice whose commit left the pull request (a force push), so `value` is always listed.
 */
export function PrCommitSelect({
  commits,
  value,
  onChange,
}: {
  commits: readonly Commit[];
  value: string | null;
  onChange: (commit: string | null) => void;
}) {
  const t = useT();
  return (
    <SearchableSelect
      hideLabel
      variant="pill"
      label={t("Commits")}
      searchPlaceholder={t("Search commits…")}
      value={value ?? ALL}
      onChange={(next) => onChange(next === ALL ? null : next)}
      options={[
        { value: ALL, label: t("All commits"), pinned: true },
        ...commits.map((commit) => ({
          value: commit.oid,
          label: commit.headline || commit.oid.slice(0, 7),
          keywords: commit.oid,
          meta: commit.oid.slice(0, 7),
        })),
      ]}
      triggerProps={{ "data-pr-commit-select": "" }}
    />
  );
}
