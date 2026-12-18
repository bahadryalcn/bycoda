import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { t, useLocale } from "../../../../shared/i18n";
import { Alert } from "../../../../shared/ui/Alert";
import { Button } from "../../../../shared/ui/Button";
import { Code } from "../../../../shared/ui/Code";
import { Disclosure } from "../../../../shared/ui/Disclosure";
import { Divider } from "../../../../shared/ui/Divider";
import { EmptyState } from "../../../../shared/ui/EmptyState";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { LoadingText } from "../../../../shared/ui/LoadingText";
import { Modal, ModalActions, ModalFooter } from "../../../../shared/ui/Modal";
import { SearchableSelect } from "../../../../shared/ui/SearchableSelect";
import { SectionLabel } from "../../../../shared/ui/SectionLabel";
import { Surface } from "../../../../shared/ui/Surface";
import { Tab, TabList, TabPanel, Tabs } from "../../../../shared/ui/Tabs";
import { Text } from "../../../../shared/ui/Text";
import { TextField } from "../../../../shared/ui/TextField";
import { OverflowTooltip } from "../../../../shared/ui/Tooltip";
import { Copy } from "../../../../shared/ui/icons";
import { useCopyFeedback } from "../../../../shared/hooks/useCopyFeedback";
import { copyText } from "../../../../platform/tauri/clipboard";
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
import "./connect-modal.css";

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

function looksLikeMobilePairingCode(value: string): boolean {
  if (!value.startsWith("{")) return false;
  try {
    const parsed: unknown = JSON.parse(value);
    return (
      Boolean(parsed) &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).kind === "bycoda.mobile-pairing"
    );
  } catch {
    return value.includes('"bycoda.mobile-pairing"');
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
  onCancel,
}: {
  machine: RemoteMachine;
  session: TunnelSession;
  savedDraft?: TunnelDraft;
  onStarted?: () => void;
  onCancel: () => void;
}) {
  const formId = useId();
  const temporaryDraft = useTunnelDraft();
  const draft = savedDraft ?? temporaryDraft;
  const { canStart, blockedReason, start } = useTunnelStart(session, draft, onStarted);
  const { state, action } = session;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {state.issue ? (
        <Alert tone="danger">{issueCopy(state.issue, session.remoteName)}</Alert>
      ) : null}
      <TunnelStartForm
        session={session}
        draft={draft}
        machineLabel={machineDisplayName(machine)}
        formId={formId}
        onStart={start}
      />
      <ModalFooter>
        <ModalActions>
          <Button type="button" variant="ghost" onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button
            stableWidth
            type="submit"
            form={formId}
            variant="primary"
            loading={state.pending && action === "start"}
            disabled={!canStart}
            disabledReason={blockedReason}
          >
            {t("Share")}
          </Button>
        </ModalActions>
      </ModalFooter>
    </div>
  );
}

/**
 * This computer's one-time connect link. One click creates the link when there is none (or it
 * expired) and copies it as soon as it arrives; the link and its remaining time stay readable.
 */
