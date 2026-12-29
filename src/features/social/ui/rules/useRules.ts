import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useState } from "react";
import { t } from "../../../../shared/i18n";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import type { AutonomyPolicy } from "../../model/autonomy";
import type { CaptureRule } from "../../model/audience";
import type { EmailAccount, Sequence } from "../../model/outreach";
import type { BoostRule, SocialFeed } from "../../model/publishingKit";
import { missingPermissions } from "../../model/aiPermissions";
import { readRulesSection } from "../../model/rulePages";
import type { SocialAccount, SocialSnapshot } from "../../model/social";
import type { RuleAccess, SequenceStats } from "../../model/socialActions";
import { useDismissedReplyDrafts } from "../../model/socialAttention";
import type { SocialClient } from "../../model/socialClient";
import { DEFAULT_SOCIAL_POLICIES } from "../../model/socialPolicy";
import { nextProgramPost, type ProgramDetail, type SocialProgram } from "../../model/socialProgram";
import { socialQueryScope } from "../../model/socialQuery";
import { kitKey } from "../content/useContentKit";
import { ruleRows, type RuleRow } from "./ruleRows";

/** Results change while rules work, so the open screen reads them again this often. */
const REFRESH_MS = 30_000;

const rulesKey = (client: SocialClient) => [...socialQueryScope(client), "rules"] as const;

export const aiLevelKey = (client: SocialClient, accountId: string) =>
  [...rulesKey(client), "levels", accountId] as const;

/** AI levels per account and email account, shared by the Rules list and "What AI may do". */
export function useAiLevels(
  client: SocialClient,
  accounts: readonly Pick<SocialAccount | EmailAccount, "id">[],
  active: boolean,
) {
  return useQueries({
    queries: accounts.map(({ id }) => ({
      queryKey: aiLevelKey(client, id),
      queryFn: () => client.request<AutonomyPolicy>("autonomy.get", { accountId: id }),
      enabled: active,
      retry: false,
    })),
    combine: (results) => ({
      levels: Object.fromEntries(
        accounts.map(({ id }, index) => [id, results[index]?.data]),
      ) as Record<string, AutonomyPolicy | undefined>,
      error: results.find((result) => result.error)?.error ?? undefined,
      loading: results.some((result) => result.isLoading),
    }),
  });
}

export type RulesData = ReturnType<typeof useRules>;

/**
 * Everything the Rules screen shows. Each kind of rule is its own read: when one fails its rules
 * are named as unread, and the others stay on screen.
 */
