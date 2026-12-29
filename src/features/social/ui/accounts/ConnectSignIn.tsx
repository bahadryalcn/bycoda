import { useId, useState } from "react";
import { accountCapabilities } from "../../../../integrations/social/capabilities";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { Checkbox } from "../../../../shared/ui/Checkbox";
import { FieldGroup } from "../../../../shared/ui/FieldGroup";
import { Heading } from "../../../../shared/ui/Heading";
import { InlineMessage } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions } from "../../../../shared/ui/Modal";
import { RadioGroup } from "../../../../shared/ui/RadioGroup";
import { Select } from "../../../../shared/ui/Select";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import type { HostProject } from "../../../connections/public/protocol";
import {
  SOCIAL_BROWSER_ACCOUNT_TYPES,
  SOCIAL_PLATFORM_NAMES,
  type SocialAccount,
  type SocialPlatform,
} from "../../model/social";
import type { SocialClient } from "../../model/socialClient";
import { PlatformMark } from "../common/PlatformIcon";
import type { SocialScreenProps } from "../shell/screens";
import { everydayOperations, signInOperations } from "./connectionPermissions";
import {
  accountTypesFor,
  connectionMethods,
  defaultConnectionMethod,
  hostConnection,
  newAccountName,
  unfinishedAccount,
  type ConnectionMethod,
} from "./connectOptions";
import { BlueskyConnect } from "./platform/BlueskyConnect";
import { TelegramChannelConnect } from "./platform/TelegramChannelConnect";
import { SignInStatus } from "./SignInStatus";
import { canCreateAccount } from "./signupModel";
import { useAccountSignIn } from "./useAccountSignIn";
import { useOauthAvailability } from "./useOauthAvailability";

export type ConnectSignInProps = {
  client: SocialClient;
  platform: SocialPlatform;
  accounts: readonly SocialAccount[];
  projects: HostProject[];
  initialProjectId?: string;
  onBack(): void;
  onClose(): void;
  onChanged(): void;
  onSignup(accountType: string, projectIds: string[]): void;
  onNavigate: SocialScreenProps["onNavigate"];
};

function accountTypeText(id: string): string {
  switch (id) {
    case "member":
      return t("Personal account");
    case "professional":
      return t("Professional account");
    case "page":
    case "organization":
      return t("Page");
    case "channel":
      return t("Channel");
    case "public_profile":
      return t("Public profile");
    case "business":
      return t("Business");
    case "bot":
      return t("Bot");
    default:
      return id;
  }
}

function methodText(method: ConnectionMethod): string {
  switch (method) {
    case "api":
      return t("Official sign-in");
    case "browser":
      return t("Browser window");
    case "token":
      return t("Token on this computer");
  }
}

/**
 * Signs in to a new account of one platform. Everything has a default, so one press creates the
 * record and starts the sign-in; the dialog follows it and ends in "Connected as …". Closing it
 * earlier leaves the record under "Not connected", and the next attempt uses it again.
 */
