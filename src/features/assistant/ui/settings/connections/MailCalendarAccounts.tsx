import { useState } from "react";
import { t } from "../../../../../shared/i18n";
import type { PersonalAccount } from "../../../../../shared/model/host-contracts/personal-accounts";
import { Button } from "../../../../../shared/ui/Button";
import { useConfirm } from "../../../../../shared/ui/ConfirmDialog";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { PrivateEmail } from "../../../../../shared/ui/PrivateEmail";
import { StatusText } from "../../../../../shared/ui/StatusText";
import { surfaceAttributes } from "../../../../../shared/ui/Surface";
import { Text } from "../../../../../shared/ui/Text";
import { Plus, Trash2 } from "../../../../../shared/ui/icons";
import { Row } from "../../../../../shared/ui/settings";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type { AccountsSnapshot, ConnectionsClient } from "../../../model/connectionsClient";
import { AccountDialog } from "./AccountDialog";
import {
  accountFailureText,
  connectableService,
  connectServiceLabel,
  isUnreadableAccount,
  missingServiceText,
  needsBrowserSignIn,
  needsNewPassword,
  providerLabel,
  replacesAccount,
  testedHalves,
  type AccountService,
  type ConnectMethod,
  type MissingService,
} from "./accountForm";
import { ConnectionState } from "./ConnectionState";
import { ServiceStatus } from "./ServiceStatus";
import type { HostResource } from "./useHostResource";
import styles from "./connections.module.css";

type TestResult = {
  halves?: ReturnType<typeof testedHalves>;
  failure?: AccountsSnapshot["failure"];
  problem?: RemoteErrorView;
};
type Renewal = NonNullable<Parameters<typeof AccountDialog>[0]["renew"]>;
type OpenDialog = { renew?: Renewal };

/** How an account whose credentials stopped working signs in again; undefined when it cannot. */
function renewMethod(
  account: PersonalAccount,
  canSignIn: boolean,
  code: string | undefined,
): ConnectMethod | undefined {
  const refused = needsNewPassword(code);
  if (canSignIn && (account.needsSignIn || needsBrowserSignIn(code) || refused)) return "oauth";
  if (account.browserSignIn) return undefined;
  if (!refused) return undefined;
  return account.mail || account.calendar === "caldav" ? "password" : "link";
}

