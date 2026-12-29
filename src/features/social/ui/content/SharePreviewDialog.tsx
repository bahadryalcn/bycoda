import { Disclosure } from "../../../../shared/ui/Disclosure";
import { MetaLine } from "../../../../shared/ui/MetaLine";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useMinuteNow } from "../../../../shared/hooks/useMinuteNow";
import { formatDate, t } from "../../../../shared/i18n";
import { Badge } from "../../../../shared/ui/Badge";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal } from "../../../../shared/ui/Modal";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Select } from "../../../../shared/ui/Select";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { Surface } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { Timestamp } from "../../../../shared/ui/Timestamp";
import type {
  PreviewFeedback,
  PreviewFeedbackReadInput,
  PreviewLink,
  PreviewLinkCreateInput,
  PreviewLinkCreateResult,
} from "../../model/publishingKit";
import type { SocialCampaign } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { kitErrorText, kitKey } from "./useContentKit";

const DAY_HOURS = 24;

/** What the last "Create link" press led to. The address lives only here: the Host never shows it again. */
type Created = { id: string; url: string };

function linkState(link: PreviewLink, now: number) {
  if (link.revokedAt) return { open: false, label: t("Revoked"), tone: "neutral" as const };
  if (link.expiresAt <= now) return { open: false, label: t("Expired"), tone: "neutral" as const };
  return { open: true, label: t("Active"), tone: "success" as const };
}

