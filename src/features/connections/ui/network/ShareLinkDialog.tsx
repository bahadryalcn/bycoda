import { useId, useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";
import { InlineError } from "../../../../shared/ui/InlineError";
import { Modal, ModalActions, ModalFooter } from "../../../../shared/ui/Modal";
import { Select } from "../../../../shared/ui/Select";
import type { RemoteMachine } from "../../model/protocol";
import { TunnelStartForm, useTunnelStart, type TunnelDraft } from "../TunnelStartForm";
import { issueCopy } from "../tunnelCopy";
import { entryKey } from "../usePairedDevices";
import { useTunnelSession } from "../useTunnelSession";

type ShareLinkDialogProps = {
  /** The computers a link can be shared from, this one first, by the name the page shows. */
  computers: { machine: RemoteMachine; name: string }[];
  /** What was typed for a computer; the page keeps it, so closing the dialog loses nothing. */
  draftFor: (machine: RemoteMachine) => TunnelDraft;
  onClose: () => void;
  onStarted: (machine: RemoteMachine) => void;
};

function ShareLinkForm({
  machine,
  name,
  draft,
  onClose,
  onStarted,
}: Pick<ShareLinkDialogProps, "onClose" | "onStarted"> & {
  machine: RemoteMachine;
  name: string;
  draft: TunnelDraft;
}) {
  const formId = useId();
  const session = useTunnelSession(machine, true);
  const { canStart, blockedReason, start } = useTunnelStart(session, draft, () =>
    onStarted(machine),
  );
  const { issue } = session.state;
  return (
    <>
      <TunnelStartForm
        session={session}
        draft={draft}
        machineLabel={name}
        formId={formId}
        onStart={start}
      />
      {issue ? <InlineError>{issueCopy(issue, session.remoteName)}</InlineError> : null}
      <ModalFooter>
        <ModalActions>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            type="submit"
            form={formId}
            variant="primary"
            loading={session.state.pending && session.action === "start"}
            disabled={!canStart}
            disabledReason={blockedReason}
          >
            {t("Share")}
          </Button>
        </ModalActions>
      </ModalFooter>
    </>
  );
}

/** Puts a web app or a whole computer on the internet behind a link. */
export function ShareLinkDialog({ computers, draftFor, onClose, onStarted }: ShareLinkDialogProps) {
  useLocale();
  const [selectedId, setSelectedId] = useState(computers[0]?.machine.id);
  const selected = computers.find(({ machine }) => machine.id === selectedId) ?? computers[0];
  if (!selected) return null;
  return (
    <Modal title={t("Share a link")} size="md" fitViewport fieldEscape="field" onClose={onClose}>
      <div className="flex flex-col gap-4">
        {computers.length > 1 ? (
          <Select
            controlWidth="fill"
            label={t("Computer")}
            value={selected.machine.id}
            onValueChange={setSelectedId}
            options={computers.map(({ machine, name }) => ({ value: machine.id, label: name }))}
          />
        ) : null}
        <ShareLinkForm
          key={entryKey(selected.machine)}
          machine={selected.machine}
          name={selected.name}
          draft={draftFor(selected.machine)}
          onClose={onClose}
          onStarted={onStarted}
        />
      </div>
    </Modal>
  );
}
