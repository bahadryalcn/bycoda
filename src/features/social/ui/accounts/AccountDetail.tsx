import { useState, type ReactNode } from "react";
import { copyText } from "../../../../platform/tauri/clipboard";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { useConfirm } from "../../../../shared/ui/ConfirmDialog";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import type { DropdownMenuItem } from "../../../../shared/ui/DropdownMenu";
import { ArrowRight } from "../../../../shared/ui/icons";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Surface } from "../../../../shared/ui/Surface";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import type { HostProject } from "../../../connections/public/protocol";
import { SOCIAL_PLATFORM_NAMES, type SocialAccount, type SocialSnapshot } from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { socialQueryScope } from "../../model/socialQuery";
import { NeedsHumanList } from "../browser/NeedsHumanList";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialAccountsTarget, SocialScreenProps } from "../shell/screens";
import { AccountConnection } from "./AccountConnection";
import {
  accountHealth,
  accountModeText,
  accountProblemText,
  capabilitySummary,
} from "./accountsModel";
import { AccountSignInPanel } from "./AccountSignInPanel";
import { accountBlockedReason } from "./blockedReason";
import { MoreActions } from "./MoreActions";
import { AccountTools, hasAccountTools } from "./platform/AccountTools";
import { PostingTimes } from "./publishing/PostingTimes";
import { useAccountSummary } from "./useAccountSummary";
import { useAccountWrite } from "./useAccountWrite";
import "./accounts.css";

export type AccountDetailProps = {
  client: SocialClient;
  machineId: string;
  account: SocialAccount;
  snapshot: SocialSnapshot;
  projects: HostProject[];
  needsHuman: boolean | undefined;
  now?: number;
  hostOnline: boolean;
  /** The owner pressed "Sign in" on the account's row. */
  startSignIn?: boolean;
  onChanged(): void;
  youtubeSection?: SocialAccountsTarget["youtubeSection"];
  accountSection?: SocialAccountsTarget["accountSection"];
  onNavigate: SocialScreenProps["onNavigate"];
};

/** A question with its current answer. The answer opens in place, and its body mounts on demand. */
function DetailRow({
  label,
  value,
  defaultOpen,
  children,
}: {
  label: string;
  value?: string;
  defaultOpen: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // Once opened the body stays mounted, so an unsaved edit survives closing the row.
  const [opened, setOpened] = useState(defaultOpen);
  return (
    <Disclosure
      variant="row"
      chevron="end"
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setOpened(true);
      }}
      summary={<DetailAnswer label={label} value={value} />}
    >
      {opened ? <div className="social-detail-body">{children}</div> : null}
    </Disclosure>
  );
}

/** A question that is answered on another screen: the current answer, and the way there. */
function DetailLink({ label, value, onOpen }: { label: string; value?: string; onOpen(): void }) {
  return (
    <div>
      <Button
        variant="item"
        fullWidth
        padding={{ inline: "sm", block: "none" }}
        endIcon={<ArrowRight className="icon-sm" aria-hidden />}
        onClick={onOpen}
      >
        <DetailAnswer label={label} value={value} />
      </Button>
    </div>
  );
}

function DetailAnswer({ label, value }: { label: string; value?: string }) {
  return (
    <span className="social-detail-answer">
      <Text as="span" size="body" weight="medium">
        {label}
      </Text>
      {value ? (
        <Text as="span" size="caption" tone="muted" truncate>
          {value}
        </Text>
      ) : null}
    </span>
  );
}

/**
 * One account. What it needs from the owner comes first and only when there is something; below it
 * each row is a question with its current answer. The platform's own tools have their own tab.
 */
