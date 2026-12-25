import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { errorText } from "../../../../shared/lib/errors";
import { Button } from "../../../../shared/ui/Button";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { ErrorNotice } from "../../../../shared/ui/ErrorNotice";
import { PasswordField } from "../../../../shared/ui/PasswordField";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { accountDeviceInfo } from "../../../account";
import type { AccountPairPlan } from "../../model/accountDesktopPairing";
import { planWithUser, readAddEntry } from "../../model/addEntry";
import { sanitizeConnectionError } from "../../model/connectionReason";
import { connectMachine } from "../../model/connections";
import { redeemConnectScheme } from "../../model/connectSchemePairing";
import { isLocalSyncMachine } from "../../model/localSync";
import { addWay, type DiscoveredMachine, type SshAddPlan } from "../../model/machineCandidates";
import { pairingProblem, type AddProblem } from "../../model/pairingProblem";
import type { RemoteMachine } from "../../model/protocol";
import { AccountPairDialog } from "../AccountPairDialog";
import { DiscoveredMachines, MatchingMachines } from "../DiscoveredMachines";
import { useDiscoveredMachines } from "../useDiscoveredMachines";
import { CopyComputerLink } from "./CopyComputerLink";
import type { AddDeviceDraft } from "./useAddDeviceDraft";

function Problem({ problem }: { problem: AddProblem | undefined }) {
  return problem ? (
    <ErrorNotice variant="banner" message={problem.title} detail={problem.details} />
  ) : null;
}

/** Asked only for a found computer whose SSH user name nothing here knows. */
function UserNameStep({
  draft: { values, patch },
  asking,
  busy,
  onAddSsh,
}: {
  draft: AddDeviceDraft;
  asking: { plan: SshAddPlan; user: string };
  busy: boolean;
  onAddSsh: (plan: SshAddPlan) => void;
}) {
  const { plan, user } = asking;
  return (
    <form
      className="flex min-w-0 flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const ready = planWithUser(plan, user);
        if (ready) onAddSsh(ready);
        else
          patch({
            error: { title: t("Enter the user name you sign in with on {p0}.", { p0: plan.name }) },
          });
      }}
    >
      <TextField
        autoFocus
        disabled={busy}
        label={t("User name on {p0}", { p0: plan.name })}
        value={user}
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) =>
          patch({ asking: { plan, user: event.target.value }, error: undefined })
        }
      />
      <Problem problem={values.error} />
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={() => patch({ asking: undefined, error: undefined })}
        >
          {t("Back")}
        </Button>
        <Button type="submit" variant="primary" disabled={busy || !user.trim()}>
          {t("Connect")}
        </Button>
      </div>
    </form>
  );
}

function HostUrlForm({
  draft: { values, patch },
  busy,
  connecting,
  onConnect,
}: {
  draft: AddDeviceDraft;
  busy: boolean;
  connecting: boolean;
  onConnect: () => void;
}) {
  return (
    <form
      className="flex min-w-0 flex-col gap-3 pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        onConnect();
      }}
    >
      <TextField
        type="url"
        autoComplete="url"
        spellCheck={false}
        disabled={busy}
        label={t("Host URL")}
        value={values.url}
        onChange={(event) => patch({ url: event.target.value, urlError: undefined })}
      />
      <PasswordField
        autoComplete="off"
        disabled={busy}
        label={t("Device token")}
        value={values.token}
        onChange={(event) => patch({ token: event.target.value, urlError: undefined })}
      />
      <Problem problem={values.urlError} />
      <Button
        stableWidth
        type="submit"
        className="self-end"
        loading={connecting}
        disabled={busy || !values.url.trim() || !values.token}
        disabledReason={
          busy
            ? t("Working…")
            : !values.url.trim()
              ? t("Enter the Host URL")
              : !values.token
                ? t("Enter the device token")
                : undefined
        }
      >
        {t("Connect")}
      </Button>
    </form>
  );
}

/**
 * Add another computer: pick one the app found, or paste a link or address. The app decides how to
 * connect; a found computer it cannot reach on its own asks for a link copied there.
 */
