import { surfaceAttributes } from "../../../shared/ui/Surface";
import { Text } from "../../../shared/ui/Text";
import { Fragment, useId, useState, type ReactNode } from "react";
import { t, useLocale, useT } from "../../../shared/i18n";
import { Tooltip } from "../../../shared/ui/Tooltip";
import { Disclosure } from "../../../shared/ui/Disclosure";
import { Button } from "../../../shared/ui/Button";
import { ActionHost } from "../../../shared/ui/ActionHost";
import { ArrowDownCircle, Star } from "../../../shared/ui/icons";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { Toggle } from "../../../shared/ui/settings";
import type { ProviderAuthState } from "./providerStatus";
import { useGrokSignInState } from "./providerStatus";

/** Ink of the auth line: a warning for a sign-in or quota problem, danger when exhausted or critically low. */
function authMetaTone(auth: ProviderAuthState | null) {
  const tone = auth?.tone;
  if (tone === "exhausted" || (tone === "low" && auth?.critical)) return "danger";
  if (tone === "signedOut" || tone === "low") return "warning";
  return "secondary";
}

/** Everything the list needs to draw one provider, resolved by the page. */
export type ProviderListEntry = {
  harness: HarnessId;
  /** The CLI was found on this machine. */
  available: boolean;
  /**
   * No probe has answered for this CLI, so it is neither installed nor missing: still `checking`,
   * or `unchecked` once the checks ended without an answer.
   */
  unknown?: "checking" | "unchecked";
  isDefault: boolean;
  inPicker: boolean;
  pickerFeedback?: ReactNode;
  /** Hidden for every project, so a project cannot turn it back on. */
  pickerLocked: boolean;
  /** Installed version, once a version check has run. */
  version?: string;
  updateAvailable: boolean;
  auth: ProviderAuthState | null;
  accountSummary?: string;
};

/** The one-line summary under a provider's name: version, sign-in and picker state. */
export function providerMetaLine(entry: ProviderListEntry): string {
  if (entry.unknown) return entry.unknown === "checking" ? t("Checking CLI…") : t("Not checked");
  if (!entry.available) return entry.harness === "acp" ? t("Add provider") : t("Not installed");
  if (entry.accountSummary && (entry.auth?.tone === "low" || entry.auth?.tone === "exhausted")) {
    // A single account's summary is already its auth label; say each status once.
    return entry.accountSummary.includes(entry.auth.label)
      ? entry.accountSummary
      : `${entry.accountSummary}, ${entry.auth.label}`;
  }
  return entry.accountSummary ?? entry.auth?.label ?? "";
}

function ProviderListItem({
  entry,
  selected,
  disabled,
  busyReasonId,
  onSelect,
  onPickerVisible,
}: {
  entry: ProviderListEntry;
  selected: boolean;
  disabled: boolean;
  busyReasonId?: string;
  onSelect: (harness: HarnessId) => void;
  onPickerVisible: (harness: HarnessId, visible: boolean) => void;
}) {
  const { harness, available } = entry;
  const title = HARNESS_TITLE[harness];
  const meta = providerMetaLine(entry);
  return (
    <ActionHost
      variant="row"
      selected={selected}
      padding={{ end: "sm" }}
      className="provider-cli-item"
    >
      <Button
        variant="item"
        controlHeight="auto"
        padding={{ block: "sm", inline: "sm" }}
        controlMinHeight="control"
        disabled={disabled}
        disabledReason={t("Wait for the current action to finish.")}
        className="provider-cli-option"
        tooltip={title}
        tooltipWhen="overflow"
        aria-current={selected ? "true" : undefined}
        aria-label={[
          title,
          meta,
          entry.isDefault ? t("Default provider") : "",
          entry.updateAvailable ? t("Update available") : "",
        ]
          .filter(Boolean)
          .join(", ")}
        onClick={() => onSelect(harness)}
      >
        <HarnessIcon harness={harness} />
        <span className="provider-cli-option-copy">
          <Text
            as="span"
            size="secondary"
            tone="primary"
            leading="snug"
            className="provider-cli-option-name"
          >
            <Text size="inherit" tone="inherit" truncate>
              {title}
            </Text>
            {entry.isDefault ? (
              <Tooltip label={t("Default provider")}>
                <Star className="icon-sm shrink-0" tone="warning" fill="currentColor" aria-hidden />
              </Tooltip>
            ) : null}
            {entry.updateAvailable ? (
              <Tooltip label={t("Update available")}>
                <ArrowDownCircle className="icon-xs shrink-0" tone="accent" aria-hidden />
              </Tooltip>
            ) : null}
          </Text>
          {meta ? (
            <Text
              as="span"
              size="caption"
              tone={authMetaTone(entry.auth)}
              leading="snug"
              truncate
              className="provider-cli-option-meta"
            >
              {meta}
            </Text>
          ) : null}
        </span>
      </Button>
      {available ? (
        <span className="provider-cli-item-action" data-action-inline>
          <Toggle
            label={t("Show {p0} in the model picker", { p0: title })}
            on={entry.inPicker}
            onChange={(visible) => onPickerVisible(harness, visible)}
            disabled={entry.pickerLocked}
            busy={disabled}
            describedBy={disabled ? busyReasonId : undefined}
          />
        </span>
      ) : null}
    </ActionHost>
  );
}

