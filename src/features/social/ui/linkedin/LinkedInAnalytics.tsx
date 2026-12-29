import { useEffect, useRef, useState } from "react";
import { formatNumber, t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { DescriptionItem, DescriptionList } from "../../../../shared/ui/DescriptionList";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Select } from "../../../../shared/ui/Select";
import type { LinkedInAnalyticsResult } from "../../../../integrations/social/adapters/linkedin-analytics";
import type { SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { useAccountWrite } from "../accounts/useAccountWrite";
import "./linkedin.css";

export function LinkedInAnalytics({
  account,
  client,
  disabled,
}: {
  account: SocialAccount;
  client: SocialClient;
  disabled: boolean;
}) {
  const [selection, setSelection] = useState("posts");
  const [result, setResult] = useState<{
    accountId: string;
    kind: string;
    data: LinkedInAnalyticsResult;
  }>();
  const { failureTitle, details, is, write } = useAccountWrite(t("Could not load analytics."));
  const requestSeq = useRef(0);
  const browser = account.connection === "browser";
  const kind = browser ? "profile" : selection;
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Discards late LinkedIn analytics responses after an account, client, view change or unmount.
  useEffect(() => {
    requestSeq.current += 1;
    return () => {
      requestSeq.current += 1;
    };
  }, [account.id, client, kind]);
  if (browser && account.accountType !== "member") return null;
  const data = result?.accountId === account.id && result?.kind === kind ? result.data : undefined;
  const load = () => {
    const seq = ++requestSeq.current;
    const targetAccountId = account.id;
    const targetKind = kind;
    return write("analytics", async () => {
      const next = browser
        ? await client.linkedInProfileAnalytics(targetAccountId)
        : await client.request<LinkedInAnalyticsResult>("linkedin.analytics", {
            accountId: targetAccountId,
            kind: targetKind,
          });
      if (requestSeq.current !== seq) return;
      setResult({ accountId: targetAccountId, kind: targetKind, data: next });
    });
  };
  const names: Record<string, string> = {
    impressions: t("Impressions"),
    membersReached: t("Members reached"),
    reshares: t("Reshares"),
    reactions: t("Reactions"),
    comments: t("Comments"),
    postSaves: t("Post saves"),
    postSends: t("Post sends"),
    linkClicks: t("Link clicks"),
    premiumCtaClicks: t("Premium button clicks"),
    followersFromContent: t("Followers from content"),
    profileViewsFromContent: t("Profile views from content"),
    clicks: t("Clicks"),
    likes: t("Likes"),
    engagementRate: t("Engagement rate"),
    pageViews: t("Page views"),
    uniquePageViews: t("Unique Page views"),
    followers: t("Followers"),
    profileViews: t("Profile views"),
    searchAppearances: t("Search appearances"),
    profileAppearances: t("Profile appearances"),
  };
  return (
    <>
      <div className="social-li-stack">
        <div className="social-li-toolbar">
          {browser ? null : (
            <FieldGroup variant="bare" disabled={disabled || is("analytics")}>
              <Select
                hideLabel
                label={t("Analytics")}
                value={selection}
                options={[
                  { value: "posts", label: t("Post") },
                  ...(account.accountType === "organization"
                    ? [{ value: "page", label: t("Page") }]
                    : []),
                  { value: "followers", label: t("Followers") },
                ]}
                onValueChange={(value) => {
                  setSelection(value);
                  setResult(undefined);
                }}
              />
            </FieldGroup>
          )}
          <Button
            variant="secondary"
            size="sm"
            disabled={disabled}
            disabledReason={t("Wait until this computer is online.")}
            loading={is("analytics")}
            onClick={() => void load().catch(() => undefined)}
          >
            {data ? t("Refresh") : t("Read analytics")}
          </Button>
        </div>
        {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
        {data && !Object.keys(data.metrics).length ? (
          <EmptyState
            size="inline"
            description={t("LinkedIn returned no numbers for this view.")}
          />
        ) : null}
        {data && Object.keys(data.metrics).length ? (
          <DescriptionList size="sm" columns="auto">
            {Object.entries(data.metrics).map(([key, value]) => (
              <DescriptionItem key={key} term={names[key] ?? key}>
                {key === "engagementRate"
                  ? formatNumber(value, { style: "percent", maximumFractionDigits: 2 })
                  : formatNumber(value)}
              </DescriptionItem>
            ))}
          </DescriptionList>
        ) : null}
      </div>
    </>
  );
}