export function AddComputerTab({
  machines,
  draft,
  busy,
  connecting,
  onConnecting,
  onAddSsh,
  onAdded,
}: {
  machines: RemoteMachine[];
  draft: AddDeviceDraft;
  busy: boolean;
  /** Which form is pairing now. The dialog owns it, since it cannot close meanwhile. */
  connecting: "entry" | "url" | undefined;
  onConnecting: (form: "entry" | "url" | undefined) => void;
  onAddSsh: (plan: SshAddPlan) => void;
  onAdded: (machine: RemoteMachine) => void;
}) {
  useLocale();
  const discovery = useDiscoveredMachines(machines, true);
  const [pairing, setPairing] = useState<AccountPairPlan>();
  const { values, patch } = draft;
  const local = machines.find(isLocalSyncMachine);
  const blocked = busy || connecting !== undefined;

  const added = (machine: RemoteMachine) => {
    draft.clear();
    onAdded(machine);
  };

  const add = (machine: DiscoveredMachine) => {
    const next = addWay(machine);
    if (next.way === "account") return setPairing(next.plan);
    if (next.way === "link")
      return patch({ linkFor: machine.name, entry: "", plan: undefined, error: undefined });
    if (next.needsUser) return patch({ asking: { plan: next.plan, user: "" }, error: undefined });
    onAddSsh(next.plan);
  };

  const connectEntry = () => {
    const entry = readAddEntry(values.entry, values.plan);
    if (entry.kind === "problem") return patch({ error: entry.problem });
    if (entry.kind === "ssh") return onAddSsh(entry.plan);
    if (entry.kind === "url")
      return patch({ url: entry.url, entry: "", linkFor: undefined, advancedOpen: true });
    const { payload } = entry;
    patch({ error: undefined });
    onConnecting("entry");
    void accountDeviceInfo()
      .then(({ name }) =>
        redeemConnectScheme(payload, {
          localEnvironmentId: local?.environmentId,
          deviceName: name,
        }),
      )
      .then(added, (reason) => patch({ error: pairingProblem(reason, payload.name, "link") }))
      .finally(() => onConnecting(undefined));
  };

  const connectUrl = () => {
    patch({ urlError: undefined });
    onConnecting("url");
    void connectMachine("", values.url.trim(), values.token)
      .then(added, (reason) =>
        patch({
          urlError: {
            title: t("Could not connect. Check the URL and the token, then try again."),
            details: sanitizeConnectionError(errorText(reason)),
          },
        }),
      )
      .finally(() => onConnecting(undefined));
  };

  if (values.asking)
    return <UserNameStep draft={draft} asking={values.asking} busy={busy} onAddSsh={onAddSsh} />;

  const { linkFor } = values;
  return (
    <div className="flex min-w-0 flex-col gap-4">
      {linkFor ? (
        <Text as="p" tone="primary" wrap="anywhere">
          {t(
            "On {p0}, open Settings, Devices & sharing, Add device in bycoda and choose Copy link to add this computer elsewhere. Paste the link here.",
            { p0: linkFor },
          )}
        </Text>
      ) : (
        <DiscoveredMachines discovery={discovery} busy={blocked} onAdd={add} />
      )}

      <div className="flex min-w-0 flex-col gap-3">
        <form
          className="flex min-w-0 flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            connectEntry();
          }}
        >
          <TextField
            key={linkFor ?? ""}
            autoFocus={Boolean(linkFor)}
            fieldSize="sm"
            label={t("Connect link or address")}
            placeholder={t("Paste a link or type user@host")}
            value={values.entry}
            disabled={blocked}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            fieldClassName="min-w-0 flex-[1_1_16rem]"
            onChange={(event) => patch({ entry: event.target.value, error: undefined })}
          />
          <Button
            stableWidth
            type="submit"
            variant="primary"
            loading={connecting === "entry"}
            disabled={blocked || !values.entry.trim()}
            disabledReason={
              blocked
                ? t("Working…")
                : !values.entry.trim()
                  ? t("Paste a link or type user@host")
                  : undefined
            }
          >
            {t("Connect")}
          </Button>
        </form>
        <Problem problem={values.error} />
        {linkFor || values.entry.includes("://") ? null : (
          <MatchingMachines
            machines={discovery.machines}
            query={values.entry}
            busy={blocked}
            onAdd={add}
          />
        )}
      </div>

      {linkFor ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          disabled={blocked}
          disabledReason={blocked ? t("Working…") : undefined}
          onClick={() => patch({ linkFor: undefined, error: undefined })}
        >
          {t("Back")}
        </Button>
      ) : (
        <>
          {local ? <CopyComputerLink machine={local} /> : null}
          <Disclosure
            variant="compact"
            open={values.advancedOpen}
            onOpenChange={(advancedOpen) => patch({ advancedOpen })}
            summary={t("Advanced")}
          >
            <HostUrlForm
              draft={draft}
              busy={blocked}
              connecting={connecting === "url"}
              onConnect={connectUrl}
            />
          </Disclosure>
        </>
      )}

      {pairing ? (
        <AccountPairDialog
          plan={pairing}
          onClose={() => setPairing(undefined)}
          onPaired={(machine) => {
            setPairing(undefined);
            added(machine);
          }}
        />
      ) : null}
    </div>
  );
}
