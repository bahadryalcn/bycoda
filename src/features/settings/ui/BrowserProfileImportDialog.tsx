import { useState } from "react";
import { t } from "../../../shared/i18n";
import { Button } from "../../../shared/ui/Button";
import { CopyButton } from "../../../shared/ui/CopyButton";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { EmptyState } from "../../../shared/ui/EmptyState";
import { Modal, ModalActions } from "../../../shared/ui/Modal";
import { RadioGroup } from "../../../shared/ui/RadioGroup";
import { InlineError } from "../../../shared/ui/InlineError";
import { LoadingText } from "../../../shared/ui/LoadingText";
import { Text } from "../../../shared/ui/Text";

export type BrowserImportSource = {
  id: string;
  browser: string;
  browserName: string;
  profileName: string;
  isDefault: boolean;
};

/** Internal page where a Chromium browser lets the owner enable local remote debugging. */
export function remoteDebuggingUrl(browser: string): string | undefined {
  switch (browser) {
    case "chrome":
    case "chromium":
    case "helium":
      return "chrome://inspect/#remote-debugging";
    case "edge":
      return "edge://inspect/#remote-debugging";
    case "brave":
      return "brave://inspect/#remote-debugging";
    case "vivaldi":
      return "vivaldi://inspect/#remote-debugging";
    case "opera":
    case "opera-gx":
      return "opera://inspect/#remote-debugging";
    default:
      return undefined;
  }
}

/**
 * Which installed browser profile to import; the default browser's profile is preselected.
 * `sources` is undefined while detection runs; `error` is the Host's refusal, never "none found".
 */
export function BrowserProfileImportDialog({
  sources,
  error,
  onRetry,
  onImport,
  onFile,
  onClose,
}: {
  sources: BrowserImportSource[] | undefined;
  error?: string;
  onRetry: () => void;
  onImport: (source: BrowserImportSource) => void;
  onFile: () => void;
  onClose: () => void;
}) {
  const [picked, setChoice] = useState<string>();
  const choice = picked ?? (sources?.find(({ isDefault }) => isDefault) ?? sources?.[0])?.id;
  const selected = sources?.find(({ id }) => id === choice);
  const inspectUrl = selected ? remoteDebuggingUrl(selected.browser) : undefined;
  return (
    <Modal
      title={t("Import browser profile")}
      size="sm"
      onClose={onClose}
      footerStart={
        <Button variant="ghost" onClick={onFile}>
          {t("From file…")}
        </Button>
      }
      footer={
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!selected}
            disabledReason={t("Choose a profile to import.")}
            onClick={() => selected && onImport(selected)}
          >
            {t("Import")}
          </Button>
        </ModalActions>
      }
    >
      {error ? (
        <InlineError details={error} retry={{ onRetry }}>
          {t("Could not look for browsers on this computer.")}
        </InlineError>
      ) : !sources ? (
        <LoadingText>{t("Looking for browsers…")}</LoadingText>
      ) : sources.length === 0 ? (
        <EmptyState
          size="inline"
          description={t("No supported browser profile was found on this computer.")}
        />
      ) : (
        <>
          <RadioGroup
            label={t("Browser profile to import")}
            variant="list"
            value={choice}
            onValueChange={setChoice}
            options={sources.map((source) => ({
              value: source.id,
              label: `${source.browserName} – ${source.profileName}`,
              description: source.isDefault ? t("Default browser") : undefined,
            }))}
          />
          {selected && inspectUrl && (
            <div className="mt-3">
              <Disclosure variant="compact" textSize="caption" summary={t("How it works")}>
                <div className="grid gap-1.5 pt-1">
                  <Text as="p" size="caption" tone="secondary" leading="normal">
                    {t(
                      "For protected profiles (such as Chrome or Edge on Windows), open {p0} in {p1}, enable remote debugging, and keep {p1} open while importing.",
                      { p0: inspectUrl, p1: selected.browserName },
                    )}
                  </Text>
                  <div>
                    <CopyButton
                      size="xs"
                      variant="ghost"
                      label={t("Copy URL")}
                      text={inspectUrl}
                      resetKeys={[inspectUrl]}
                    />
                  </div>
                </div>
              </Disclosure>
            </div>
          )}
        </>
      )}
    </Modal>
  );
}
