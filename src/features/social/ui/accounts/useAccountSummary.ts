import { useQuery } from "@tanstack/react-query";
import { formatNumber, t } from "../../../../shared/i18n";
import type { AutonomyPolicy } from "../../model/autonomy";
import type { PostingSlots } from "../../model/publishingKit";
import { readRulesSection } from "../../model/rulePages";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { kitKey } from "../content/useContentKit";
import { aiLevelsSummary, postingTimesSummary } from "./accountsModel";

/**
 * The current values an account's rows show before they are opened: how far AI may act, when it
 * posts and how many reply rules are on. Undefined while a value is unread or unreadable, so a row
 * never states a value the Host did not give.
 */
export function useAccountSummary(client: SocialClient, account: SocialAccount) {
  const scope = [...socialQueryScope(client), "account-summary", account.id];
  const options = { staleTime: 30_000, retry: false } as const;
  const levels = useQuery({
    ...options,
    queryKey: [...scope, "autonomy"],
    queryFn: () => client.request<AutonomyPolicy>("autonomy.get", { accountId: account.id }),
  });
  // The posting times editor reads the same key, so opening its row asks the Host nothing new.
  const times = useQuery({
    ...options,
    queryKey: [...kitKey(client, "slots.list"), account.id],
    queryFn: async () => {
      const list = await client.request<PostingSlots[]>("slots.list", { accountIds: [account.id] });
      const own = list.find((item) => item.accountId === account.id);
      if (!own) throw new Error("The Host returned no posting times for this account.");
      return own;
    },
  });
  const rules = useQuery({
    ...options,
    queryKey: [...scope, "rules"],
    queryFn: async () =>
      (await readRulesSection(client)).rules.filter(
        (rule) => rule.accountId === account.id && rule.enabled,
      ).length,
  });
  return {
    ai: levels.data?.levels ? aiLevelsSummary(levels.data.levels) : undefined,
    postingTimes: times.data
      ? [postingTimesSummary(times.data.slots), times.data.isDefault ? t("Default times") : ""]
          .filter(Boolean)
          .join(" · ")
      : undefined,
    rules:
      rules.data === undefined
        ? undefined
        : rules.data === 0
          ? t("No reply rule is on")
          : rules.data === 1
            ? t("1 reply rule is on")
            : t("{p0} reply rules are on", { p0: formatNumber(rules.data) }),
  };
}
