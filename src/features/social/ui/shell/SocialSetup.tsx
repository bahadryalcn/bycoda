import { useEffect, useState, type ReactElement } from "react";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Check } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Group, Row } from "../../../../shared/ui/settings";
import { Text } from "../../../../shared/ui/Text";
import { useAccountWrite } from "../accounts/useAccountWrite";
import type {
  SocialAccountsTarget,
  SocialRulesTarget,
  SocialScreenProps,
  SocialSetupFacts,
} from "./screens";

const DONE_KEY = "bycoda.social.setupDone";

function readDone(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(DONE_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

type SetupInput = Pick<
  SocialScreenProps,
  "machineId" | "shellState" | "setup" | "turnOnSending" | "onNavigate"
>;

/**
 * The card with the first three steps of Social, or null when there is nothing to set up. Overview
 * places it in its own column and gives up its filled button and its empty state while it shows.
 * Once finished or hidden the card does not return, so turning sending off later is not treated as
 * an unfinished setup. Without a connected account it always shows: nothing works before that step.
 */
export function useSocialSetup({
  machineId,
  shellState,
  setup,
  turnOnSending,
  onNavigate,
}: SetupInput): ReactElement | null {
  const [done, setDone] = useState(readDone);
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Keeps the finished computers in storage, so a completed or hidden setup stays away.
  useEffect(() => {
    try {
      if (done.length) localStorage.setItem(DONE_KEY, JSON.stringify(done));
    } catch {
      /* Without storage the card returns next time; it stays harmless. */
    }
  }, [done]);
  const { hostOnline, sendingOn } = shellState;
  if (!setup || !hostOnline || sendingOn === undefined) return null;
  const complete = setup.hasAccount && !setup.signIn && setup.aiModelChosen && sendingOn;
  const finished = done.includes(machineId);
  const finish = () => setDone([...done, machineId]);
  if (complete && !finished) finish();
  if (complete || (finished && setup.hasAccount)) return null;
  return (
    <SetupCard
      {...setup}
      sendingOn={sendingOn}
      turnOnSending={turnOnSending}
      onNavigate={onNavigate}
      onHide={setup.hasAccount ? finish : undefined}
    />
  );
}

/** The first step: a new account, or the sign-in that an existing account needs. */
function accountStep({ hasAccount, signIn }: Pick<SocialSetupFacts, "hasAccount" | "signIn">): {
  label: string;
  ready: boolean;
  action: string;
  target?: SocialAccountsTarget;
} {
  if (!signIn)
    return {
      label: t("Connect an account"),
      ready: hasAccount,
      action: t("Connect"),
      target: { connect: true },
    };
  const { account, again } = signIn;
  if (!account)
    // Several accounts need it, so the account list lets the owner choose.
    return {
      label: again ? t("Reconnect an account") : t("Connect an account"),
      ready: false,
      action: again ? t("Reconnect") : t("Connect"),
    };
  return {
    label: again
      ? t("Reconnect {p0}", { p0: account.name })
      : t("Connect {p0}", { p0: account.name }),
    ready: false,
    action: again ? t("Reconnect") : t("Connect"),
    target: { accountId: account.id, accountSection: "connection" },
  };
}

function SetupCard({
  hasAccount,
  signIn,
  aiModelChosen,
  sendingOn,
  turnOnSending,
  onNavigate,
  onHide,
}: Pick<SetupInput, "turnOnSending" | "onNavigate"> &
  SocialSetupFacts & {
    sendingOn: boolean;
    onHide?: () => void;
  }) {
  const { failureTitle, details, is, write } = useAccountWrite(
    t("Sending could not be changed. Try again."),
  );
  const { target, ...account } = accountStep({ hasAccount, signIn });
  const steps = [
    { id: "account", ...account, run: () => onNavigate("accounts", target) },
    {
      id: "model",
      label: t("Choose an AI model"),
      ready: aiModelChosen,
      action: t("Choose"),
      run: () => onNavigate("rules", { view: "ai" } satisfies SocialRulesTarget),
    },
    {
      id: "sending",
      label: t("Turn on sending"),
      ready: sendingOn,
      action: t("Turn on"),
      run: () => turnOnSending && void write("sending", turnOnSending).catch(() => undefined),
    },
  ];
  const next = steps.find((step) => !step.ready);
  return (
    <Group
      title={t("Set up Social")}
      action={
        onHide ? (
          <Button variant="ghost" size="sm" onClick={onHide}>
            {t("Hide")}
          </Button>
        ) : undefined
      }
      feedback={
        failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : undefined
      }
    >
      {steps.map((step) => (
        <Row key={step.id} label={step.label} density="compact">
          {step.ready ? (
            <Text
              as="span"
              size="secondary"
              tone="secondary"
              className="inline-flex items-center gap-1"
            >
              <Check className="icon-sm" aria-hidden />
              {t("Done")}
            </Text>
          ) : (
            <Button
              variant={step === next ? "primary" : "secondary"}
              size="sm"
              loading={step.id === "sending" && is("sending")}

              onClick={step.run}
            >
              {step.action}
            </Button>
          )}
        </Row>
      ))}
    </Group>
  );
}