function ShareConnectLink({
  scheme,
  loading,
  error,
  remaining,
  expired,
  onGenerate,
}: {
  scheme: LocalConnectSchemeState | null;
  loading: boolean;
  error?: ConnectSchemeFeedback;
  remaining: number | null;
  expired: boolean;
  onGenerate?: () => void;
}) {
  const url = scheme && !expired ? scheme.url : undefined;
  const copyFeedback = useCopyFeedback({ resetKeys: [url] });
  const [copyWhenReady, setCopyWhenReady] = useState(false);
  const copy = copyFeedback.copy;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Copies the link the click asked for once the Host returns it; an error ends the wait.
  useEffect(() => {
    if (!copyWhenReady || loading) return;
    if (url) copy(() => copyText(url));
    if (url || error) setCopyWhenReady(false);
  }, [copyWhenReady, loading, url, error, copy]);

  const copyLink = () => {
    if (url) {
      copy(() => copyText(url));
      return;
    }
    if (!onGenerate) return;
    setCopyWhenReady(true);
    onGenerate();
  };

  return (
    <section
      className="flex min-w-0 flex-col gap-3"
      aria-label={t("Share this computer's connect link")}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-[1_1_14rem] flex-col gap-1">
          <SectionLabel as="h3">{t("Share this computer's connect link")}</SectionLabel>
          <Text size="caption" tone="muted">
            {t(
              "Create a one-time link to connect another computer over LAN, Tailscale, or Remote access. To connect a phone, use the Phone tab.",
            )}
          </Text>
        </div>
        {onGenerate || url ? (
          <Button
            stableWidth
            type="button"
            size="sm"
            variant="secondary"
            className="shrink-0"
            loading={loading || copyFeedback.pending || copyWhenReady}
            success={copyFeedback.copied}
            successLabel={t("Copied")}
            startIcon={<Copy aria-hidden="true" className="icon-sm" />}
            onClick={copyLink}
          >
            {t("Copy connect link")}
          </Button>
        ) : null}
      </div>
      {scheme ? (
        <Surface variant="inset" padding="sm">
          <div className="flex min-w-0 flex-col gap-1">
            <OverflowTooltip label={scheme.url}>
              <Text as="div" size="caption" truncate className="min-w-0 flex-1">
                <Code>{scheme.url}</Code>
              </Text>
            </OverflowTooltip>
            <div className="flex flex-wrap justify-between gap-2">
              {scheme.routes && scheme.routes.length > 0 ? (
                <Text size="caption" tone="muted">
                  {scheme.routes.join(" · ")}
                </Text>
              ) : null}
              {remaining !== null ? (
                <Text size="caption" tone={expired ? "warning" : "muted"}>
                  {expired ? t("Expired") : t("{p0}s left", { p0: remaining })}
                </Text>
              ) : null}
            </div>
          </div>
        </Surface>
      ) : null}
      {copyFeedback.failed ? (
        <InlineMessage tone="danger">{t("Copy failed. Try again.")}</InlineMessage>
      ) : null}
      {error ? <InlineError details={error.details}>{error.title}</InlineError> : null}
    </section>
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
  const pastedPhoneCode = trimmedLink ? looksLikeMobilePairingCode(trimmedLink) : false;
  const parsedLink =
    trimmedLink && !pastedPhoneCode ? decodeConnectScheme(trimmedLink, linkCheckedAt) : null;
  const remaining = useExpiryCountdown(localConnectScheme?.expiresAt);
  const localExpired = remaining !== null && remaining <= 0;
  const shareMachine = ordered.find((entry) => entry.id === shareMachineId) ?? ordered[0];
  const shareSession = shareMachine ? shareSessionFor?.(shareMachine) : undefined;
  const shareProps = shareMachine && {
    machine: shareMachine,
    savedDraft: shareDraftFor?.(shareMachine),
    onCancel: onClose,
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
  const canConnectLink = Boolean(parsedLink?.ok && onPairConnectScheme) && !busy;
  const connectLink = () => {
    if (parsedLink?.ok && onPairConnectScheme && !busy && !pairingConnectScheme)
      void onPairConnectScheme(parsedLink.payload, trimmedLink);
  };

  return (
    <Modal
      title={t("Connect")}
      size="md"
      fitViewport
      fieldEscape="field"
      closeDisabled={busy || pairingConnectScheme}
      onClose={onClose}
    >
      <div className="connect-modal flex min-w-0 flex-col">
        <Tabs value={tab} onValueChange={setTab}>
          <TabList label={t("What to connect")} scroll="wrap">
            <Tab value="computer">{t("Computer")}</Tab>
            <Tab value="phone">{t("Phone")}</Tab>
            <Tab value="share">{t("Share link")}</Tab>
          </TabList>

          <TabPanel value="computer" tabIndex={-1}>
            <div className="flex min-w-0 flex-col gap-4 pt-4 pb-2">
              {/* 1. Paste connect link: Enter or Connect submits. */}
              <section className="flex min-w-0 flex-col gap-3" aria-label={t("Paste connect link")}>
                <form
                  className="flex min-w-0 flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    connectLink();
                  }}
                >
                  <TextField
                    ref={pasteInputRef}
                    fieldSize="sm"
                    label={t("Paste connect link")}
                    monospace
                    value={pastedLink}
                    disabled={busy || pairingConnectScheme}
                    placeholder={`${CONNECT_SCHEME_PREFIX}…`}
                    autoCapitalize="none"
                    spellCheck={false}
                    fieldClassName="min-w-0 flex-[1_1_16rem]"
                    onChange={(event) => {
                      setPastedLink(event.target.value);
                      setConnectLinkTarget(null);
                      setLinkCheckedAt(Date.now());
                    }}
                  />
                  {onPairConnectScheme ? (
                    <Button
                      stableWidth
                      type="submit"
                      variant="primary"
                      loading={pairingConnectScheme}
                      disabled={!canConnectLink}
                      disabledReason={
                        busy
                          ? t("Working…")
                          : pastedPhoneCode
                            ? t("This is a phone pairing code. Use it in the Bycoda mobile app.")
                            : parsedLink && !parsedLink.ok
                              ? schemeParseErrorLabel(parsedLink.error)
                              : t("Paste connect link")
                      }
                    >
                      {t("Connect")}
                    </Button>
                  ) : null}
                </form>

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

                {pastedPhoneCode ? (
                  <InlineError>
                    {t("This is a phone pairing code. Use it in the Bycoda mobile app.")}
                  </InlineError>
                ) : parsedLink && !parsedLink.ok ? (
                  <InlineError>{schemeParseErrorLabel(parsedLink.error)}</InlineError>
                ) : null}

                {parsedLink?.ok ? (
                  <Surface variant="inset" padding="sm">
                    <div className="flex min-w-0 flex-col gap-3">
                      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2">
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
                          <li
                            key={`${route.kind}:${route.url}`}
                            className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2"
                          >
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
                  {/* 2. Share this computer's connect link: one click creates and copies it. */}
                  <ShareConnectLink
                    scheme={localConnectScheme ?? null}
                    loading={localConnectSchemeLoading}
                    error={localConnectSchemeError}
                    remaining={remaining}
                    expired={localExpired}
                    onGenerate={onGenerateConnectScheme}
                  />
                </>
              ) : null}

              <Divider />

              {/* 3. Found nearby + manual SSH / Host URL disclosure */}
              <section className="flex min-w-0 flex-col gap-3" aria-label={t("Found nearby")}>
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
                <>
                  <Divider />
                  <Disclosure
                    variant="compact"
                    open={manualOpen}
                    onOpenChange={setManualOpen}
                    summary={t("Manual SSH or Host URL")}
                  >
                    <div className="flex min-w-0 flex-col gap-3 pt-3">{machineForm}</div>
                  </Disclosure>
                </>
              ) : null}
            </div>
          </TabPanel>

          <TabPanel value="phone" tabIndex={-1}>
            <div className="flex min-w-0 flex-col gap-4 pt-4 pb-2">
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
            <div className="flex min-w-0 flex-col gap-4 pt-4 pb-2">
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