export function useRules(client: SocialClient, active: boolean) {
  const cache = useQueryClient();
  const dismissed = useDismissedReplyDrafts(client);
  const [openedAt] = useState(Date.now);
  const options = {
    enabled: active,
    retry: false,
    refetchInterval: active ? REFRESH_MS : (false as const),
  };
  const key = rulesKey(client);
  const snapshot = useQuery({
    ...options,
    queryKey: [...key, "snapshot"],
    queryFn: () => readRulesSection(client),
  });
  // An older Host cannot count them. The rows then show no number; that is not a failed read.
  const waiting = useQuery({
    ...options,
    queryKey: [...key, "waiting", [...dismissed]],
    queryFn: () => client.automations.waiting({ dismissed: [...dismissed] }),
  });
  const collect = useQuery({
    ...options,
    queryKey: [...key, "collect"],
    queryFn: async () => (await client.captureRules.list()).items,
  });
  const series = useQuery({
    ...options,
    queryKey: [...key, "series"],
    queryFn: async () => (await client.sequences.list()).items,
  });
  const lists = useQuery({
    ...options,
    queryKey: [...key, "lists"],
    queryFn: async () => (await client.lists.list()).items,
  });
  const emails = useQuery({
    ...options,
    queryKey: [...key, "emails"],
    queryFn: async () => (await client.email.accounts.list()).items,
  });
  const repeats = useQuery({
    ...options,
    queryKey: [...key, "repeats"],
    queryFn: () => client.request<SocialProgram[]>("programs.list", {}),
  });
  const feeds = useQuery({
    ...options,
    queryKey: kitKey(client, "feeds.list"),
    queryFn: () => client.request<SocialFeed[]>("feeds.list", {}),
  });
  const followUps = useQuery({
    ...options,
    queryKey: kitKey(client, "boosts.list"),
    queryFn: () => client.request<BoostRule[]>("boosts.list"),
  });

  const accounts = snapshot.data?.accounts ?? [];
  const emailAccounts = emails.data ?? [];
  // A series is held back by the level of the accounts it sends from; other rules are not.
  const senders = new Set(
    (series.data ?? []).flatMap((item) => item.steps.flatMap((step) => step.accountId ?? [])),
  );
  const levels = useAiLevels(
    client,
    [...accounts, ...emailAccounts].filter((account) => senders.has(account.id)),
    active,
  );
  const stats = useQueries({
    queries: (series.data ?? []).map(({ id }) => ({
      ...options,
      queryKey: [...key, "stats", id],
      queryFn: () => client.sequences.stats(id),
    })),
    combine: (results) =>
      Object.fromEntries(
        (series.data ?? []).map(({ id }, index) => [id, results[index]?.data]),
      ) as Record<string, SequenceStats | undefined>,
  });
  // A program's own record says only where planning goes on; its posts say which comes next.
  const running = (repeats.data ?? []).filter((rule) => rule.enabled && !rule.cancelled);
  const nextPosts = useQueries({
    queries: running.map(({ id }) => ({
      ...options,
      queryKey: [...key, "next-post", id],
      queryFn: () => client.request<ProgramDetail>("programs.status", { id }),
    })),
    combine: (results) =>
      Object.fromEntries(
        running.map(({ id }, index) => {
          const { data, dataUpdatedAt } = results[index]!;
          return [id, data && nextProgramPost(data, dataUpdatedAt)];
        }),
      ) as Record<string, number | undefined>,
  });

  const reads: { query: UseQueryResult; text: () => string }[] = [
    { query: snapshot, text: () => t("The rules could not be read.") },
    { query: collect, text: () => t("The rules that collect people could not be read.") },
    { query: series, text: () => t("The message series could not be read.") },
    { query: lists, text: () => t("The lists could not be read.") },
    { query: emails, text: () => t("The email accounts could not be read.") },
    { query: repeats, text: () => t("The repeating posts could not be read.") },
    { query: feeds, text: () => t("The feeds could not be read.") },
    { query: followUps, text: () => t("The follow-ups could not be read.") },
  ];
  const failed = reads.filter(({ query }) => query.isError);
  const main = reads.filter(({ query }) => query !== emails && query !== lists);
  const loading = main.some(({ query }) => query.isPending);
  // Without the accounts and lists a rule would name the wrong reason, so rows wait for them.
  const ready = snapshot.data !== undefined && !lists.isPending && !emails.isPending;
  const rows: RuleRow[] = ready
    ? ruleRows({
        accounts,
        capabilities: snapshot.data.capabilities,
        policies: snapshot.data.policies,
        jobs: snapshot.data.jobs,
        waiting: waiting.data,
        emails: emailAccounts,
        emailsRead: emails.data !== undefined,
        lists: lists.data ?? [],
        listsRead: lists.data !== undefined,
        levels: levels.levels,
        stats,
        reply: snapshot.data.rules,
        collect: collect.data ?? [],
        series: series.data ?? [],
        seriesRead: series.data !== undefined,
        repeats: repeats.data ?? [],
        nextPosts,
        feeds: feeds.data ?? [],
        followUps: followUps.data ?? [],
        now: snapshot.dataUpdatedAt || openedAt,
      })
    : [];

  return {
    rows,
    snapshot: snapshot.data,
    accounts,
    capabilities: snapshot.data?.capabilities ?? {},
    policies: snapshot.data?.policies ?? DEFAULT_SOCIAL_POLICIES,
    profiles: snapshot.data?.profiles ?? [],
    emails: emailAccounts,
    emailsRead: emails.data !== undefined,
    lists: lists.data ?? [],
    /** False while the lists could not be read: a list that is not found is then unknown. */
    listsRead: lists.data !== undefined,
    series: series.data ?? [],
    seriesRead: series.data !== undefined,
    collect: collect.data ?? [],
    stats,
    loading,
    /** Everything a form starts from (accounts, lists, senders) was read, or failed and says so. */
    formReady: snapshot.data !== undefined && reads.every(({ query }) => !query.isPending),
    /** Every kind was read, so an empty list really means there are no rules. */
    complete: main.every(({ query }) => query.data !== undefined),
    failures: failed.map(({ query, text }) => ({
      text: text(),
      details: presentRemoteError(query.error, { explicit: true }),
    })),
    retry: () => {
      for (const { query } of failed) void query.refetch().catch(() => undefined);
    },
    /** Whether the last read holds the rule: a write that failed may only have lost its answer. */
    holds: ({ kind, id }: Pick<RuleRow, "kind" | "id">): boolean => {
      const stored: Record<RuleRow["kind"], readonly { id: string; cancelled?: boolean }[]> = {
        reply: cache.getQueryData<SocialSnapshot>([...key, "snapshot"])?.rules ?? [],
        collect: cache.getQueryData<CaptureRule[]>([...key, "collect"]) ?? [],
        series: cache.getQueryData<Sequence[]>([...key, "series"]) ?? [],
        repeat: cache.getQueryData<SocialProgram[]>([...key, "repeats"]) ?? [],
        feed: cache.getQueryData<SocialFeed[]>(kitKey(client, "feeds.list")) ?? [],
        "follow-up": cache.getQueryData<BoostRule[]>(kitKey(client, "boosts.list")) ?? [],
      };
      return stored[kind].some((rule) => rule.id === id && !rule.cancelled);
    },
    /** Whether the last read shows that projects still miss this access. False while unsure. */
    lacks: (access: readonly RuleAccess[] = []): boolean => {
      const read = cache.getQueryState<SocialSnapshot>([...key, "snapshot"]);
      return (
        read?.status === "success" &&
        access.some(({ accountId, projectId, add = [] }) => {
          const account = read.data?.accounts.find((item) => item.id === accountId);
          return !!account && !!projectId && !!missingPermissions(account, projectId, add).length;
        })
      );
    },
    /**
     * After a write. Settles, and never rejects, once the rules are read again, so a control can
     * stay busy until it shows the stored value. The other Social screens name rules too and are
     * read again on their own time.
     */
    reload: async () => {
      const scope = socialQueryScope(client);
      const own = (query: { queryKey: readonly unknown[] }) =>
        query.queryKey[scope.length] === "rules" || query.queryKey[scope.length] === "kit";
      void cache
        .invalidateQueries({ queryKey: scope, predicate: (query) => !own(query) })
        .catch(() => undefined);
      await cache.invalidateQueries({ queryKey: scope, predicate: own }).catch(() => undefined);
    },
  };
}
