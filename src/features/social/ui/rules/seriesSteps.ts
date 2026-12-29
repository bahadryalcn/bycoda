/** Senders and step drafts of a message series. React-free. */
import { t } from "../../../../shared/i18n";
import type { EmailAccount, OutreachChannel, SequenceStep } from "../../model/outreach";
import type { SeriesForm } from "../../model/ruleForms";
import type { Capability, SocialAccount, SocialPlatform } from "../../model/social";

/** An account that can send a step, with the ways it can send. */
export type SeriesSender = {
  id: string;
  name: string;
  /** Absent for an email account. */
  platform?: SocialPlatform;
  address?: string;
  channels: OutreachChannel[];
  /** Why the Host would refuse this account. */
  issue?: string;
};

export type SeriesStepDraft = {
  id: string;
  channel: OutreachChannel;
  accountId: string;
  delayHours: string;
  /** Email only. */
  subject: string;
  text: string;
  /** Other versions of the text. An email version may keep a subject of its own. */
  variants: { id: string; text: string; subject?: string }[];
  personalize: boolean;
};

export const MAX_DELAY_HOURS = 720;
/** The Host takes five versions of a step, the main text included. */
export const MAX_OTHER_VERSIONS = 4;

/** Operations the account can run now; without a capability read nothing is ruled out. */
function can(rows: readonly Pick<Capability, "operation" | "status">[] | undefined) {
  return (operation: Capability["operation"]) =>
    !rows?.length || rows.some((row) => row.operation === operation && row.status === "available");
}

function socialSender(
  account: SocialAccount,
  rows: readonly Pick<Capability, "operation" | "status">[] | undefined,
): SeriesSender {
  const allows = can(rows);
  const { platform } = account;
  const channels: OutreachChannel[] = [
    ...(allows("message.start")
      ? [platform === "whatsapp" || platform === "telegram" ? platform : ("dm" as const)]
      : []),
    ...(allows("comment") ? (["comment", "mention"] as const) : []),
  ];
  return {
    id: account.id,
    name: account.name,
    platform,
    channels,
    issue: !account.connected
      ? t("This account is disconnected.")
      : platform === "whatsapp" && account.connection === "browser"
        ? t("A personal WhatsApp account cannot send a series.")
        : channels.length
          ? undefined
          : t("This account cannot start messages or comment."),
  };
}

export function seriesSenders(data: {
  accounts: readonly SocialAccount[];
  emails: readonly EmailAccount[];
  capabilities: Readonly<Record<string, readonly Pick<Capability, "operation" | "status">[]>>;
}): SeriesSender[] {
  return [
    ...data.accounts.map((account) => socialSender(account, data.capabilities[account.id])),
    ...data.emails.map((account): SeriesSender => ({
      id: account.id,
      name: account.name,
      address: account.from,
      channels: ["email"],
      issue: account.unsubscribeUrl
        ? undefined
        : t("Add an unsubscribe link to this email account first."),
    })),
  ];
}

export function newSeriesStep(
  sender: SeriesSender | undefined,
  delayHours: number,
  channel?: OutreachChannel,
): SeriesStepDraft {
  return {
    id: crypto.randomUUID(),
    channel:
      channel && sender?.channels.includes(channel) ? channel : (sender?.channels[0] ?? "dm"),
    accountId: sender?.id ?? "",
    delayHours: String(delayHours),
    subject: "",
    text: "",
    variants: [],
    personalize: true,
  };
}

/** The Host stores an email step as a subject line and a body in one text. */
function splitEmail(template: string): { subject: string; text: string } {
  const [first = "", ...rest] = template.split(/\r?\n/);
  return { subject: first.replace(/^subject:\s*/i, "").trim(), text: rest.join("\n").trim() };
}

export function seriesStepDraft(step: SequenceStep): SeriesStepDraft {
  const email = step.channel === "email";
  const main = email ? splitEmail(step.template) : { subject: "", text: step.template };
  return {
    id: step.id,
    channel: step.channel,
    accountId: step.accountId ?? "",
    delayHours: String(step.delayHours),
    ...main,
    variants: (step.variants ?? [])
      .filter((variant) => variant.text !== step.template)
      .map(({ id, text }) => (email ? { id, ...splitEmail(text) } : { id, text })),
    personalize: step.personalize,
  };
}

/** The step as the Host stores it. With versions, the Host picks among them only, so the main text is one. */
export function seriesStepOf(draft: SeriesStepDraft): SeriesForm["steps"][number] {
  const join = (text: string, subject = draft.subject) =>
    draft.channel === "email" ? `Subject: ${subject.trim()}\n\n${text.trim()}` : text.trim();
  const others = draft.variants.filter((variant) => variant.text.trim());
  const template = join(draft.text);
  return {
    id: draft.id,
    channel: draft.channel,
    accountId: draft.accountId,
    delayHours: Number(draft.delayHours),
    template,
    ...(others.length
      ? {
          variants: [
            { id: "main", text: template },
            ...others.map(({ id, text, subject }) => ({ id, text: join(text, subject) })),
          ],
        }
      : {}),
    personalize: draft.personalize,
  };
}

/** The first thing a step still needs, in the Host's own limits. */
export function seriesStepProblem(
  draft: SeriesStepDraft,
  senders: readonly SeriesSender[],
): string | undefined {
  const sender = senders.find((item) => item.id === draft.accountId);
  if (!sender) return t("Choose the account that sends the message.");
  if (sender.issue) return sender.issue;
  if (!sender.channels.includes(draft.channel))
    return t("{p0} cannot send it this way.", { p0: sender.name });
  if (draft.channel === "email" && !draft.subject.trim()) return t("Write the subject.");
  if (!draft.text.trim()) return t("Write the message.");
  const delay = draft.delayHours.trim() ? Number(draft.delayHours) : Number.NaN;
  if (!(delay >= 0 && delay <= MAX_DELAY_HOURS))
    return t("Enter a wait between {p0} and {p1} hours.", { p0: 0, p1: MAX_DELAY_HOURS });
  return undefined;
}