/** Mail and calendar accounts: what each one carries, its last test, and adding or removing one. */
export function MailCalendarAccounts({
  client,
  resource,
}: {
  client: ConnectionsClient;
  resource: HostResource<AccountsSnapshot>;
}) {
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [results, setResults] = useState<Record<string, TestResult>>({});
  const [problem, setProblem] = useState<RemoteErrorView | null>(null);
  /** Why the last sign-in left a service out. Without an account it is shown for the whole row. */
  const [partial, setPartial] = useState<{ accountId?: string; missing: MissingService } | null>(
    null,
  );
  const { confirm, dialog: confirmDialog } = useConfirm();
  const accounts = resource.data?.accounts ?? [];
  const signIn = resource.data?.signIn ?? { google: false, microsoft: false };
  const usable = resource.data !== null && !resource.outdated;

  function test(account: PersonalAccount) {
    setTesting(account.id);
    client.accounts({ op: "test", id: account.id }).then(
      (reply) => {
        setTesting(null);
        setResults((current) => ({
          ...current,
          [account.id]: {
            halves: testedHalves(reply.tested, reply.failure),
            failure: reply.failure,
          },
        }));
        resource.set(reply);
      },
      (cause: unknown) => {
        setTesting(null);
        setResults((current) => ({
          ...current,
          [account.id]: { problem: describeRemoteError(cause) },
        }));
      },
    );
  }

  /** The Host tested what it saved. A browser sign-in for a saved account changed that account. */
  function saved(
    reply: AccountsSnapshot,
    renew?: Renewal,
    missing?: MissingService,
    services: readonly AccountService[] = ["mail", "calendar"],
  ) {
    const known = new Map(accounts.map((account) => [account.id, account]));
    const added = reply.accounts.find((account) => !known.has(account.id));
    // "Add account" for a saved address whose sign-in expired repairs that account.
    const repaired = reply.accounts.find(
      (account) => known.get(account.id)?.needsSignIn && !account.needsSignIn,
    );
    const target = renew?.method === "oauth" ? renew.account.id : (added ?? repaired)?.id;
    if (target)
      setResults((current) => {
        const halves = { ...(current[target]?.halves ?? testedHalves(undefined, undefined)) };
        for (const service of services)
          halves[service] = service === missing?.service ? "failed" : "works";
        return { ...current, [target]: { halves } };
      });
    setPartial(missing ? { accountId: target, missing } : null);
    resource.set(reply);
    setDialog(null);
    setProblem(null);
    // A new app password or link was saved as a new entry.
    if (!renew || renew.method === "oauth" || !added || !replacesAccount(added, renew.account))
      return;
    client
      .accounts({ op: "remove", id: renew.account.id })
      .then(resource.set, (cause: unknown) => setProblem(describeRemoteError(cause)));
  }

  return (
    <Row
      label={t("Mail and calendar")}
      description={t("The assistant can read and send mail and manage events in these accounts.")}
      stacked={!usable || accounts.length > 0}
      feedback={
        problem ? (
          <InlineError details={problem.details}>{problem.message}</InlineError>
        ) : partial && !partial.accountId ? (
          <InlineMessage tone="warning">{missingServiceText(partial.missing)}</InlineMessage>
        ) : undefined
      }
    >
      <div className={accounts.length > 0 ? styles.accounts : undefined}>
        {!usable || resource.problem ? <ConnectionState resource={resource} /> : null}
        {usable && accounts.length > 0 ? (
          <div className={styles.list} role="list">
            {accounts.map((account) => {
              const result = results[account.id];
              const missing = partial?.accountId === account.id ? partial.missing : undefined;
              const canSignIn =
                account.browserSignIn === true &&
                (account.provider === "gmail" ? signIn.google : signIn.microsoft);
              // After a partial sign-in only the service it left out is asked for again.
              const connect = canSignIn
                ? (missing?.service ?? connectableService(account))
                : undefined;
              const renew = missing
                ? undefined
                : renewMethod(account, canSignIn, result?.failure?.code);
              const unreadable = isUnreadableAccount(account);
              const name = unreadable ? t("Unavailable") : account.address;
              return (
                <div
                  key={account.id}
                  role="listitem"
                  {...surfaceAttributes({ separator: "pane-block" }, styles.item)}
                >
                  <div className={styles.head}>
                    <div className={styles.identity}>
                      <Text
                        as="div"
                        size="secondary"
                        tone="primary"
                        weight="medium"
                        className={styles.address}
                      >
                        {unreadable ? (
                          t("This saved account can no longer be read. Remove it and add it again.")
                        ) : (
                          <PrivateEmail email={account.address} />
                        )}
                      </Text>
                      {unreadable ? null : (
                        <div className={styles.facts}>
                          <Text size="caption" tone="muted">
                            {providerLabel(account.provider)}
                          </Text>
                          <ServiceStatus
                            mail={account.mail ? (result?.halves?.mail ?? "rest") : undefined}
                            calendar={
                              account.calendar ? (result?.halves?.calendar ?? "rest") : undefined
                            }
                            readOnly={account.calendar === "ics"}
                          />
                          {missing ? null : account.needsSignIn ? (
                            <StatusText tone="needs-you">{t("Sign-in expired")}</StatusText>
                          ) : !account.credentialSaved ? (
                            <StatusText tone="needs-you">{t("Credentials missing")}</StatusText>
                          ) : null}
                        </div>
                      )}
                    </div>
                    <div className={styles.actions}>
                      {renew ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => setDialog({ renew: { account, method: renew } })}
                        >
                          {t("Sign in again")}
                        </Button>
                      ) : null}
                      {connect ? (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() =>
                            setDialog({ renew: { account, method: "oauth", service: connect } })
                          }
                        >
                          {connectServiceLabel(connect)}
                        </Button>
                      ) : null}
                      {unreadable ? null : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={t("Test {p0}", { p0: account.address })}
                          loading={testing === account.id}
                          disabled={testing !== null}
                          disabledReason={
                            testing === account.id
                              ? undefined
                              : t("Wait for the current operation to finish")
                          }
                          onClick={() => test(account)}
                        >
                          {t("Test")}
                        </Button>
                      )}
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        iconOnly
                        label={t("Remove {p0}", { p0: name })}
                        startIcon={<Trash2 className="icon-sm" />}
                        disabled={testing === account.id}
                        disabledReason={t("Wait for the current operation to finish")}
                        onClick={() =>
                          void confirm({
                            title: t("Remove this account?"),
                            message: t(
                              "The assistant loses access to {p0}. Its saved password, sign-in or link is deleted from this computer; mail and events stay with the provider.",
                              { p0: name },
                            ),
                            confirmLabel: t("Remove"),
                            pendingLabel: t("Removing…"),
                            onConfirm: async () =>
                              resource.set(await client.accounts({ op: "remove", id: account.id })),
                          })
                        }
                      />
                    </div>
                  </div>
                  {missing ? (
                    <InlineMessage tone="warning">{missingServiceText(missing)}</InlineMessage>
                  ) : null}
                  {result?.failure ? (
                    <InlineError>{accountFailureText(result.failure.code)}</InlineError>
                  ) : null}
                  {result?.problem ? (
                    <InlineError details={result.problem.details}>
                      {result.problem.message}
                    </InlineError>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
        {usable ? (
          <Button
            type="button"
            size="sm"
            startIcon={<Plus className="icon-sm" />}
            onClick={() => setDialog({})}
          >
            {t("Add account")}
          </Button>
        ) : null}
      </div>
      {dialog ? (
        <AccountDialog
          client={client}
          signIn={signIn}
          renew={dialog.renew}
          onSaved={(reply, missing, services) => saved(reply, dialog.renew, missing, services)}
          onUncertain={resource.reload}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {confirmDialog}
    </Row>
  );
}
