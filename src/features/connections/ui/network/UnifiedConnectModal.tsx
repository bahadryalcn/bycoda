import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Alert } from "../../../../shared/ui/Alert";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { CopyButton } from "../../../../shared/ui/CopyButton";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Divider } from "../../../../shared/ui/Divider";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Modal } from "../../../../shared/ui/Modal";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface } from "../../../../shared/ui/Surface";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { RefreshCw } from "../../../../shared/ui/icons";
import {
  CONNECT_SCHEME_PREFIX,
  decodeConnectScheme,
  type ConnectSchemePayload,
  type ConnectSchemeRouteKind,
} from "../../model/connectScheme";
import type { ConnectSchemeFeedback } from "../../model/connectSchemePairing";
import { isLocalSyncMachine } from "../../model/localSync";
import type { DiscoveredMachine, SshAddPlan } from "../../model/machineCandidates";
import type { PhonePairingMode, PhonePairingState } from "../../model/phonePairingTypes";
import type { RemoteMachine } from "../../model/protocol";
import { usePhonePairing } from "../../model/usePhonePairing";
import { DiscoveredMachines } from "../DiscoveredMachines";
import { PhonePairingFlow } from "../PhonePairingFlow";
import {
  TunnelStartForm,
  useTunnelDraft,
  useTunnelStart,
  type TunnelDraft,
} from "../TunnelStartForm";
import { issueCopy } from "../tunnelCopy";
import { useTunnelSession, type TunnelSession } from "../useTunnelSession";
import type { LocalConnectSchemeState } from "./NetworkNodeInspector";
import "./network-view.css";

export type UnifiedConnectTab = "computer" | "phone" | "share";

export type UnifiedConnectPhoneController = {
  state: PhonePairingState;
  onSelect: (machine: RemoteMachine) => void;
  onMode?: (mode: PhonePairingMode) => void;
  onRefresh: () => void;
  onEnable: (address?: string) => void;
  onDisable?: () => void;
  onCreate: () => void;
  onRegenerate: () => void;
};

export type UnifiedConnectModalProps = {
  machines: RemoteMachine[];
  initialTab?: UnifiedConnectTab;
  initialMachineId?: string;
  busy?: boolean;
  onClose: () => void;
  /** Computer tab: pair another computer from a pasted `bycoda://connect/v1/...` link. */
  onPairConnectScheme?: (payload: ConnectSchemePayload, rawLink: string) => void | Promise<void>;
  pairingConnectScheme?: boolean;
  pairConnectSchemeError?: ConnectSchemeFeedback;
  /** Computer tab: share this computer's copyable `bycoda://connect/v1/...` link. */
  localConnectScheme?: LocalConnectSchemeState | null;
  localConnectSchemeLoading?: boolean;
  localConnectSchemeError?: ConnectSchemeFeedback;
  onGenerateConnectScheme?: () => void;
  /** Computer tab: discovered machines & manual SSH/Host URL form. */
  onAddDiscovered: (plan: SshAddPlan) => void;
  onPairedDiscovered: () => void;
  machineForm?: ReactNode;
  defaultManualOpen?: boolean;
  /** Phone tab: optional external coordinator; falls back to an internal `usePhonePairing()`. */
  phonePairing?: UnifiedConnectPhoneController;
  onPhonePaired?: () => void;
  shareDraftFor?: (machine: RemoteMachine) => TunnelDraft;
  shareSessionFor?: (machine: RemoteMachine) => TunnelSession;
  /** Share tab: called once a new share link starts. */
  onShareStarted?: () => void;
};

function schemeRouteKindLabel(kind: ConnectSchemeRouteKind): string {
  switch (kind) {
    case "lan":
      return t("LAN");
    case "tailscale":
      return t("Tailscale");
    case "tunnel":
      return t("Tunnel");
    case "url":
      return t("Host URL");
  }
}

