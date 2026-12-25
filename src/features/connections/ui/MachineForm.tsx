import { Code } from "../../../shared/ui/Code";
import { useId } from "react";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { ErrorNotice } from "../../../shared/ui/ErrorNotice";
import { InfoPopover } from "../../../shared/ui/InfoPopover";
import { ModalActions, ModalFooter } from "../../../shared/ui/Modal";
import { NumberField } from "../../../shared/ui/NumberField";
import { TextField } from "../../../shared/ui/TextField";
import { t } from "../../../shared/i18n";
import type { RemoteMachine } from "../model/protocol";

export type SshAddressField = "target" | "alternate";

export function sshAddressTitle(field: SshAddressField, hasBackup: boolean): string {
  return field === "target"
    ? t("Edit SSH address")
    : hasBackup
      ? t("Edit backup address")
      : t("Add backup address");
}

/** The SSH fields of the edit form. Port fields stay strings while typing. */
export interface SshDraft {
  name: string;
  target: string;
  port: string;
  remotePort: string;
  alternate: string;
}

export const EMPTY_SSH_DRAFT: SshDraft = {
  name: "",
  target: "",
  port: "",
  remotePort: "",
  alternate: "",
};

function SshHelp() {
  return (
    <InfoPopover label={t("Connection help")} width={360}>
      <p>
        {t("A hostname works too, such as a Mac's Bonjour name (")}
        <Code>{"user@MacBook-Pro.local"}</Code>
        {t(") or an alias from")} <Code>{"~/.ssh/config"}</Code>
        {t(". Then the address does not need editing when the IP changes.")}
      </p>
      <p>
        {t(
          "Saving a new address closes the current connection and connects to it. If this computer has not connected to that address before, SSH asks you here whether to trust its host key. The machine's projects, sessions and history stay linked to it. If the address turns out to be another machine, the change stays saved so you can fix it; nothing is installed there.",
        )}
      </p>
    </InfoPopover>
  );
}

function SshFields({
  draft,
  busy,
  suggestion,
  onChange,
}: {
  draft: SshDraft;
  busy: boolean;
  suggestion: string | undefined;
  onChange: (patch: Partial<SshDraft>) => void;
}) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <TextField
          autoFocus
          required
          disabled={busy}
          value={draft.target}
          onChange={(event) => onChange({ target: event.target.value })}
          placeholder={t("user@my-mac-mini or an SSH alias")}
          autoComplete="off"
          spellCheck={false}
          label={t("SSH address")}
          fieldClassName="min-w-0 flex-1"
        />
        {suggestion && (
          <Button
            stableWidth
            type="button"
            disabled={busy}
            onClick={() => onChange({ target: suggestion })}
            variant="ghost"
            className="self-start"
          >
            {t("Use {p0} instead of the IP", { p0: suggestion })}
          </Button>
        )}
      </div>
      <TextField
        disabled={busy}
        value={draft.name}
        onChange={(event) => onChange({ name: event.target.value })}
        placeholder={t("Optional, e.g. Home Mac mini")}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        label={t("Name (optional)")}
        fieldClassName="min-w-0 flex-1"
      />
      <NumberField
        disabled={busy}
        min={1}
        max={65535}
        name="hostPort"
        value={draft.remotePort}
        onChange={(event) => onChange({ remotePort: event.target.value })}
        label={t("Host port")}
        fieldClassName="min-w-0 flex-1"
      />
      <Disclosure
        size="sm"
        textSize="caption"
        tone="muted"
        summary={t("More options")}
        defaultOpen={Boolean(draft.alternate)}
      >
        <TextField
          disabled={busy}
          value={draft.alternate}
          onChange={(event) => onChange({ alternate: event.target.value })}
          placeholder={t("Optional, e.g. user@100.64.0.5 (Tailscale)")}
          autoComplete="off"
          spellCheck={false}
          label={t("Backup address (optional)")}
          fieldClassName="min-w-0 flex-1"
        />
        <div className="max-w-56">
          <NumberField
            disabled={busy}
            min={1}
            max={65535}
            value={draft.port}
            onChange={(event) => onChange({ port: event.target.value })}
            placeholder={t("From SSH config")}
            label={t("SSH port")}
            fieldClassName="min-w-0 flex-1"
          />
        </div>
      </Disclosure>
    </>
  );
}

/** Edits a saved SSH computer. The parent owns the draft, so closing the form keeps it. */
export function MachineForm({
  editing,
  addressField,
  draft,
  onDraftChange,
  suggestion,
  busy,
  error,
  saveLabel,
  onSubmit,
  onCancel,
}: {
  editing: RemoteMachine;
  addressField?: SshAddressField;
  draft: SshDraft;
  onDraftChange: (patch: Partial<SshDraft>) => void;
  suggestion: string | undefined;
  busy: boolean;
  error: string;
  saveLabel: "Save" | "Save and reconnect";
  onSubmit: () => void;
  onCancel: () => void;
}) {
  const formId = useId();
  // A failure is "reason" + blank line + "cause": the cause waits behind Details.
  const [errorReason = "", ...errorRest] = error.split("\n\n");
  const errorCause = errorRest.join("\n\n").trim();
  const title = addressField
    ? sshAddressTitle(addressField, Boolean(editing.ssh?.alternate))
    : t("Edit {p0}", { p0: editing.name });
  const editAction = saveLabel === "Save" ? t("Save") : t("Save and reconnect");
  return (
    <form
      key={editing.id}
      id={formId}
      aria-label={title}
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      {!addressField ? (
        <div className="flex justify-end">
          <SshHelp />
        </div>
      ) : null}
      {addressField ? (
        <div className="flex flex-col gap-2">
          <TextField
            autoFocus
            required={addressField === "target"}
            disabled={busy}
            value={draft[addressField]}
            onChange={(event) => onDraftChange({ [addressField]: event.target.value })}
            label={addressField === "target" ? t("SSH address") : t("Backup address")}
            placeholder={t("user@my-mac-mini or an SSH alias")}
            autoComplete="off"
            spellCheck={false}
          />
          {addressField === "alternate" && editing.ssh?.alternate && draft.alternate ? (
            <Button
              type="button"
              variant="ghost"
              className="self-start"
              disabled={busy}
              onClick={() => onDraftChange({ alternate: "" })}
            >
              {t("Remove backup address")}
            </Button>
          ) : null}
        </div>
      ) : (
        <SshFields draft={draft} busy={busy} suggestion={suggestion} onChange={onDraftChange} />
      )}
      {error && <ErrorNotice variant="banner" message={errorReason} detail={errorCause} />}
      <ModalFooter>
        <ModalActions>
          <Button stableWidth type="button" disabled={busy} onClick={onCancel} variant="ghost">
            {t("Cancel")}
          </Button>
          <Button
            loading={busy}
            loadingLabel={t("Saving…")}
            disabled={busy || !draft.target.trim()}
            disabledReason={!busy && !draft.target.trim() ? t("Enter an SSH target") : undefined}
            variant="primary"
            type="submit"
            form={formId}
          >
            {editAction}
          </Button>
        </ModalActions>
      </ModalFooter>
    </form>
  );
}
