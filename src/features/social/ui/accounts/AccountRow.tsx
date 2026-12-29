import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Text } from "../../../../shared/ui/Text";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import type { AccountHealth } from "./accountsModel";
import { accountBlockedReason } from "./blockedReason";
import { useAccountWrite } from "./useAccountWrite";
import "./accounts.css";

export type AccountRowProps = {
  client: SocialClient;
  account: SocialAccount;
  /** Why the account needs its owner. A healthy account has none and shows no status at all. */
  problem?: { text: string; status: AccountHealth["status"]; waiting: boolean };
  /** The projects that may use it, by name. */
  projectNames: readonly string[];
  disabled: boolean;
  onOpen(): void;
  onSignIn(): void;
  onChanged(): void;
};

/**
 * One account in the list. The row opens it. A button appears only when there is a next step, is
 * named after that step and does it: sign in, open the waiting page, or resume.
 */
export function AccountRow({
  client,
  account,
  problem,
  projectNames,
  disabled,
  onOpen,
  onSignIn,
  onChanged,
}: AccountRowProps) {
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The account could not be changed. Try again."),
  );
  const resume = () =>
    void write("resume", () =>
      client.request("accounts.pause", { accountId: account.id, paused: false }),
    )
      .then((result) => result !== undefined && onChanged())
      .catch(() => undefined);
  const action = problem
    ? problem.waiting
      ? { label: t("Open"), run: onOpen }
      : { label: t("Sign in"), run: onSignIn }
    : account.paused
      ? { label: t("Resume"), run: resume }
      : undefined;
  return (
    <li className="social-account-item">
      <div className="social-account-line">
        <Button
          variant="item"
          padding={{ inline: "md", block: "sm" }}
          className="social-account-row"
          onClick={onOpen}
        >
          <PlatformMark platform={account.platform} size="md" />
          <span className="social-account-row-text">
            <Text as="span" size="body" weight="medium" truncate>
              {account.name}
            </Text>
            <Text
              as="span"
              size="caption"
              tone={
                problem?.status === "error"
                  ? "danger"
                  : problem?.status === "warn"
                    ? "warning"
                    : "muted"
              }
              truncate
            >
              {problem
                ? problem.text
                : [
                    SOCIAL_PLATFORM_NAMES[account.platform],
                    account.paused ? t("Paused") : undefined,
                    ...projectNames,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </Text>
          </span>
        </Button>
        {action ? (
          <Button
            variant="secondary"
            size="sm"
            loading={is("resume")}
            disabled={disabled}
            disabledReason={accountBlockedReason(disabled)}
            aria-label={`${action.label}: ${account.name}`}
            onClick={action.run}
          >
            {action.label}
          </Button>
        ) : null}
      </div>
      {failureTitle ? (
        <div className="social-account-note">
          <InlineError details={details}>{failureTitle}</InlineError>
        </div>
      ) : null}
    </li>
  );
}
