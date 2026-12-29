import { useState, useSyncExternalStore } from "react";
import { t, useFormat, useLocale } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Modal } from "../../../shared/ui/Modal";
import { Row } from "../../../shared/ui/settings";
import { Text } from "../../../shared/ui/Text";
import { dataTransfers } from "../model/transfers";
import { SharingDetailsView, sharingTitle } from "./SharingDetailsView";

function SharingHistoryDialog({ close }: { close: () => void }) {
  const history = useSyncExternalStore(dataTransfers.subscribeHistory, dataTransfers.history);
  const format = useFormat();
  return (
    <Modal
      title={t("Data sharing history")}
      description={t(
        "Keeps the latest 30 receipts on this computer. File previews stay available only for the 5 most recent entries in the sending window during this session.",
      )}
      onClose={close}
      size="md"
      fitViewport
    >
      {history.length === 0 ? (
        <EmptyState size="inline" description={t("No data has been sent yet.")} />
      ) : (
        <div className="grid gap-2">
          {history.map((item) => (
            <Disclosure
              key={item.id}
              variant="card"
              chevron="end"
              summary={
                <span className="grid min-w-0 gap-1">
                  <Text>{sharingTitle(item.kind)}</Text>
                  <Text size="caption" tone="secondary">
                    {format.formatDate(item.sentAt, { dateStyle: "medium", timeStyle: "short" })}
                  </Text>
                </span>
              }
            >
              <SharingDetailsView
                {...item}
                unavailableFilesNote={t(
                  "File preview is unavailable. Previews are not saved and stay available only for the 5 most recent entries in the sending window during this session.",
                )}
              />
            </Disclosure>
          ))}
        </div>
      )}
    </Modal>
  );
}

export function SharingHistorySetting() {
  useLocale();
  const [open, setOpen] = useState(false);
  return (
    <Row id="data-sharing-history" label={t("Data sharing history")}>
      <Button variant="secondary" size="sm" onClick={() => setOpen(true)}>
        {t("View history")}
      </Button>
      {open && <SharingHistoryDialog close={() => setOpen(false)} />}
    </Row>
  );
}
