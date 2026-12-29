import type { ReactNode } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import {
  CalendarDays,
  CornerDownRight,
  Globe,
  MessageMultiple,
  MessageSquare,
  Sparkles,
  UsersRound,
} from "../../../../shared/ui/icons";
import { Modal } from "../../../../shared/ui/Modal";
import { Text } from "../../../../shared/ui/Text";
import type { SocialRuleKind, SocialScreenProps } from "../shell/screens";
import { CollectRuleForm } from "./CollectRuleForm";
import { FeedForm } from "./FeedForm";
import { FollowUpForm } from "./FollowUpForm";
import { ReplyRuleForm } from "./ReplyRuleForm";
import type { RuleFormProps } from "./RuleDialog";
import type { RuleRecord } from "./ruleRows";
import { SeriesForm } from "./SeriesForm";

type FormProps = Omit<RuleFormProps<never>, "rule">;

/** The form for one kind of rule, empty or with a saved rule. A repeating post has its own editor. */
export function RuleForm({
  kind,
  record,
  ...props
}: FormProps & { kind: SocialRuleKind; record?: RuleRecord }) {
  const rule = record?.rule as never;
  switch (kind) {
    case "reply":
      return <ReplyRuleForm {...props} rule={rule} />;
    case "collect":
      return <CollectRuleForm {...props} rule={rule} />;
    case "series":
      return <SeriesForm {...props} rule={rule} />;
    case "feed":
      return <FeedForm {...props} rule={rule} />;
    case "follow-up":
      return <FollowUpForm {...props} rule={rule} />;
    case "repeat":
      return null;
  }
}

function outcomes(): { kind: SocialRuleKind; icon: ReactNode; title: string; text: string }[] {
  const icon = { className: "icon-sm", "aria-hidden": true } as const;
  return [
    {
      kind: "reply",
      icon: <MessageSquare {...icon} />,
      title: t("Answer people"),
      text: t("AI answers messages or comments, or sends your own text."),
    },
    {
      kind: "collect",
      icon: <UsersRound {...icon} />,
      title: t("Collect people"),
      text: t("Adds people who write to you to a list."),
    },
    {
      kind: "series",
      icon: <MessageMultiple {...icon} />,
      title: t("Send a message series"),
      text: t("Writes to everyone on a list until they answer."),
    },
    {
      kind: "repeat",
      icon: <CalendarDays {...icon} />,
      title: t("Repeat a post"),
      text: t("Publishes the same post again on a schedule."),
    },
    {
      kind: "feed",
      icon: <Globe {...icon} />,
      title: t("Follow a feed"),
      text: t("Turns new items of a site or blog into drafts."),
    },
    {
      kind: "follow-up",
      icon: <CornerDownRight {...icon} />,
      title: t("Follow up a post"),
      text: t("Comments or reposts when a post does well."),
    },
  ];
}

/** The first question of a new rule: what should happen. */
export function NewRuleChoice({
  openChat,
  noAccount,
  onChoose,
  onClose,
}: {
  openChat: SocialScreenProps["openChat"];
  /** Only an email account is connected, which can send a series and nothing else. */
  noAccount: boolean;
  onChoose: (kind: SocialRuleKind) => void;
  onClose: () => void;
}) {
  const row = (
    key: string,
    icon: ReactNode,
    title: string,
    text: string,
    run: () => void,
    blocked?: string,
  ) => (
    <li key={key}>
      <Button
        variant="item"
        padding={{ inline: "md", block: "sm" }}
        className="w-full text-start"
        startIcon={icon}
        disabled={!!blocked}
        disabledReason={blocked}
        onClick={run}
      >
        <span className="flex min-w-0 flex-1 flex-col">
          <Text as="span" size="secondary" weight="medium" tone={blocked ? "muted" : undefined}>
            {title}
          </Text>
          <Text as="span" size="caption" tone="muted" wrap="normal">
            {blocked ?? text}
          </Text>
        </span>
      </Button>
    </li>
  );
  return (
    <Modal title={t("What should happen by itself?")} onClose={onClose}>
      <ul className="flex min-w-0 flex-col gap-(--space-1)">
        {outcomes().map(({ kind, icon, title, text }) =>
          row(
            kind,
            icon,
            title,
            text,
            () => onChoose(kind),
            noAccount && kind !== "series" ? t("Connect an account first.") : undefined,
          ),
        )}
        {openChat
          ? row(
              "ai",
              <Sparkles className="icon-sm" aria-hidden />,
              t("Describe it to AI"),
              t("Say what you want; AI prepares the rule."),
              () => {
                onClose();
                openChat(t("Set up a rule that …"));
              },
            )
          : null}
      </ul>
    </Modal>
  );
}