/**
 * Wide-screen provider navigation. Installed providers lead; the rest wait in a collapsed,
 * muted "Available to install" group; the generic ACP provider ("Add provider") closes the list.
 */
export function ProviderList({
  entries,
  active,
  probed,
  disabled,
  onSelect,
  onPickerVisible,
}: {
  entries: ProviderListEntry[];
  active: HarnessId | null;
  /** The first round of CLI checks has ended, so the order is final and missing CLIs can be grouped. */
  probed: boolean;
  disabled: boolean;
  onSelect: (harness: HarnessId) => void;
  onPickerVisible: (harness: HarnessId, visible: boolean) => void;
  /** Unused: selecting a missing provider opens its setup in the detail pane. */
  onSetup?: (harness: HarnessId) => void;
}) {
  const translate = useT();
  useLocale();
  const busyReasonId = useId();
  const grokAuth = useGrokSignInState(
    probed && entries.some((entry) => entry.harness === "grok" && entry.available),
  );
  const [expanded, setExpanded] = useState(false);
  const generic = entries.find((entry) => entry.harness === "acp");
  const listed = entries.filter((entry) => entry.harness !== "acp");
  // Until the first round of checks ends the order is not final, so nothing is grouped away. A
  // provider no check answered for is not known to be missing and stays in the main list.
  const isMissing = (entry: ProviderListEntry) => probed && !entry.available && !entry.unknown;
  const installed = listed.filter((entry) => !isMissing(entry));
  const missing = listed.filter(isMissing);
  // Keep the active provider reachable when its group is collapsed.
  const activeMissing = expanded ? undefined : missing.find((entry) => entry.harness === active);
  const remainingMissing = missing.filter((entry) => entry !== activeMissing);
  const item = (entry: ProviderListEntry) => (
    <Fragment key={entry.harness}>
      <ProviderListItem
        entry={entry.harness === "grok" ? { ...entry, auth: grokAuth } : entry}
        selected={active === entry.harness}
        disabled={disabled}
        busyReasonId={disabled ? busyReasonId : undefined}
        onSelect={onSelect}
        onPickerVisible={onPickerVisible}
      />
      {entry.available ? entry.pickerFeedback : null}
    </Fragment>
  );
  return (
    <nav className="provider-cli-selector" aria-label={translate("Providers")}>
      {disabled ? (
        <span id={busyReasonId} className="sr-only">
          {translate("Finish or cancel the account operation before changing provider visibility.")}
        </span>
      ) : null}
      {installed.map(item)}
      {activeMissing ? item(activeMissing) : null}
      {remainingMissing.length > 0 ? (
        <Disclosure
          variant="row"
          size="sm"
          className="provider-cli-more"
          tone="secondary"
          summary={t("Available to install")}
          count={remainingMissing.length}
          open={expanded}
          onOpenChange={setExpanded}
        >
          <div className="provider-cli-missing">{remainingMissing.map(item)}</div>
        </Disclosure>
      ) : null}
      {generic ? (
        <div {...surfaceAttributes({ frame: "pane", edge: "block-start" }, "provider-cli-add")}>
          {item(generic)}
        </div>
      ) : null}
    </nav>
  );
}
