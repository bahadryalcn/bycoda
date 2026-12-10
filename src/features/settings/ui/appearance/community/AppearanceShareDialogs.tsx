import { useEffect, useState } from "react";
import type { AppearanceSettings } from "../../useAppearanceSettings";
import { ImportAppearanceDialog } from "./ImportAppearanceDialog";
import { ShareAppearanceDialog } from "./ShareAppearanceDialog";
import {
  subscribeImportAppearance,
  subscribeShareAppearance,
  type ShareTarget,
} from "./shareBridge";

type ImportRequest = {
  id: number;
  initialInput: string;
};

/**
 * Mounts the Share and Import appearance dialogs outside tab `<Activity>` boundaries so any
 * Appearance tab can open them via `shareBridge`.
 */
export function AppearanceShareDialogs({ appearance }: { appearance: AppearanceSettings }) {
  const [shareTarget, setShareTarget] = useState<{ id: number; target: ShareTarget } | null>(null);
  const [importRequest, setImportRequest] = useState<ImportRequest | null>(null);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- subscribes to the module-level shareBridge events so any Appearance tab can open Share or Import dialogs.
  useEffect(() => {
    let seq = 0;
    const stopShare = subscribeShareAppearance((target) => {
      seq += 1;
      setImportRequest(null);
      setShareTarget({ id: seq, target });
    });
    const stopImport = subscribeImportAppearance((initialInput) => {
      seq += 1;
      setShareTarget(null);
      setImportRequest({ id: seq, initialInput: initialInput ?? "" });
    });
    return () => {
      stopShare();
      stopImport();
    };
  }, []);

  return (
    <>
      {shareTarget ? (
        <ShareAppearanceDialog
          key={shareTarget.id}
          target={shareTarget.target}
          onClose={() => setShareTarget(null)}
        />
      ) : null}
      {importRequest ? (
        <ImportAppearanceDialog
          key={importRequest.id}
          appearance={appearance}
          initialInput={importRequest.initialInput}
          onClose={() => setImportRequest(null)}
        />
      ) : null}
    </>
  );
}