export function AccountDetail({
  client,
  machineId,
  account,
  snapshot,
  projects,
  needsHuman,
  now,
  hostOnline,
  startSignIn = false,
  onChanged,
  youtubeSection,
  accountSection,
  onNavigate,
}: AccountDetailProps) {
  const [openedAt] = useState(Date.now);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The account could not be changed. Try again."),
  );
  const confirmation = useConfirm();
  const summary = useAccountSummary(client, account);
  const capabilities = snapshot.capabilities[account.id] ?? [];
  const disabled = !hostOnline;
  const onThisComputer = account.executorId === snapshot.executorId;
  // A page waiting for the owner has its own block; this is about the connection itself.
  const connection = { account, capabilities, needsHuman: false, now: now ?? openedAt };
  const problem = accountProblemText(connection);
  const problemTone = !account.connected
    ? "secondary"
    : accountHealth(connection).status === "error"
      ? "danger"
      : "warning";
  const hasTools = hasAccountTools(account, snapshot, hostOnline);
  const wantsTools = accountSection === "tools" || youtubeSection !== undefined;
  const [tab, setTab] = useState<"account" | "tools">(wantsTools ? "tools" : "account");
  const [toolsOpened, setToolsOpened] = useState(wantsTools);
  // The saved state still says connected after a failed check, so the status line follows the check.
  const [checkFailed, setCheckFailed] = useState(false);
  const shownTab = hasTools ? tab : "account";

  const pause = () =>
    void write("pause", () =>
      client.request("accounts.pause", {
        accountId: account.id,
        paused: !account.paused,
      }),
    )
      .then((result) => result !== undefined && onChanged())
      .catch(() => undefined);
  const remove = () =>
    void confirmation
      .confirm({
        title: t("Remove the connection of {p0}?", { p0: account.name }),
        message: t(
          "The saved sign-in of {p0} is removed and the account is paused, so nothing is sent from it. The account entry, its project access and past activity stay.",
          { p0: account.name },
        ),
        confirmLabel: t("Remove connection"),
        danger: true,
        onConfirm: async () => {
          await client.request("accounts.disconnect", {
            accountId: account.id,
          });
          onChanged();
        },
      })
      .catch(() => undefined);

  const menu: DropdownMenuItem[] = [
    {
      kind: "item",
      id: "pause",
      label: account.paused ? t("Resume account") : t("Pause account"),
      disabled: disabled || is("pause"),
    },
    { kind: "item", id: "results", label: t("See results") },
    { kind: "item", id: "copy", label: t("Copy account ID") },
    { kind: "sep" },
    {
      kind: "item",
      id: "remove",
      label: t("Remove connection"),
      danger: true,
      disabled: disabled || !account.connected,
    },
  ];
  const pick = (id: string) => {
    if (id === "pause") pause();
    else if (id === "results") onNavigate("posts", { view: "results", accountId: account.id });
    else if (id === "copy") void write("copy", () => copyText(account.id)).catch(() => undefined);
    else remove();
  };

  const canDo = capabilitySummary(capabilities);
  const accountTab = (
    <Surface padding="none" dividers="pane" className="social-detail-rows">
      <DetailLink
        label={t("What AI may do")}
        value={summary.ai}
        onOpen={() => onNavigate("rules", { view: "ai", accountId: account.id })}
      />
      <DetailRow
        label={t("Posting times")}
        value={summary.postingTimes}
        defaultOpen={accountSection === "posting-times"}
      >
        <PostingTimes
          key={JSON.stringify([socialQueryScope(client), account.id])}
          client={client}
          account={account}
          disabled={disabled}
        />
      </DetailRow>
      <DetailLink
        label={t("Rules")}
        value={summary.rules}
        onOpen={() => onNavigate("rules", { view: "rules", accountId: account.id })}
      />
      <DetailRow
        label={t("Connection")}
        value={[accountModeText(account), canDo].filter(Boolean).join(" · ")}
        defaultOpen={accountSection === "connection"}
      >
        <AccountConnection
          client={client}
          account={account}
          capabilities={capabilities}
          onThisComputer={onThisComputer}
          disabled={disabled}
          signInAbove={problem !== undefined}
          onChanged={onChanged}
          onCheckFailed={setCheckFailed}
        />
      </DetailRow>
    </Surface>
  );

  return (
    <div className="social-accounts-screen">
      <div className="social-detail-status">
        <PlatformMark platform={account.platform} size="lg" />
        <Text as="span" tone={problem ? problemTone : checkFailed ? "warning" : "secondary"}>
          {problem ??
            [
              SOCIAL_PLATFORM_NAMES[account.platform],
              account.paused
                ? t("Paused")
                : needsHuman
                  ? t("Waiting for you")
                  : checkFailed
                    ? t("Connection needs a retry")
                    : t("Connected"),
            ].join(" · ")}
        </Text>
        <span className="social-detail-menu">
          <MoreActions items={menu} onPick={pick} />
        </span>
      </div>
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      {needsHuman ? (
        <Surface variant="inset" padding="md">
          <NeedsHumanList
            client={client}
            machineId={machineId}
            accountId={account.id}
            disabled={disabled}
            quietWhenEmpty
          />
        </Surface>
      ) : null}
      {problem ? (
        <Surface variant="inset" padding="md" as="section" aria-label={t("Sign in")}>
          <AccountSignInPanel
            client={client}
            account={account}
            capabilities={capabilities}
            onThisComputer={onThisComputer}
            disabled={disabled}
            autoStart={startSignIn}
            needed
            onConnected={onChanged}
          />
        </Surface>
      ) : null}
      {account.paused && account.connected ? (
        <Surface variant="inset" padding="md" className="social-detail-notice">
          <Text as="p">{t("Nothing is sent from this account while it is paused.")}</Text>
          <Button
            variant="secondary"
            size="sm"
            loading={is("pause")}
            disabled={disabled}
            disabledReason={accountBlockedReason(disabled)}
            onClick={pause}
          >
            {t("Resume")}
          </Button>
        </Surface>
      ) : null}
      {hasTools ? (
        <Tabs
          value={shownTab}
          onValueChange={(next) => {
            setTab(next);
            if (next === "tools") setToolsOpened(true);
          }}
        >
          <TabList label={account.name}>
            <Tab value="account">{t("Account")}</Tab>
            <Tab value="tools">{t("Tools")}</Tab>
          </TabList>
          <TabPanel value="account" keepMounted>
            {accountTab}
          </TabPanel>
          <TabPanel value="tools" keepMounted>
            {toolsOpened ? (
              <AccountTools
                account={account}
                client={client}
                snapshot={snapshot}
                projects={projects}
                hostOnline={hostOnline}
                onChanged={onChanged}
                youtubeSection={youtubeSection}
                onNavigate={onNavigate}
              />
            ) : null}
          </TabPanel>
        </Tabs>
      ) : (
        accountTab
      )}
      {confirmation.dialog}
    </div>
  );
}
