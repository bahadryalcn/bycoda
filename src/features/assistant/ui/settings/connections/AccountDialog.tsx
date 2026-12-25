import { useRef, useState, type KeyboardEvent } from "react";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { t } from "../../../../../shared/i18n";
import { isImeComposition } from "../../../../../shared/lib/keyboard";
import type {
  PersonalAccount,
  PersonalAccountFailure,
} from "../../../../../shared/model/host-contracts/personal-accounts";
import { Button } from "../../../../../shared/ui/Button";
import { Code } from "../../../../../shared/ui/Code";
import { CopyButton } from "../../../../../shared/ui/CopyButton";
import { Disclosure } from "../../../../../shared/ui/Disclosure";
import { FieldGroup } from "../../../../../shared/ui/FieldGroup";
import { InlineError, InlineMessage } from "../../../../../shared/ui/InlineError";
import { LiveText } from "../../../../../shared/ui/LiveText";
import { LoadingText } from "../../../../../shared/ui/LoadingText";
import { Modal, ModalActions } from "../../../../../shared/ui/Modal";
import { PasswordField } from "../../../../../shared/ui/PasswordField";
import { PrivateEmail } from "../../../../../shared/ui/PrivateEmail";
import { Select } from "../../../../../shared/ui/Select";
import { Switch } from "../../../../../shared/ui/Switch";
import { Text } from "../../../../../shared/ui/Text";
import { TextField } from "../../../../../shared/ui/TextField";
import { ExternalLink } from "../../../../../shared/ui/icons";
import {
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type { AccountsSnapshot, ConnectionsClient } from "../../../model/connectionsClient";
import {
  accountFailureText,
  accountInput,
  APP_PASSWORD_PAGES,
  choosesServices,
  connectMethods,
  connectServiceLabel,
  createAccountDraft,
  PROVIDER_CHOICES,
  providerChoiceLabel,
  signInRequest,
  suggestedServers,
  testedHalves,
  type AccountDraft,
  type AccountErrors,
  type AccountService,
  type ConnectMethod,
  type MissingService,
  type ProviderChoice,
  type SignInSupport,
} from "./accountForm";
import { ServiceStatusLine } from "./ServiceStatus";
import { useBrowserSignIn, type SignInPhase } from "./useBrowserSignIn";
import styles from "./connections.module.css";

const GOOGLE_CALENDAR_SETTINGS = "https://calendar.google.com/calendar/r/settings";

function methodLabel(method: ConnectMethod, provider: ProviderChoice) {
  if (method === "password") return t("App password");
  if (method === "link") return t("Private calendar link");
  return provider === "outlook" ? t("Microsoft sign-in") : t("Google sign-in");
}

/** The page and code to use now. Microsoft asks for mail first, then for the calendar. */
function SignInProgress({
  waiting,
  onOpen,
}: {
  waiting: Extract<SignInPhase, { kind: "waiting" }>;
  onOpen: (url: string) => void;
}) {
  const { url, userCode, service, input } = waiting;
  const total = input.services.length;
  const second = total > 1 && service === "calendar";
  const step =
    userCode && service && total > 1
      ? t("Code {p0} of {p1}: {p2}", {
          p0: second ? 2 : 1,
          p1: total,
          p2: service === "mail" ? t("Mail") : t("Calendar"),
        })
      : "";
  const next =
    second && userCode ? t("Mail is connected. Enter the new code for the calendar.") : "";
  return (
    <div className={styles.form}>
      {/* One region for every code, so a screen reader hears each change with the code itself. */}
      <LiveText className="sr-only" text={[next, step, userCode].filter(Boolean).join(" ")} />
      {next ? (
        <InlineMessage tone="success" live="off">
          {next}
        </InlineMessage>
      ) : null}
      {step ? (
        <Text as="div" size="secondary" tone="primary" weight="medium">
          {step}
        </Text>
      ) : null}
      {url ? (
        <div className={styles.actions}>
          {userCode ? (
            <>
              <Code key={userCode} size="title" weight="medium" tone="primary">
                {userCode}
              </Code>
              <CopyButton
                key={`copy ${userCode}`}
                size="sm"
                label={t("Copy code")}
                text={userCode}
              />
            </>
          ) : null}
          <Button
            size="sm"
            variant={second ? "primary" : undefined}
            startIcon={<ExternalLink className="icon-sm" />}
            onClick={() => onOpen(url)}
          >
            {second ? t("Open sign-in page") : t("Open again")}
          </Button>
        </div>
      ) : null}
      <LoadingText delay={false}>
        {url ? t("Finish signing in in your browser…") : t("Preparing the next code…")}
      </LoadingText>
    </div>
  );
}

/** The provider choice a saved account belongs to; both Microsoft kinds share one. */
const choiceOf = (account: PersonalAccount): ProviderChoice =>
  account.provider === "microsoft365" ? "outlook" : account.provider;

/**
 * Adds one mail or calendar account, or signs an expired one in again (`renew`). Only what the
 * chosen provider needs is asked. Secrets live in their inputs, are read once when sent and are
 * cleared with the fields; the Host tests the account before it saves anything.
 */
export function AccountDialog({
  client,
  signIn,
  renew,
  onSaved,
  onUncertain,
  onClose,
}: {
  client: ConnectionsClient;
  signIn: SignInSupport;
  /** `service` connects only the half an earlier sign-in left out. */
  renew?: { account: PersonalAccount; method: ConnectMethod; service?: AccountService };
  /** `services` names what a browser sign-in asked for; an app password or link covers all. */
  onSaved: (
    snapshot: AccountsSnapshot,
    missing?: MissingService,
    services?: readonly AccountService[],
  ) => void;
  /** The reply was lost; the account may have been saved. */
  onUncertain: () => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<AccountDraft>(() => {
    if (!renew) return createAccountDraft("gmail", signIn);
    const { account, method, service } = renew;
    return {
      ...createAccountDraft(choiceOf(account), signIn, account.address),
      method,
      mail: service ? service === "mail" : account.mail,
      calendar: service ? service === "calendar" : account.calendar === "caldav",
    };
  });
  const [errors, setErrors] = useState<AccountErrors>({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<RemoteErrorView | null>(null);
  const [failure, setFailure] = useState<PersonalAccountFailure | null>(null);
  const [serversOpen, setServersOpen] = useState(false);
  const appPassword = useRef<HTMLInputElement>(null);
  const calendarLink = useRef<HTMLInputElement>(null);
  const browser = useBrowserSignIn(
    client,
    (reply, missing) => onSaved(reply, missing, signInRequest(draft).services),
    onUncertain,
  );

  const { provider, method } = draft;
  const methods = connectMethods(provider, signIn);
  const oauth = method === "oauth";
  const waiting = browser.phase.kind === "waiting" ? browser.phase : null;
  const cancelling = browser.phase.kind === "cancelling";
  const busy = saving || cancelling || waiting !== null || browser.phase.kind === "starting";
  const services = choosesServices(provider, method) && !renew?.service;
  const appPasswordPage = APP_PASSWORD_PAGES[provider];
  const linkRequired = method === "link" || renew?.account.calendar === "ics";
  const linkShown = method === "link" || (provider === "gmail" && method === "password");
  const suggested = suggestedServers(draft.address);

  function change(patch: Partial<AccountDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setErrors({});
    setFailure(null);
    setProblem(null);
  }

  /** A secret typed for one provider or method is never carried to another. */
  function changeConnection(patch: Partial<AccountDraft>) {
    if (appPassword.current) appPassword.current.value = "";
    if (calendarLink.current) calendarLink.current.value = "";
    if (browser.phase.kind === "failed") browser.cancel();
    change(patch);
  }

  function submit() {
    if (busy) return;
    if (oauth) {
      if (!draft.mail && !draft.calendar)
        return setErrors({ services: t("Choose mail or calendar.") });
      return browser.start(signInRequest(draft, renew?.account.id));
    }
    const result = accountInput(
      draft,
      {
        appPassword: appPassword.current?.value ?? "",
        calendarLink: calendarLink.current?.value ?? "",
      },
      linkRequired,
    );
    if ("errors" in result) {
      setErrors(result.errors);
      if (result.errors.servers) setServersOpen(true);
      return;
    }
    setErrors({});
    setProblem(null);
    setFailure(null);
    setSaving(true);
    client.accounts({ op: "add", account: result.account }).then(
      (reply) => {
        setSaving(false);
        if (reply.tested === true) return onSaved(reply);
        setFailure(reply.failure ?? { stage: "mail_read", code: "unavailable" });
        if (provider === "custom" && reply.failure?.code === "unavailable") setServersOpen(true);
      },
      (cause: unknown) => {
        setSaving(false);
        setProblem(describeRemoteError(cause));
        onUncertain();
      },
    );
  }

  const submitOnEnter = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || isImeComposition(event.nativeEvent)) return;
    event.preventDefault();
    submit();
  };

  const linkHelp =
    provider === "gmail"
      ? t(
          "In Google Calendar settings, open your calendar and copy the secret address in iCal format. The assistant can read this calendar but not change it.",
        )
      : provider === "outlook"
        ? t(
            "In Outlook on the web, open Settings, Calendar, Shared calendars, publish the calendar and copy its ICS link. The assistant can read this calendar but not change it.",
          )
        : t(
            "Copy the private ICS link from your calendar's sharing settings. The assistant can read this calendar but not change it.",
          );

  const halves = failure ? testedHalves(false, failure) : null;
  const calendarSent = draft.method === "link" || (services && draft.calendar);
  return (
    <Modal
      title={
        renew?.service
          ? connectServiceLabel(renew.service)
          : renew
            ? t("Sign in again")
            : t("Add account")
      }
      size="md"
      onClose={() => (waiting ? browser.cancel(onClose) : onClose())}
      closeDisabled={saving || cancelling}
      footer={
        <ModalActions>
          <Button
            variant="ghost"
            disabled={saving}
            loading={cancelling}
            onClick={() => (waiting ? browser.cancel() : onClose())}
          >
            {t("Cancel")}
          </Button>
          {waiting || cancelling ? null : (
            <Button
              variant="primary"
              loading={busy}
              loadingLabel={oauth ? t("Starting sign-in…") : t("Saving and testing…")}
              onClick={submit}
            >
              {oauth
                ? provider === "outlook"
                  ? t("Sign in with Microsoft")
                  : t("Sign in with Google")
                : t("Save and test connection")}
            </Button>
          )}
        </ModalActions>
      }
    >
      <div className={styles.form}>
        <FieldGroup variant="bare" disabled={busy}>
          <Select
            label={t("Provider")}
            value={provider}
            disabled={busy || renew !== undefined}
            options={PROVIDER_CHOICES.map((value) => ({
              value,
              label: providerChoiceLabel(value),
            }))}
            onValueChange={(value) => {
              const next = value as ProviderChoice;
              setServersOpen(false);
              changeConnection({ provider: next, method: connectMethods(next, signIn)[0] });
            }}
          />
          {methods.length > 1 && !renew ? (
            <Select
              label={t("Connect with")}
              value={method}
              disabled={busy}
              options={methods.map((value) => ({ value, label: methodLabel(value, provider) }))}
              onValueChange={(value) => changeConnection({ method: value as ConnectMethod })}
            />
          ) : null}
          {provider === "outlook" && !signIn.microsoft ? (
            <InlineMessage tone="info">
              {t(
                "Microsoft sign-in is not set up on this Host. Without it, a private link only lets the assistant read the calendar.",
              )}
            </InlineMessage>
          ) : null}
          {provider === "gmail" && !signIn.google ? (
            <InlineMessage tone="info">
              {t(
                "Google sign-in is not set up on this Host. An app password connects mail, and a private link lets the assistant read the calendar.",
              )}
            </InlineMessage>
          ) : null}

          {renew && oauth ? (
            <div className={styles.facts}>
              <Text size="secondary" tone="muted">
                {t("Use the same account:")}
              </Text>
              <PrivateEmail email={renew.account.address} />
            </div>
          ) : null}
          {oauth ? null : (
            <TextField
              label={t("Email address")}
              type="email"
              value={draft.address}
              readOnly={renew !== undefined}
              error={errors.address}
              placeholder="name@example.com"
              autoComplete="off"
              spellCheck={false}
              maxLength={254}
              onChange={(event) => change({ address: event.currentTarget.value })}
              onKeyDown={submitOnEnter}
            />
          )}
          {method === "password" ? (
            <div className={styles.list}>
              <PasswordField
                ref={appPassword}
                label={t("App password")}
                description={t("Stored on this computer. It is not shown again.")}
                error={errors.appPassword}
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                onKeyDown={submitOnEnter}
              />
              {appPasswordPage ? (
                <div>
                  <Button
                    variant="link"
                    size="sm"
                    startIcon={<ExternalLink className="icon-sm" />}
                    onClick={() => void openExternal(appPasswordPage).catch(() => undefined)}
                  >
                    {t("Open app password settings")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {services ? (
            <>
              <Switch
                label={t("Mail")}
                labelPosition="start"
                checked={draft.mail}
                disabled={busy}
                onCheckedChange={(mail) => change({ mail })}
              />
              <Switch
                label={t("Calendar")}
                labelPosition="start"
                checked={draft.calendar}
                disabled={busy}
                onCheckedChange={(calendar) => change({ calendar })}
              />
              {errors.services ? <InlineError>{errors.services}</InlineError> : null}
            </>
          ) : null}
          {linkShown ? (
            <div className={styles.list}>
              <PasswordField
                ref={calendarLink}
                label={
                  linkRequired ? t("Private calendar link") : t("Private calendar link (optional)")
                }
                description={linkHelp}
                descriptionVisible={method === "link"}
                error={errors.calendarLink}
                placeholder="https://"
                autoComplete="off"
                spellCheck={false}
                maxLength={4096}
                onKeyDown={submitOnEnter}
              />
              {provider === "gmail" ? (
                <div>
                  <Button
                    variant="link"
                    size="sm"
                    startIcon={<ExternalLink className="icon-sm" />}
                    onClick={() =>
                      void openExternal(GOOGLE_CALENDAR_SETTINGS).catch(() => undefined)
                    }
                  >
                    {t("Open Google Calendar settings")}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}
          {provider === "custom" && method === "password" && draft.mail ? (
            <Disclosure
              summary={t("Mail servers")}
              variant="row"
              chevron="end"
              open={serversOpen}
              onOpenChange={setServersOpen}
            >
              <div className={styles.form}>
                <div className={styles.server}>
                  <TextField
                    label={t("IMAP server")}
                    value={draft.imapHost}
                    placeholder={suggested.imapHost}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={253}
                    onChange={(event) => change({ imapHost: event.currentTarget.value })}
                    onKeyDown={submitOnEnter}
                  />
                  <TextField
                    label={t("IMAP port")}
                    numeric
                    value={draft.imapPort}
                    onChange={(event) => change({ imapPort: event.currentTarget.value })}
                    onKeyDown={submitOnEnter}
                  />
                </div>
                <div className={styles.server}>
                  <TextField
                    label={t("SMTP server")}
                    value={draft.smtpHost}
                    placeholder={suggested.smtpHost}
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={253}
                    onChange={(event) => change({ smtpHost: event.currentTarget.value })}
                    onKeyDown={submitOnEnter}
                  />
                  <TextField
                    label={t("SMTP port")}
                    numeric
                    value={draft.smtpPort}
                    onChange={(event) => change({ smtpPort: event.currentTarget.value })}
                    onKeyDown={submitOnEnter}
                  />
                </div>
                <Select
                  label={t("SMTP security")}
                  value={draft.smtpSecurity}
                  disabled={busy}
                  options={[
                    { value: "tls", label: "SSL/TLS" },
                    { value: "starttls", label: "STARTTLS" },
                  ]}
                  onValueChange={(value) =>
                    change({ smtpSecurity: value as AccountDraft["smtpSecurity"] })
                  }
                />
                {errors.servers ? <InlineError>{errors.servers}</InlineError> : null}
              </div>
            </Disclosure>
          ) : null}
        </FieldGroup>
        {waiting ? <SignInProgress waiting={waiting} onOpen={browser.open} /> : null}
        {browser.phase.kind === "failed" ? (
          <InlineError details={browser.phase.problem.details}>
            {browser.phase.problem.message}
          </InlineError>
        ) : null}
        {failure && halves ? (
          <div className={styles.list}>
            <ServiceStatusLine
              mail={
                failure.stage !== "calendar" || (services && draft.mail) ? halves.mail : undefined
              }
              calendar={calendarSent || failure.stage === "calendar" ? halves.calendar : undefined}
            />
            <InlineError>
              {accountFailureText(failure.code)} {t("Nothing was saved.")}
            </InlineError>
          </div>
        ) : null}
        {problem ? <InlineError details={problem.details}>{problem.message}</InlineError> : null}
      </div>
    </Modal>
  );
}