/** Preview links of one post: create, copy once, revoke, and read what people answered. */
export function SharePreviewDialog({
  client,
  campaign,
  offlineReason,
  onClose,
}: {
  client: SocialClient;
  campaign: Pick<SocialCampaign, "id" | "name" | "revision">;
  /** Why the Host can't be asked now. */
  offlineReason?: string;
  onClose: () => void;
}) {
  const now = useMinuteNow();
  const cache = useQueryClient();
  const confirmation = useConfirm();
  const [hours, setHours] = useState(String(7 * DAY_HOURS));
  const [allowFeedback, setAllowFeedback] = useState(true);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<Created>();
  const [failure, setFailure] = useState<{ details?: string }>();
  const listKey = [...kitKey(client, "previewLinks.list"), campaign.id];
  const links = useQuery({
    queryKey: listKey,
    queryFn: () => client.request<PreviewLink[]>("previewLinks.list", { campaignId: campaign.id }),
    enabled: !offlineReason,
  });
  const feedback = useQuery({
    queryKey: [...kitKey(client, "previewLinks.feedback"), campaign.id],
    queryFn: async () => {
      const items = await client.request<PreviewFeedback[]>("previewLinks.feedback", {
        campaignId: campaign.id,
      });
      // Newest first. A failed mark only keeps the notice; the next opening marks it again.
      const input: PreviewFeedbackReadInput | undefined = items[0] && {
        campaignId: campaign.id,
        until: items[0].at,
      };
      if (input) client.request("previewLinks.markRead", input).catch(() => undefined);
      return items;
    },
    enabled: !offlineReason,
  });
  const refreshLinks = () => void cache.invalidateQueries({ queryKey: listKey });

  const create = async () => {
    setCreating(true);
    setFailure(undefined);
    try {
      const input: PreviewLinkCreateInput = {
        campaignId: campaign.id,
        expiresInHours: Number(hours),
        allowFeedback,
      };
      const { link, url } = await client.request<PreviewLinkCreateResult>(
        "previewLinks.create",
        input,
      );
      if (link && url) setCreated({ id: link.id, url });
      else setFailure({});
      if (link) refreshLinks();
    } catch (cause) {
      setFailure({ details: kitErrorText(cause) });
    } finally {
      setCreating(false);
    }
  };
  const revoke = (link: PreviewLink) =>
    void confirmation
      .confirm({
        title: t("Revoke this preview link?"),
        message: t("The page stops working at once. Feedback that was already sent stays."),
        confirmLabel: t("Revoke"),
        onConfirm: async () => {
          await client.request("previewLinks.revoke", { id: link.id });
          setCreated((current) => (current?.id === link.id ? undefined : current));
          refreshLinks();
        },
      })
      .catch(() => undefined);

  const versions = new Map(links.data?.map((link) => [link.id, link.campaignRevision]));
  const byVersion = new Map<number | undefined, PreviewFeedback[]>();
  for (const item of feedback.data ?? []) {
    const version = versions.get(item.linkId);
    const group = byVersion.get(version) ?? [];
    group.push(item);
    byVersion.set(version, group);
  }
  const loadError = links.error ?? feedback.error;
  return (
    // The address is shown only once, so the window stays open until it has arrived.
    <Modal
      title={t("Share preview")}
      context={campaign.name}
      closeDisabled={creating}
      onClose={onClose}
    >
      <div className="flex min-w-0 flex-col gap-4">
        <InlineMessage tone="warning" live="off">
          {t(
            "Anyone with the link can see this post, its media and its account names until the link expires or you revoke it. Feedback never approves or publishes the post.",
          )}
        </InlineMessage>

        <div className="flex min-w-0 flex-col gap-3">
          {created ? (
            <div className="flex min-w-0 flex-col gap-2">
              <TextField
                label={t("Preview address")}
                description={t("Shown only once. Copy it before you close this window.")}
                descriptionVisible
                readOnly
                monospace
                value={created.url}
                onFocus={(event) => event.currentTarget.select()}
              />
              <span>
                <CopyButton size="sm" label={t("Copy link")} text={created.url} />
              </span>
            </div>
          ) : null}
          <Select
            label={t("Link works for")}
            value={hours}
            options={[
              { value: String(DAY_HOURS), label: t("1 day") },
              { value: String(7 * DAY_HOURS), label: t("7 days") },
              { value: String(30 * DAY_HOURS), label: t("30 days") },
            ]}
            onValueChange={setHours}
          />
          <Switch
            label={t("Allow feedback")}
            description={t("People can leave a name, a decision and a comment.")}
            labelPosition="start"
            checked={allowFeedback}
            onCheckedChange={setAllowFeedback}
          />
          <span>
            <Button
              variant={created ? "secondary" : "primary"}
              size="sm"
              loading={creating}
              disabled={creating || !!offlineReason}
              disabledReason={offlineReason}
              onClick={() => void create()}
            >
              {created ? t("Create another link") : t("Create link")}
            </Button>
          </span>
          {failure && failure.details === undefined ? (
            <Disclosure summary={t("No public address. Show setup instructions")}>
              {t(
                "No link was created, because this computer's Host has no public address. Set {p0} to an HTTPS address that reaches the Host from the internet, then restart the Host.",
                { p0: "BYCODA_SOCIAL_PUBLIC_MEDIA_BASE_URL" },
              )}
            </Disclosure>
          ) : failure ? (
            <InlineError details={failure.details}>{t("Could not create the link.")}</InlineError>
          ) : null}
        </div>

        {loadError ? (
          <InlineError
            details={kitErrorText(loadError)}
            retry={{
              label: t("Try again"),
              onRetry: () => {
                void links.refetch();
                void feedback.refetch();
              },
            }}
          >
            {t("Could not load preview links and feedback.")}
          </InlineError>
        ) : null}

        {links.isLoading ? (
          <SkeletonList rows={2} lines={2} />
        ) : links.data?.length ? (
          <section className="flex min-w-0 flex-col gap-2">
            <SectionLabel as="h3">{t("Links")}</SectionLabel>
            {links.data.map((link) => {
              const state = linkState(link, now);
              const createdAt = formatDate(link.createdAt, {
                day: "numeric",
                month: "short",
                hour: "2-digit",
                minute: "2-digit",
              });
              return (
                <div key={link.id} className="flex min-w-0 items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                      <Badge size="xs" tone={state.tone}>
                        {state.label}
                      </Badge>
                      <Timestamp
                        value={link.createdAt}
                        prefix={t("Created")}
                        size="caption"
                        tone="secondary"
                      />
                    </span>
                    {state.open ? (
                      <MetaLine
                        items={[
                          t("Expires {p0}", {
                            p0: formatDate(link.expiresAt, {
                              day: "numeric",
                              month: "short",
                              hour: "2-digit",
                              minute: "2-digit",
                            }),
                          }),
                          link.allowFeedback ? t("Feedback on") : t("Feedback off"),
                          ...(link.campaignRevision < campaign.revision
                            ? [t("Shows an earlier version")]
                            : []),
                        ]}
                      />
                    ) : null}
                  </div>
                  {state.open ? (
                    <Button
                      variant="ghost"
                      tone="danger"
                      size="sm"
                      aria-label={t("Revoke the link created {p0}", { p0: createdAt })}
                      disabled={!!offlineReason}
                      disabledReason={offlineReason}
                      onClick={() => revoke(link)}
                    >
                      {t("Revoke")}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </section>
        ) : null}

        {feedback.data && (links.data?.length || feedback.data.length) ? (
          <section className="flex min-w-0 flex-col gap-2">
            <SectionLabel as="h3">{t("Feedback")}</SectionLabel>
            {feedback.data.length ? (
              [...byVersion].map(([version, items]) => (
                <div key={version ?? "unknown"} className="flex min-w-0 flex-col gap-2">
                  <Text size="caption" tone="secondary">
                    {version === undefined
                      ? t("Version unavailable")
                      : version === campaign.revision
                        ? t("Current version")
                        : t("Earlier version {p0}", { p0: version })}
                  </Text>
                  {items.map((item) => (
                    <Surface
                      key={item.id}
                      variant="card"
                      padding="sm"
                      className="flex min-w-0 flex-col gap-1"
                    >
                      <span className="inline-flex min-w-0 flex-wrap items-center gap-1.5">
                        <Text size="secondary" weight="medium">
                          {item.name}
                        </Text>
                        {item.decision ? (
                          <Badge
                            size="xs"
                            tone={item.decision === "approve" ? "success" : "warning"}
                          >
                            {item.decision === "approve" ? t("Looks good") : t("Changes requested")}
                          </Badge>
                        ) : null}
                        <Timestamp value={item.at} size="caption" tone="muted" />
                      </span>
                      {item.text ? (
                        <Text as="p" size="secondary" className="content-preview-text">
                          {item.text}
                        </Text>
                      ) : null}
                    </Surface>
                  ))}
                </div>
              ))
            ) : (
              <Text size="caption" tone="muted">
                {t("No feedback yet.")}
              </Text>
            )}
          </section>
        ) : null}
      </div>
      {confirmation.dialog}
    </Modal>
  );
}
