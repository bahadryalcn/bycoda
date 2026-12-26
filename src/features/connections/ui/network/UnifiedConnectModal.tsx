import { useState } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Modal } from "../../../../shared/ui/Modal";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { isLocalSyncMachine } from "../../model/localSync";
import type { SshAddPlan } from "../../model/machineCandidates";
import type { RemoteMachine } from "../../model/protocol";
import { AddComputerTab } from "./AddComputerTab";
import { AddPhoneTab } from "./AddPhoneTab";
import { ShareComputerTab } from "./ShareComputerTab";
import type { AddDeviceDraft } from "./useAddDeviceDraft";
import "./connect-modal.css";

export type UnifiedConnectTab = "computer" | "phone" | "share";

export type UnifiedConnectModalProps = {
  machines: RemoteMachine[];
  /** From `useAddDeviceDraft()` in the page, so typed input and an SSH failure survive closing. */
  draft: AddDeviceDraft;
  initialTab?: UnifiedConnectTab;
  /** Phone tab: the computer the phone connects to. Defaults to this computer. */
  initialMachineId?: string;
  busy?: boolean;
  onClose: () => void;
  /** Start SSH setup with a checked address. The page owns the job and its prompts. */
  onAddSsh: (plan: SshAddPlan) => void;
  /** A computer was paired and saved through the account, a link or a Host URL. */
  onAdded: (machine: RemoteMachine) => void;
  onPhonePaired?: () => void;
};

/** Add device: the one place to add a computer or a phone, or to add this computer elsewhere. */
export function UnifiedConnectModal({
  machines,
  draft,
  initialTab = "computer",
  initialMachineId,
  busy = false,
  onClose,
  onAddSsh,
  onAdded,
  onPhonePaired,
}: UnifiedConnectModalProps) {
  useLocale();
  const [tab, setTab] = useState<UnifiedConnectTab>(initialTab);
  const [connecting, setConnecting] = useState<"entry" | "url">();
  const ordered = [...machines].sort(
    (a, b) => Number(isLocalSyncMachine(b)) - Number(isLocalSyncMachine(a)),
  );
  return (
    <Modal
      title={t("Add device")}
      size="md"
      fitViewport
      fieldEscape="field"
      closeDisabled={busy || connecting !== undefined}
      onClose={onClose}
    >
      <Tabs value={tab} onValueChange={setTab}>
        <TabList label={t("What to connect")}>
          <Tab value="computer">{t("Computer")}</Tab>
          <Tab value="phone">{t("Phone")}</Tab>
          <Tab value="share">{t("Share this computer")}</Tab>
        </TabList>
        <TabPanel value="computer" tabIndex={-1}>
          <div className="connect-modal pt-4 pb-2">
            <AddComputerTab
              machines={machines}
              draft={draft}
              busy={busy}
              connecting={connecting}
              onConnecting={setConnecting}
              onAddSsh={onAddSsh}
              onAdded={onAdded}
            />
          </div>
        </TabPanel>
        <TabPanel value="phone" tabIndex={-1}>
          <div className="connect-modal pt-4 pb-2">
            <AddPhoneTab
              machines={ordered}
              initialMachine={ordered.find((entry) => entry.id === initialMachineId) ?? ordered[0]}
              onClose={onClose}
              onPaired={onPhonePaired}
            />
          </div>
        </TabPanel>
        <TabPanel value="share" tabIndex={-1}>
          <div className="connect-modal pt-4 pb-2">
            <ShareComputerTab machine={machines.find(isLocalSyncMachine)} />
          </div>
        </TabPanel>
      </Tabs>
    </Modal>
  );
}
