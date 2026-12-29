import { useFormat, useT } from "../../../shared/i18n";
import { DescriptionItem, DescriptionList } from "../../../shared/ui/DescriptionList";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Heading } from "../../../shared/ui/Heading";
import { OutputBlock } from "../../../shared/ui/OutputBlock";
import { Surface } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { socialApprovalLabel, socialApprovalFact } from "../model/socialApprovalLabels";
import type { socialApproval } from "../model/socialApprovalDetails";

type Operations = NonNullable<ReturnType<typeof socialApproval>>;

function Operation({ item, showTitle }: { item: Operations[number]; showTitle: boolean }) {
  const t = useT();
  const { formatDate } = useFormat();
  const { summary, steps } = item;
  const labelFor = (label: string) => socialApprovalLabel(t, label);
  const channels = {
    dm: t("Direct message"),
    mention: t("Mention"),
    comment: t("Comment"),
    email: t("Email"),
    telegram: t("Telegram"),
    whatsapp: t("WhatsApp"),
  };
  const weekdays = [t("Sun"), t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat")];
  const start = summary.action === "sequences.start";
  const series = summary.messages.length > 0;
  return (
    <section className="flex min-w-0 flex-col gap-2">
      {showTitle ? (
        <Heading as="div" size="item">
          {labelFor(summary.title)}
        </Heading>
      ) : null}
      <DescriptionList size="sm" columns={series ? 2 : 1}>
        {summary.facts.map((fact, i) => (
          <DescriptionItem key={i} term={labelFor(fact.label)}>
            {socialApprovalFact(t, fact)}
          </DescriptionItem>
        ))}
      </DescriptionList>
      {summary.people.length ? (
        <DescriptionList size="sm">
          {summary.people.map(({ label, names, count }) => (
            <DescriptionItem key={label} term={labelFor(label)}>
              {names.join(", ")}
              {count > names.length ? t(" and {p0} more", { p0: count - names.length }) : null}
            </DescriptionItem>
          ))}
        </DescriptionList>
      ) : null}
      {summary.access.length ? (
        <Surface variant="card" frame="card" radius="card" padding="sm">
          <DescriptionList size="sm">
            {summary.access.map(({ project, account, permissions }, i) => (
              <DescriptionItem key={i} term={t("Lasting access")}>
                {project} · {account} · {permissions.map(labelFor).join(", ")}
              </DescriptionItem>
            ))}
          </DescriptionList>
        </Surface>
      ) : null}
      {summary.messages.map(
        ({ account, channel, level, delayHours, personalize, hours }, index) => {
          const step = steps[index];
          const due = summary.timing.filter((group) => group.step === index + 1);
          const first = index === 0;
          const when = first
            ? start && due.some((g) => g.delayHours !== undefined)
              ? delayHours === 0
                ? t("Right after approval, within limits and working hours")
                : t("{p0} hours after approval, within limits and working hours", {
                    p0: delayHours,
                  })
              : delayHours === 0
                ? t("At the start of the series")
                : t("{p0} hours after joining", { p0: delayHours })
            : delayHours === 0
              ? t("After the previous message")
              : t("{p0} hours after the previous message", { p0: delayHours });
          const delivery =
            level === "autonomous"
              ? t("Can be sent without asking")
              : level === "approve"
                ? t("Waits for your approval")
                : t("Draft only");
          return (
            <Surface
              key={index}
              as="section"
              variant="card"
              frame="card"
              radius="card"
              padding="sm"
              className="flex min-w-0 flex-col gap-1"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <Text as="strong" size="body" wrap="anywhere">
                  {index + 1}. {account} · {channels[channel]}
                </Text>
                <Text size="caption" tone="secondary">
                  {when}
                </Text>
              </div>
              <Text as="p" size="body" wrap="anywhere" className="whitespace-pre-wrap">
                {step.template}
              </Text>
              {step.variants?.length ? (
                <Text size="caption" tone="secondary">
                  {t("Each person gets one of these alternatives instead of the base message.")}
                </Text>
              ) : null}
              {step.variants?.map(({ text }, i) => (
                <Text as="p" key={i} size="body" wrap="anywhere" className="whitespace-pre-wrap">
                  {t("Alternative {p0}", { p0: i + 1 })} · {text}
                </Text>
              ))}
              <Text size="caption" tone="secondary">
                {personalize
                  ? t("AI may rewrite this for each person · {p0}", { p0: delivery })
                  : delivery}
              </Text>
              {hours ? (
                <Text size="caption" tone="secondary">
                  {hours.days.map((day) => weekdays[day]).join(", ")} · {hours.start}–{hours.end} ·{" "}
                  {hours.timeZone}
                </Text>
              ) : null}
              {due
                .filter((group) => group.delayHours === undefined)
                .map((group, i) => (
                  <Text key={i} size="caption" tone="secondary">
                    {t("{p0} people waiting", { p0: group.people })}
                    {group.earliestAt
                      ? t(" · Earliest scheduled time {p0}", {
                          p0: formatDate(group.earliestAt, {
                            dateStyle: "medium",
                            timeStyle: "short",
                          }),
                        })
                      : null}
                  </Text>
                ))}
            </Surface>
          );
        },
      )}
    </section>
  );
}

export function SocialApprovalPreview({
  operations,
  reason,
  message,
}: {
  operations: Operations;
  reason: unknown;
  message: string;
}) {
  const t = useT();
  return (
    <Text as="div" size="body" tone="inherit" className="flex min-w-0 flex-col gap-2">
      {operations.map((item, index) => (
        <Operation key={index} item={item} showTitle={operations.length > 1} />
      ))}
      {typeof reason === "string" && reason ? (
        <DescriptionList size="sm">
          <DescriptionItem term={t("Agent’s reason")}>{reason}</DescriptionItem>
        </DescriptionList>
      ) : null}
      <Disclosure size="sm" summary={t("Technical details")}>
        <OutputBlock size="caption" tone="secondary" className="break-words">
          {message}
        </OutputBlock>
      </Disclosure>
    </Text>
  );
}