export function ConnectSignIn({
  client,
  platform,
  accounts,
  projects,
  initialProjectId,
  onBack,
  onClose,
  onChanged,
  onSignup,
  onNavigate,
}: ConnectSignInProps) {
  const formId = useId();
  const name = SOCIAL_PLATFORM_NAMES[platform];
  const methods = connectionMethods(platform);
  const appConfigured = useOauthAvailability(client)?.[platform]?.configured;
  const [pickedMethod, setPickedMethod] = useState<ConnectionMethod>();
  const preferred = defaultConnectionMethod(platform);
  // An official sign-in that cannot start here is not the way to begin while another one can.
  const method =
    pickedMethod ??
    (preferred === "api" && appConfigured === false && methods.includes("browser")
      ? "browser"
      : preferred);
  const types = accountTypesFor(platform, method);
  const [pickedType, setPickedType] = useState("");
  const accountType = types.includes(pickedType) ? pickedType : (types[0] ?? "");
  const [picked, setPicked] = useState<string[]>(() =>
    initialProjectId
      ? [initialProjectId]
      : projects.length === 1
        ? projects.map((project) => project.id)
        : [],
  );
  const [scope, setScope] = useState<"post" | "everyday">("post");
  const [billing, setBilling] = useState<NonNullable<SocialAccount["xApiProduct"]>>("pay-per-use");
  const [resourceId, setResourceId] = useState("");
  // Records made here are not in `accounts` until the list is read again.
  const [created, setCreated] = useState<SocialAccount[]>([]);
  const [connectedId, setConnectedId] = useState<string>();

  const connected = (accountId: string) => {
    setConnectedId(accountId);
    onChanged();
  };
  const signIn = useAccountSignIn({ client, disabled: false, onConnected: connected });
  const appMissing = method === "api" && (signIn.appMissing || appConfigured === false);

  const locked = signIn.busy || signIn.pending;
  const lockedReason = t("Finish the sign-in or stop it first.");
  const isOrganization = platform === "linkedin" && accountType === "organization";
  const usesX = platform === "x" && method === "api";
  const ownForm =
    method === "token" &&
    (platform === "bluesky" || (platform === "telegram" && accountType === "channel"));
  const blockedReason = !isOrganization
    ? undefined
    : method === "api" && !/^\d+$/.test(resourceId.trim())
      ? t("Enter the organization ID first.")
      : !resourceId.trim()
        ? t("Enter the LinkedIn Page ID or URL first.")
        : undefined;

  /** The record to sign in: an unfinished one of the same kind, or a new one. */
  const prepare = async (): Promise<SocialAccount> => {
    const connection = hostConnection(platform, method);
    const known = [...created, ...accounts.filter(({ id }) => !created.some((a) => a.id === id))];
    const again = unfinishedAccount(known, {
      platform,
      accountType: accountType as SocialAccount["accountType"],
      connection,
    });
    if (!again) {
      const account = await client.request<SocialAccount>("accounts.create", {
        platform,
        name: newAccountName(platform, known),
        accountType,
        connection,
        projectIds: picked,
        ...(usesX ? { xApiProduct: billing } : {}),
      });
      setCreated((current) => [...current, account]);
      return account;
    }
    // The projects and billing on screen are the owner's choice for this attempt.
    let account = again;
    for (const project of projects) {
      const has = (account.grants[project.id]?.length ?? 0) > 0;
      if (has === picked.includes(project.id)) continue;
      account = await client.request<SocialAccount>("accounts.grants", {
        accountId: account.id,
        projectId: project.id,
        permissions: has ? [] : ["read", "draft"],
      });
    }
    if (usesX && account.xApiProduct !== billing)
      account = await client.request<SocialAccount>("x.api.setProduct", {
        accountId: account.id,
        product: billing,
      });
    setCreated((current) => [...current.filter(({ id }) => id !== account.id), account]);
    return account;
  };
  const prepareId = async () => (await prepare()).id;

  const start = () => {
    if (locked || blockedReason || appMissing) return;
    setPickedMethod(method);
    if (method === "browser") void signIn.startBrowser(prepareId, resourceId.trim() || undefined);
    else if (method === "token") void signIn.startToken(prepareId);
    else
      void signIn.startOAuth(async () => {
        const account = await prepare();
        const capabilities = accountCapabilities(account);
        const chosen =
          scope === "everyday" ? everydayOperations(capabilities) : ["publish" as const];
        return {
          accountId: account.id,
          request: {
            resourceId: isOrganization ? resourceId.trim() : undefined,
            operations: signInOperations(account, capabilities, chosen),
          },
        };
      });
  };
  const chooseMethod = (next: ConnectionMethod) => {
    signIn.reset();
    setPickedMethod(next);
  };

  if (connectedId) {
    const account = accounts.find(({ id, connected: ready }) => ready && id === connectedId);
    return (
      <Modal
        title={t("Connect account")}
        onClose={onClose}
        size="md"
        motion="none"
        footer={
          <ModalActions>
            <Button
              variant="ghost"
              onClick={() => onNavigate("rules", { view: "ai", accountId: connectedId })}
            >
              {t("Choose what AI may do")}
            </Button>
            <Button variant="primary" onClick={onClose}>
              {t("Done")}
            </Button>
          </ModalActions>
        }
      >
        <div className="social-connected" role="status">
          <PlatformMark platform={platform} size="lg" />
          <div>
            <Heading size="item">
              {account
                ? t("Connected as {p0}", { p0: account.name })
                : t("{p0} is connected", { p0: name })}
            </Heading>
            <Text as="p" tone="secondary">
              {t("AI only prepares drafts for this account until you allow more.")}
            </Text>
          </div>
        </div>
      </Modal>
    );
  }

  const signupType = (SOCIAL_BROWSER_ACCOUNT_TYPES[platform] as readonly string[]).includes(
    accountType,
  )
    ? accountType
    : (SOCIAL_BROWSER_ACCOUNT_TYPES[platform][0] ?? accountType);

  return (
    <Modal
      title={t("Connect {p0}", { p0: name })}
      onClose={onClose}
      motion="none"
      // The browser window belongs to this dialog: closing it by accident would lose the sign-in.
      closeDisabled={signIn.starting || (signIn.pending && signIn.flow?.kind === "browser")}
      size="md"
      footer={
        <ModalActions
          start={
            <Button
              variant="ghost"
              disabled={locked}
              disabledReason={lockedReason}
              onClick={onBack}
            >
              {t("Back")}
            </Button>
          }
        >
          {signIn.pending ? (
            <Button
              variant="secondary"
              loading={signIn.stopping}
              onClick={() => void signIn.stop()}
            >
              {t("Stop")}
            </Button>
          ) : ownForm ? null : (
            <Button
              type="submit"
              form={formId}
              variant="primary"
              loading={signIn.starting}
              disabled={Boolean(blockedReason) || appMissing}
              disabledReason={
                blockedReason ??
                t("{p0} needs its own app set up on this computer before this sign-in works.", {
                  p0: name,
                })
              }
            >
              {method === "token" ? t("Connect") : t("Sign in")}
            </Button>
          )}
        </ModalActions>
      }
    >
      <div className="social-connect-form">
        {methods.length > 1 ? (
          <RadioGroup
            label={t("How to sign in")}
            name={`${formId}-method`}
            variant="inline"
            value={method}
            disabled={locked}
            options={methods.map((item) => ({ value: item, label: methodText(item) }))}
            onValueChange={(value) => chooseMethod(value as ConnectionMethod)}
          />
        ) : null}
        {appMissing ? (
          <InlineMessage
            tone="warning"
            action={
              methods.includes("browser")
                ? { label: t("Use a browser window"), onClick: () => chooseMethod("browser") }
                : undefined
            }
          >
            {t("{p0} needs its own app set up on this computer before this sign-in works.", {
              p0: name,
            })}
          </InlineMessage>
        ) : null}
        {types.length > 1 ? (
          <Select
            label={t("Account type")}
            value={accountType}
            disabled={locked}
            options={types.map((item) => ({ value: item, label: accountTypeText(item) }))}
            onValueChange={setPickedType}
          />
        ) : null}
        {projects.length ? (
          <FieldGroup
            legend={t("Used by")}
            layout="row"
            gap="sm"
            description={
              picked.length ? undefined : t("AI works with it only in the projects you choose.")
            }
            descriptionVisible
          >
            {projects.map((project) => (
              <Checkbox
                key={project.id}
                size="secondary"
                label={project.name}
                checked={picked.includes(project.id)}
                disabled={locked}
                disabledReason={lockedReason}
                onChange={(event) =>
                  setPicked(
                    event.target.checked
                      ? [...picked, project.id]
                      : picked.filter((id) => id !== project.id),
                  )
                }
              />
            ))}
          </FieldGroup>
        ) : null}
        <form
          id={formId}
          className="social-connect-form"
          hidden={ownForm}
          onSubmit={(event) => {
            event.preventDefault();
            start();
          }}
        >
          {method === "api" ? (
            <RadioGroup
              label={t("It may")}
              name={`${formId}-scope`}
              variant="list"
              value={scope}
              disabled={locked}
              options={[
                { value: "post", label: t("Post") },
                {
                  value: "everyday",
                  label: t("Post, answer and measure"),
                  description: t(
                    "{p0} can refuse this when its app was not approved for more than posting.",
                    { p0: name },
                  ),
                },
              ]}
              onValueChange={(value) => setScope(value as "post" | "everyday")}
            />
          ) : null}
          {usesX ? (
            <Select
              label={t("X API billing")}
              value={billing}
              disabled={locked}
              description={t(
                "X charges per returned item and per write. A post costs $0.015, or $0.20 with a link. Enterprise uses your X agreement.",
              )}
              options={[
                { value: "pay-per-use", label: t("Pay per use") },
                { value: "enterprise", label: "Enterprise" },
              ]}
              onValueChange={(value) => setBilling(value as typeof billing)}
            />
          ) : null}
          {isOrganization ? (
            <TextField
              label={method === "api" ? t("Organization ID") : t("LinkedIn Page ID or URL")}
              numeric={method === "api"}
              value={resourceId}
              disabled={locked}
              onChange={(event) => setResourceId(event.currentTarget.value)}
            />
          ) : null}
        </form>
        {method === "token" && platform === "bluesky" ? (
          <BlueskyConnect
            client={client}
            account={{ connected: false }}
            prepare={prepareId}
            disabled={false}
            onConnected={connected}
          />
        ) : ownForm ? (
          <TelegramChannelConnect
            client={client}
            prepare={prepareId}
            disabled={false}
            onConnected={connected}
          />
        ) : null}
        <SignInStatus
          signIn={{ ...signIn, appMissing: false }}
          platform={platform}
          disabled={false}
        />
        {canCreateAccount(platform, "browser") && !signIn.pending ? (
          <div className="social-tag-line">
            <Text as="span" size="caption" tone="secondary">
              {t("No account yet?")}
            </Text>
            <Button
              variant="link"
              size="sm"
              disabled={locked}
              disabledReason={lockedReason}
              onClick={() => onSignup(signupType, picked)}
            >
              {t("Create one")}
            </Button>
          </div>
        ) : null}
      </div>
    </Modal>
  );
}