function schemeParseErrorLabel(error: string): string {
  switch (error) {
    case "Connection link is too long.":
      return t("Connection link is too long.");
    case "Invalid connection link payload.":
      return t("Invalid connection link payload.");
    case "Private network connection links require a Host certificate pin.":
      return t("Private network connection links require a Host certificate pin.");
    case "Invalid connection link expiration.":
      return t("Invalid connection link expiration.");
    case "Connection link has expired.":
      return t("Connection link has expired.");
    default:
      return t("Invalid connection link.");
  }
}

function machineDisplayName(machine: RemoteMachine): string {
  return isLocalSyncMachine(machine) ? t("This computer") : machine.name;
}

function remainingSecondsUntil(iso?: string): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(0, Math.ceil((parsed - Date.now()) / 1000));
}

function useExpiryCountdown(expiresAt?: string): number | null {
  const [remaining, setRemaining] = useState<number | null>(() => remainingSecondsUntil(expiresAt));
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Ticks the displayed connect-link countdown every second while the modal is open and clears on unmount.
  useEffect(() => {
    setRemaining(remainingSecondsUntil(expiresAt));
    if (!expiresAt) return;
    const timer = setInterval(() => {
      const next = remainingSecondsUntil(expiresAt);
      setRemaining(next);
      if (next !== null && next <= 0) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [expiresAt]);
  return remaining;
}

function InternalPhonePairingTab({
  machines,
  initialMachine,
  active,
  onClose,
  onPaired,
}: {
  machines: RemoteMachine[];
  initialMachine: RemoteMachine | undefined;
  active: boolean;
  onClose: () => void;
  onPaired?: () => void;
}) {
  const { state, coordinator } = usePhonePairing();

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Opens and releases the Host's live phone pairing session as the Phone tab activates or unmounts.
  useEffect(() => {
    if (!active || !initialMachine) {
      coordinator.close();
      return;
    }
    void coordinator.open(initialMachine);
    return () => {
      coordinator.close();
    };
  }, [active, coordinator, initialMachine]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Notifies the parent to refresh paired devices immediately when a phone finishes pairing.
  useEffect(() => {
    if (state.stage === "paired") onPaired?.();
  }, [state.stage, onPaired]);

  if (machines.length === 0) {
    return (
      <EmptyState
        size="inline"
        kind="empty"
        description={t("Add a computer first, then connect a phone to it.")}
      />
    );
  }
  if (state.stage === "closed") {
    return <LoadingText>{t("Checking phone access…")}</LoadingText>;
  }
  return (
    <PhonePairingFlow
      variant="inline"
      machines={machines}
      state={state}
      onSelect={(selected) => void coordinator.open(selected)}
      onMode={(mode) => void coordinator.selectMode(mode)}
      onClose={onClose}
      onRefresh={() => void coordinator.refresh()}
      onEnable={(address) => void coordinator.enable(address)}
      onDisable={() => void coordinator.disable()}
      onCreate={() => void coordinator.create()}
      onRegenerate={() => void coordinator.regenerate()}
    />
  );
}

function ShareLinkTabBody({
  machine,
  session,
  savedDraft,
  onStarted,
}: {
  machine: RemoteMachine;
  session: TunnelSession;
  savedDraft?: TunnelDraft;
  onStarted?: () => void;
}) {
  const formId = useId();
  const temporaryDraft = useTunnelDraft();
  const draft = savedDraft ?? temporaryDraft;
  const { canStart, blockedReason, start } = useTunnelStart(session, draft, onStarted);
  const { state, action } = session;

  return (
    <div className="network-connect-section">
      {state.issue ? (
        <Alert tone="danger">{issueCopy(state.issue, session.remoteName)}</Alert>
      ) : null}
      <TunnelStartForm
        session={session}
        draft={draft}
        machineLabel={machineDisplayName(machine)}
        formId={formId}
        onStart={start}
        submit={
          <Button
            stableWidth
            type="submit"
            variant="primary"
            loading={state.pending && action === "start"}
            disabled={!canStart}
            disabledReason={blockedReason}
          >
            {t("Share")}
          </Button>
        }
      />
    </div>
  );
}

function StandaloneShareLinkTab(props: Omit<Parameters<typeof ShareLinkTabBody>[0], "session">) {
  const session = useTunnelSession(props.machine, true);
  return <ShareLinkTabBody {...props} session={session} />;
}

/**
 * Unified Connect modal: one focused dialog with three tabs — Computer (paste connect link,
 * share this computer's link, discovered nearby, and manual SSH/URL), Phone (live QR/code
 * pairing), and Share link (web app or remote access public tunnel).
 */
export function UnifiedConnectModal({
  machines,
  initialTab = "computer",
  initialMachineId,
  busy = false,
  onClose,
  onPairConnectScheme,
  pairingConnectScheme = false,
  pairConnectSchemeError,
  localConnectScheme,
  localConnectSchemeLoading = false,
  localConnectSchemeError,
  onGenerateConnectScheme,
  onAddDiscovered,
  onPairedDiscovered,
  machineForm,
  defaultManualOpen = false,
  phonePairing,
  onPhonePaired,
  shareDraftFor,
  shareSessionFor,
  onShareStarted,
}: UnifiedConnectModalProps) {
  useLocale();
  const ordered = [...machines].sort(
    (a, b) => Number(isLocalSyncMachine(b)) - Number(isLocalSyncMachine(a)),
  );
  const [tab, setTab] = useState<UnifiedConnectTab>(initialTab);
  const [manualOpen, setManualOpen] = useState(defaultManualOpen);
  const [pastedLink, setPastedLink] = useState("");
  const [connectLinkTarget, setConnectLinkTarget] = useState<string | null>(null);
  const pasteInputRef = useRef<HTMLInputElement>(null);
  const [linkCheckedAt, setLinkCheckedAt] = useState<number>(() => Date.now());
  const [shareMachineId, setShareMachineId] = useState<string>(
    () =>
      (initialMachineId && ordered.some((entry) => entry.id === initialMachineId)
        ? initialMachineId
        : ordered[0]?.id) ?? "",
  );

  const trimmedLink = pastedLink.trim();
  const parsedLink = trimmedLink ? decodeConnectScheme(trimmedLink, linkCheckedAt) : null;
  const remaining = useExpiryCountdown(localConnectScheme?.expiresAt);
  const localExpired = remaining !== null && remaining <= 0;
  const shareMachine = ordered.find((entry) => entry.id === shareMachineId) ?? ordered[0];
  const shareSession = shareMachine ? shareSessionFor?.(shareMachine) : undefined;
  const shareProps = shareMachine && {
    machine: shareMachine,
    savedDraft: shareDraftFor?.(shareMachine),
    onStarted: () => {
      onShareStarted?.();
      onClose();
    },
  };
  const initialPhoneMachine =
    (initialMachineId ? ordered.find((entry) => entry.id === initialMachineId) : undefined) ??
    ordered[0];

  const handleUseConnectLink = (machine: DiscoveredMachine) => {
    setConnectLinkTarget(machine.name);
    pasteInputRef.current?.focus();
    pasteInputRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  };

  return (
    <Modal
      title={t("Connect")}
      size="lg"
      fitViewport
      fieldEscape="field"
      closeDisabled={busy || pairingConnectScheme}
      onClose={onClose}
    >
      <div className="network-connect-modal">
        <Tabs value={tab} onValueChange={setTab}>
          <TabList label={t("What to connect")}>
            <Tab value="computer">{t("Computer")}</Tab>
            <Tab value="phone">{t("Phone")}</Tab>
            <Tab value="share">{t("Share link")}</Tab>
          </TabList>

          <TabPanel value="computer" tabIndex={-1}>
            <div className="network-connect-panel-body">
              {/* 1. Paste connect link */}
              <section className="network-connect-section" aria-label={t("Paste connect link")}>
                <div className="network-connect-row">
                  <TextField
                    ref={pasteInputRef}
                    label={t("Paste connect link")}
                    monospace
                    value={pastedLink}
                    disabled={busy || pairingConnectScheme}
                    placeholder={`${CONNECT_SCHEME_PREFIX}…`}
                    autoCapitalize="none"
                    spellCheck={false}
                    fieldClassName="network-connect-field"
                    onChange={(event) => {
                      setPastedLink(event.target.value);
                      setConnectLinkTarget(null);
                      setLinkCheckedAt(Date.now());
                    }}
                  />
                  {parsedLink?.ok && onPairConnectScheme ? (
                    <Button
                      type="button"
                      variant="primary"
                      loading={pairingConnectScheme}
                      disabled={busy}
                      onClick={() => void onPairConnectScheme(parsedLink.payload, trimmedLink)}
                    >
                      {t("Connect")}
                    </Button>
                  ) : null}
                </div>

                {connectLinkTarget ? (
                  <InlineMessage tone="info">
                    {t(
                      "On {p0}, open Devices & sharing and click Copy connect link, then paste it here.",
                      {
                        p0: connectLinkTarget,
                      },
                    )}
                  </InlineMessage>
                ) : null}

                {parsedLink && !parsedLink.ok ? (
                  <InlineError>{schemeParseErrorLabel(parsedLink.error)}</InlineError>
                ) : null}

                {parsedLink?.ok ? (
                  <Surface variant="inset" padding="sm">
                    <div className="network-connect-preview-body">
                      <div className="network-inspector-header">
                        <Text size="secondary" weight="medium" tone="primary">
                          {parsedLink.payload.name}
                        </Text>
                        <Text size="caption" tone="muted">
                          {parsedLink.payload.routes.length === 1
                            ? t("1 route")
                            : t("{p0} routes", { p0: parsedLink.payload.routes.length })}
                        </Text>
                      </div>
                      <Surface as="ul" padding="none" dividers="pane" className="flex flex-col">
                        {parsedLink.payload.routes.map((route) => (
                          <li key={`${route.kind}:${route.url}`} className="network-inspector-row">
                            <Text size="caption" weight="medium" tone="secondary">
                              {schemeRouteKindLabel(route.kind)}
                            </Text>
                            <Text size="caption" family="mono" tone="muted" wrap="anywhere">
                              {route.url}
                            </Text>
                          </li>
                        ))}
                      </Surface>
                    </div>
                  </Surface>
                ) : null}

                {pairConnectSchemeError ? (
                  <InlineError details={pairConnectSchemeError.details}>
                    {pairConnectSchemeError.title}
                  </InlineError>
                ) : null}
              </section>

              {onGenerateConnectScheme || localConnectScheme ? (
                <>
                  <Divider />
                  {/* 2. Share this computer's connect link */}
                  <section
                    className="network-connect-section"
                    aria-label={t("Share this computer's connect link")}
                  >
                    <div className="network-inspector-header">
                      <SectionLabel as="h3">{t("Share this computer's connect link")}</SectionLabel>
                      {onGenerateConnectScheme ? (
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          loading={localConnectSchemeLoading}
                          startIcon={<RefreshCw aria-hidden="true" className="icon-sm" />}
                          onClick={onGenerateConnectScheme}
                        >
                          {localConnectScheme ? t("Refresh") : t("Generate")}
                        </Button>
                      ) : null}
                    </div>
                    {localConnectScheme ? (
                      <>
                        <div className="network-inspector-inline">
                          <OverflowTooltip label={localConnectScheme.url}>
                            <Text as="div" size="caption" truncate className="min-w-0 flex-1">
                              <Code>{localConnectScheme.url}</Code>
                            </Text>
                          </OverflowTooltip>
                          <CopyButton
                            size="sm"
                            label={t("Copy link")}
                            text={localConnectScheme.url}
                            resetKeys={[localConnectScheme.url]}
                            disabled={localExpired}
                          />
                        </div>
                        <div className="network-inspector-inline">
                          {localConnectScheme.routes && localConnectScheme.routes.length > 0 ? (
                            <Text size="caption" tone="muted">
                              {localConnectScheme.routes.join(" · ")}
                            </Text>
                          ) : null}
                          {remaining !== null ? (
                            <Text size="caption" tone={localExpired ? "warning" : "muted"}>
                              {localExpired ? t("Expired") : t("{p0}s left", { p0: remaining })}
                            </Text>
                          ) : null}
                        </div>
                      </>
                    ) : (
                      <div className="network-inspector-inline">
                        <Text size="caption" tone="muted" className="flex-1">
                          {t(
                            "Create a one-time link using this computer's LAN, Tailscale, or Remote access shares.",
                          )}
                        </Text>
                        {onGenerateConnectScheme ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            loading={localConnectSchemeLoading}
                            onClick={onGenerateConnectScheme}
                          >
                            {t("Generate link")}
                          </Button>
                        ) : null}
                      </div>
                    )}
                    {localConnectSchemeError ? (
                      <InlineError details={localConnectSchemeError.details}>
                        {localConnectSchemeError.title}
                      </InlineError>
                    ) : null}
                  </section>
                </>
              ) : null}

              <Divider />

              {/* 3. Found nearby + manual SSH / Host URL disclosure */}
              <section className="network-connect-section" aria-label={t("Found nearby")}>
                <SectionLabel as="h3">{t("Found nearby")}</SectionLabel>
                <DiscoveredMachines
                  saved={machines}
                  active={tab === "computer"}
                  busy={busy}
                  onAdd={onAddDiscovered}
                  onPaired={onPairedDiscovered}
                  onUseConnectLink={handleUseConnectLink}
                />
              </section>

              {machineForm ? (
                <Disclosure
                  variant="compact"
                  open={manualOpen}
                  onOpenChange={setManualOpen}
                  summary={t("Manual SSH or Host URL")}
                >
                  <div className="network-connect-section">{machineForm}</div>
                </Disclosure>
              ) : null}
            </div>
          </TabPanel>

          <TabPanel value="phone" tabIndex={-1}>
            <div className="network-connect-panel-body">
              {phonePairing ? (
                phonePairing.state.stage === "closed" ? (
                  <LoadingText>{t("Checking phone access…")}</LoadingText>
                ) : (
                  <PhonePairingFlow
                    variant="inline"
                    machines={ordered}
                    state={phonePairing.state}
                    onSelect={phonePairing.onSelect}
                    onMode={phonePairing.onMode}
                    onClose={onClose}
                    onRefresh={phonePairing.onRefresh}
                    onEnable={phonePairing.onEnable}
                    onDisable={phonePairing.onDisable}
                    onCreate={phonePairing.onCreate}
                    onRegenerate={phonePairing.onRegenerate}
                  />
                )
              ) : (
                <InternalPhonePairingTab
                  machines={ordered}
                  initialMachine={initialPhoneMachine}
                  active={tab === "phone"}
                  onClose={onClose}
                  onPaired={onPhonePaired}
                />
              )}
            </div>
          </TabPanel>

          <TabPanel value="share" tabIndex={-1}>
            <div className="network-connect-panel-body">
              {ordered.length === 0 ? (
                <EmptyState
                  size="inline"
                  kind="empty"
                  description={t("Add a computer first to create a public share link.")}
                />
              ) : (
                <>
                  {ordered.length > 1 ? (
                    <SearchableSelect
                      label={t("Computer")}
                      value={shareMachine?.id ?? ""}
                      onChange={setShareMachineId}
                      options={ordered.map((entry) => ({
                        value: entry.id,
                        label: machineDisplayName(entry),
                      }))}
                    />
                  ) : null}
                  {shareProps ? (
                    shareSession ? (
                      <ShareLinkTabBody
                        key={shareProps.machine.id}
                        {...shareProps}
                        session={shareSession}
                      />
                    ) : (
                      <StandaloneShareLinkTab key={shareProps.machine.id} {...shareProps} />
                    )
                  ) : null}
                </>
              )}
            </div>
          </TabPanel>
        </Tabs>
      </div>
    </Modal>
  );
}
