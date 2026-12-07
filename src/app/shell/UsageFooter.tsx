import { ScrollArea } from "../../shared/ui/ScrollArea";
import { Text } from "../../shared/ui/Text";
import { Button } from "../../shared/ui/Button";
import {
  useRateLimitQuery,
  loadRateLimitsForQuery as loadRateLimits,
} from "../../features/providers/model/useRateLimitQuery";
import { useQueryClient } from "@tanstack/react-query";
import { bridgeQueryEvents } from "../../shared/lib/queryClient";
import { useDismissPopover } from "../../shared/hooks/useDismissPopover";
import { useT } from "../../shared/i18n";
import { Terminal } from "../../shared/ui/icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { Popover } from "../../shared/ui/Popover";
import { DropdownMenu } from "../../shared/ui/DropdownMenu";
import {
  consumeClaudeLimitReset,
  consumeCodexRateLimitResetCredit,
  type CodexRateLimitResetOutcome,
} from "../../features/providers/model/rateLimitsFetch";
import {
  errorRateLimits,
  unavailableRateLimits,
  type ProviderRateLimits,
  type RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import {
  getCachedRateLimits,
  setCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import {
  HARNESS_LABEL,
  HARNESS_TITLE,
  type HarnessId,
} from "../../features/sessions/model/session";
import { loginHarness, supportsHarnessLogin } from "../../integrations/harness/core/auth";
import { registerProviderAccount } from "../../features/providers/model/providerAccountRegistration";
import { type RunningTerminal } from "../../features/terminal/model/terminalTab";
import { useKeybindingShortcut } from "../../features/settings/public/useKeybindingShortcut";
import { ConversationToolsButton } from "../../features/host-tools/ConversationToolsButton";
import type { ConversationTools } from "../../features/host-tools/SessionHostTools";
import { UsageProviderChip } from "./UsageProviderChip";
import { peakUsedPercent } from "./usageProviderLabels";
import { StatusDot } from "../../shared/ui/StatusDot";
import { WorkingIndicator } from "../../shared/ui/WorkingIndicator";
import {
  saveUsageDisplayAccount,
  useUsageDisplayAccount,
} from "../../features/providers/model/usageDisplayAccount";
import { WORKSPACE_REFRESH_EVENT } from "./WorkspaceControls";
import { PiUsage } from "./PiUsage";
import { useMinuteNow } from "../../shared/hooks/useMinuteNow";
import {
  ProviderSignInPanel,
  type ProviderSignInState,
} from "../../features/sessions/ui/ProviderSignInPanel";
import {
  providerAccountExistsIn,
  defaultProviderAccountIdIn,
  sessionProviderAccountIdIn,
  type ProviderAccountProvider,
} from "../../features/providers/model/providerAccounts";
import { useProviderAccounts } from "../../features/providers/model/useProviderAccounts";
import { providerAccountErrorText } from "../../features/providers/public/providerAccountError";
import { surfaceAttributes } from "../../shared/ui/Surface";

export type UsageFooterSession = {
  id?: string;
  harness: HarnessId;
  model?: string;
  authRequired?: boolean;
  providerAccountId?: string;
  providerSessionId?: string;
};

// The strip width under which that many icon-and-mark chips no longer fit side by side.
const FULLEST_ONLY_BELOW: Record<number, string> = {
  2: "@max-[4.75rem]/usage:hidden",
  3: "@max-[7.25rem]/usage:hidden",
  4: "@max-[9.5rem]/usage:hidden",
  5: "@max-[12rem]/usage:hidden",
};

/**
 * Provider usage as quiet text: one chip per provider, each opening its details. `single`
 * is the form for a rail or the title bar: one icon button for the fullest provider.
 * Terminal props keep the terminal controls beside the strip where no title bar hosts them.
 */
export function UsageFooter({
  embedded = false,
  single = false,
  providers,
  session,
  terminals = [],
  terminalOpen = false,
  onToggleTerminal,
  onNewTerminal,
  onShowTerminal,
  terminalUnavailableReason,
  projectTerminalActive = false,
  projectTerminalVisible = projectTerminalActive,
  tools,
  onSelectAccount,
  onManageAccounts,
}: {
  embedded?: boolean;
  single?: boolean;
  providers: RateLimitProvider[];
  session?: UsageFooterSession;
  terminals?: RunningTerminal[];
  terminalOpen?: boolean;
  onToggleTerminal?: (fileId: string) => void;
  onNewTerminal?: () => void;
  onShowTerminal?: () => void;
  terminalUnavailableReason?: string;
  projectTerminalActive?: boolean;
  projectTerminalVisible?: boolean;
  tools?: ConversationTools;
  onSelectAccount?: (provider: ProviderAccountProvider, accountId: string) => void;
  onManageAccounts?: (provider: ProviderAccountProvider) => void;
}) {
  const t = useT();
  const showStandardUsage = session?.harness !== "pi";
  const wantClaude = showStandardUsage && providers.includes("claude");
  const wantCodex = showStandardUsage && providers.includes("codex");
  const wantOpencode = showStandardUsage && providers.includes("opencode");
  const wantGrok = showStandardUsage && providers.includes("grok");
  const wantAntigravity = showStandardUsage && providers.includes("antigravity");
  // One shared minute clock (paused while hidden); countdowns show whole minutes.
  const now = useMinuteNow();
  const [refreshing, setRefreshing] = useState(false);
  const inflight = useRef<Promise<void> | null>(null);
  // Set only by refresh; null for consume/reconnect operations, which refresh joins as before.
  const inflightKey = useRef<string | null>(null);
  // A legacy thread without a pin runs on "default", not the current default.
  const preferredClaudeAccountId = useUsageDisplayAccount("claude");
  const preferredCodexAccountId = useUsageDisplayAccount("codex");
  const claudeAccounts = useProviderAccounts("claude");
  const codexAccounts = useProviderAccounts("codex");
  const claudeAccountId = claudeAccounts.some((account) => account.id === preferredClaudeAccountId)
    ? preferredClaudeAccountId!
    : session?.harness === "claude"
      ? sessionProviderAccountIdIn(claudeAccounts, session)
      : defaultProviderAccountIdIn(claudeAccounts);
  const codexSessionAccountId =
    session?.harness === "codex" ? sessionProviderAccountIdIn(codexAccounts, session) : undefined;
  // The quota display can use an existing account even when the conversation's pin was removed.
  const codexAccountId =
    codexAccounts.find((account) => account.id === preferredCodexAccountId)?.id ??
    codexAccounts.find((account) => account.id === codexSessionAccountId)?.id ??
    defaultProviderAccountIdIn(codexAccounts);
  const claudeAccountAvailable = providerAccountExistsIn(claudeAccounts, claudeAccountId);
  const cachedClaude = useRateLimitQuery(
    "claude",
    claudeAccountId,
    wantClaude && claudeAccountAvailable,
  );
  const codex = useRateLimitQuery("codex", codexAccountId, wantCodex);
  const opencode = useRateLimitQuery("opencode", "default", wantOpencode);
  const grok = useRateLimitQuery("grok", "default", wantGrok);
  const antigravity = useRateLimitQuery("antigravity", "default", wantAntigravity);
  const claude = claudeAccountAvailable
    ? cachedClaude
    : unavailableRateLimits("claude", "This conversation uses a removed account");

  const refresh = useCallback((provider: RateLimitProvider, accountId = "default") => {
    const targets: [RateLimitProvider, string][] = [[provider, accountId]];
    // A refresh for another account or provider set must not join this one.
    const key = JSON.stringify(targets);
    if (inflight.current && (inflightKey.current === null || inflightKey.current === key))
      return inflight.current;
    setRefreshing(true);
    const run = Promise.allSettled(
      targets.map(([provider, accountId]) => loadRateLimits(provider, accountId, true)),
    )
      .then(() => undefined)
      .finally(() => {
        if (inflight.current === run) {
          inflight.current = null;
          inflightKey.current = null;
        }
        setRefreshing(false);
      });
    inflight.current = run;
    inflightKey.current = key;
    return run;
  }, []);

  const queryClient = useQueryClient();
  useEffect(
    () =>
      bridgeQueryEvents(
        queryClient,
        (receive) => {
          const reload = () => receive(undefined);
          window.addEventListener(WORKSPACE_REFRESH_EVENT, reload);
          return () => window.removeEventListener(WORKSPACE_REFRESH_EVENT, reload);
        },
        () => ({ queryKey: ["rate-limits"] }),
      ),
    [queryClient],
  );

  const consumeReset = useCallback(
    async (provider: "claude" | "codex", accountId: string, creditId?: string) => {
      while (inflight.current) await inflight.current;
      setRefreshing(true);
      let outcome: CodexRateLimitResetOutcome;
      const operation = (async () => {
        try {
          outcome = await (provider === "claude"
            ? consumeClaudeLimitReset(creditId, accountId)
            : consumeCodexRateLimitResetCredit(creditId, accountId));
          await loadRateLimits(provider, accountId, true);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Could not use this reset";
          setCachedRateLimits(
            provider,
            accountId,
            errorRateLimits(provider, message, getCachedRateLimits(provider, accountId)),
          );
          throw error;
        }
      })();
      const tracked = operation.finally(() => {
        inflight.current = null;
        setRefreshing(false);
      });
      inflight.current = tracked.catch(() => undefined);
      await tracked;
      return outcome!;
    },
    [],
  );

  const reconnectProvider = useCallback(
    async (provider: RateLimitProvider, accountId: string) => {
      while (inflight.current) await inflight.current;
      setRefreshing(true);
      const operation = (async () => {
        try {
          await (accountId === "default"
            ? loginHarness(provider)
            : loginHarness(provider, accountId));
          const value = await loadRateLimits(provider, accountId, true);
          if (value.status !== "ok") {
            throw new Error(
              value.error || `${HARNESS_TITLE[provider]} sign-in could not be verified`,
            );
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : t("Could not complete sign-in");
          setCachedRateLimits(
            provider,
            accountId,
            errorRateLimits(provider, message, getCachedRateLimits(provider, accountId)),
          );
          throw error;
        }
      })();
      const tracked = operation.finally(() => {
        inflight.current = null;
        setRefreshing(false);
      });
      inflight.current = tracked.catch(() => undefined);
      await tracked;
    },
    [t],
  );

  const reconnectClaude = useCallback(
    () => reconnectProvider("claude", claudeAccountId),
    [claudeAccountId, reconnectProvider],
  );

  const reconnectCodex = useCallback(
    () => reconnectProvider("codex", codexAccountId),
    [codexAccountId, reconnectProvider],
  );

  const selectAccount = useCallback(
    (provider: ProviderAccountProvider, accountId: string) => {
      onSelectAccount?.(provider, accountId);
    },
    [onSelectAccount],
  );

  const showOpencodeChip = wantOpencode && opencode.status !== "unavailable";
  const showGrokChip = wantGrok && grok.status !== "unavailable";
  const showAntigravityChip = wantAntigravity && antigravity.status !== "unavailable";
  const showUsage =
    wantClaude || wantCodex || showOpencodeChip || showGrokChip || showAntigravityChip;
  const showTerminals = terminals.length > 0;
  const showTerminalButton = Boolean(onNewTerminal || onShowTerminal || terminalUnavailableReason);
  const ariaLabel =
    showUsage || session?.harness === "pi"
      ? t("Provider usage")
      : showTerminals || showTerminalButton
        ? t("Terminals")
        : session
          ? t("Session")
          : undefined;

  const chips = [
    wantClaude ? (
      <UsageProviderChip
        key="claude"
        limits={claude}
        usageOnly
        iconOnly={single}
        now={now}
        accounts={claudeAccounts}
        accountId={claudeAccountId}
        onSelectUsageAccount={(accountId) => saveUsageDisplayAccount("claude", accountId)}
        onSelectAccount={(accountId) => selectAccount("claude", accountId)}
        onAddAccount={registerProviderAccount}
        onManageAccounts={onManageAccounts ? () => onManageAccounts("claude") : undefined}
        onConsumeReset={(creditId) => consumeReset("claude", claudeAccountId, creditId)}
        onReconnect={reconnectClaude}
        refreshing={refreshing}
        onRefresh={claudeAccountAvailable ? (accountId) => refresh("claude", accountId) : undefined}
      />
    ) : null,
    wantCodex ? (
      <UsageProviderChip
        key="codex"
        limits={codex}
        usageOnly
        iconOnly={single}
        now={now}
        accounts={codexAccounts}
        accountId={codexAccountId}
        onSelectUsageAccount={(accountId) => saveUsageDisplayAccount("codex", accountId)}
        onSelectAccount={(accountId) => selectAccount("codex", accountId)}
        onAddAccount={registerProviderAccount}
        onManageAccounts={onManageAccounts ? () => onManageAccounts("codex") : undefined}
        onConsumeReset={(creditId) => consumeReset("codex", codexAccountId, creditId)}
        onReconnect={reconnectCodex}
        refreshing={refreshing}
        onRefresh={(accountId) => refresh("codex", accountId)}
      />
    ) : null,
    showOpencodeChip ? (
      <UsageProviderChip
        key="opencode"
        limits={opencode}
        iconOnly={single}
        now={now}
        refreshing={refreshing}
        onRefresh={() => refresh("opencode")}
      />
    ) : null,
    showGrokChip ? (
      <UsageProviderChip
        key="grok"
        limits={grok}
        iconOnly={single}
        now={now}
        refreshing={refreshing}
        onRefresh={() => refresh("grok")}
      />
    ) : null,
    showAntigravityChip ? (
      <UsageProviderChip
        key="antigravity"
        limits={antigravity}
        iconOnly={single}
        now={now}
        refreshing={refreshing}
        onRefresh={() => refresh("antigravity")}
      />
    ) : null,
  ].filter((chip) => chip != null);
  // One button stands for every provider: the fullest one, so a warning or limit is never the
  // hidden one. The conversation's own provider wins a tie.
  const fullest = [claude, codex, opencode, grok, antigravity]
    .filter((limits) => chips.some((chip) => chip.key === limits.provider))
    .reduce<ProviderRateLimits | undefined>((best, limits) => {
      if (!best) return limits;
      const lead = peakUsedPercent(limits) - peakUsedPercent(best);
      return lead > 0 || (lead === 0 && limits.provider === session?.harness) ? limits : best;
    }, undefined);
  const strip =
    session?.harness === "pi" ? (
      <PiUsage model={session.model} now={now} iconOnly={single} />
    ) : showUsage ? (
      single ? (
        chips.find((chip) => chip.key === fullest?.provider)
      ) : (
        // Too narrow for one mark per provider, the strip keeps the fullest instead of
        // scrolling a warning out of sight. Every chip keeps its wrapper, so the fullest
        // changing never remounts an open popover.
        chips.map((chip) => (
          <span
            key={chip.key}
            className={
              chip.key === fullest?.provider
                ? "contents"
                : `contents ${FULLEST_ONLY_BELOW[chips.length] ?? ""}`
            }
          >
            {chip}
          </span>
        ))
      )
    ) : session ? (
      <SessionChip key={session.id ?? session.harness} session={session} single={single} />
    ) : null;

  return (
    <Text
      as="footer"
      size="caption"
      tone="secondary"
      aria-label={ariaLabel}
      {...surfaceAttributes(
        embedded ? {} : { frame: "pane", edge: "top" },
        single
          ? "flex shrink-0 items-center justify-center"
          : `flex h-(--ui-control-height-compact) min-w-0 items-center gap-1 ${embedded ? "flex-1" : "shrink-0 px-1.5"}`,
      )}
    >
      {single ? (
        <div data-provider-usage className="flex shrink-0 items-center">
          {strip}
        </div>
      ) : (
        // Size quota detail against the space left for the strip, after fixed footer actions.
        <ScrollArea
          axis="x"
          scrollbar="hidden"
          data-provider-usage
          className="@container/usage flex min-w-0 flex-1 items-center gap-0.5 overscroll-x-contain"
        >
          {strip}
        </ScrollArea>
      )}
      {tools || showTerminals || showTerminalButton ? (
        <div className="ms-auto flex shrink-0 items-center gap-1">
          <TerminalControls
            terminals={terminals}
            terminalOpen={terminalOpen}
            onToggleTerminal={onToggleTerminal}
            onNewTerminal={onNewTerminal}
            onShowTerminal={onShowTerminal}
            terminalUnavailableReason={terminalUnavailableReason}
            projectTerminalActive={projectTerminalActive}
            projectTerminalVisible={projectTerminalVisible}
            tools={tools}
          />
        </div>
      ) : null}
    </Text>
  );
}

/**
 * Conversation tools and the terminal toggle; a running terminal takes the toggle's place.
 * They sit in the title bar, or beside the usage strip where no title bar hosts them.
 */
export function TerminalControls({
  terminals = [],
  terminalOpen = false,
  onToggleTerminal,
  onNewTerminal,
  onShowTerminal,
  terminalUnavailableReason,
  projectTerminalActive = false,
  projectTerminalVisible = projectTerminalActive,
  tools,
}: {
  terminals?: RunningTerminal[];
  terminalOpen?: boolean;
  onToggleTerminal?: (fileId: string) => void;
  onNewTerminal?: () => void;
  onShowTerminal?: () => void;
  terminalUnavailableReason?: string;
  projectTerminalActive?: boolean;
  projectTerminalVisible?: boolean;
  tools?: ConversationTools;
}) {
  const t = useT();
  // The live binding (user overrides included), so the hint matches what the shortcut does.
  const terminalShortcut = useKeybindingShortcut("Terminal: New");
  const showTerminalButton = Boolean(onNewTerminal || onShowTerminal || terminalUnavailableReason);
  const onTerminalClick = projectTerminalActive
    ? (onShowTerminal ?? onNewTerminal)
    : (onNewTerminal ?? onShowTerminal);
  return (
    <>
      {tools ? <ConversationToolsButton tools={tools} /> : null}
      {terminals.length > 0 ? (
        <RunningTerminalChip
          terminals={terminals}
          open={terminalOpen}
          onToggle={onToggleTerminal}
        />
      ) : showTerminalButton ? (
        <Button
          iconOnly
          label={
            projectTerminalActive || terminalUnavailableReason ? t("Terminal") : t("New Terminal")
          }
          shortcut={
            !projectTerminalActive && !terminalUnavailableReason ? terminalShortcut : undefined
          }
          variant="ghost"
          motion="none"
          type="button"
          size="sm"
          aria-pressed={projectTerminalVisible}
          data-usage-guide="terminal-toggle"
          disabled={!!terminalUnavailableReason}
          disabledReason={terminalUnavailableReason ?? undefined}
          onClick={onTerminalClick}
        >
          <Terminal className="icon-sm" aria-hidden />
        </Button>
      ) : null}
    </>
  );
}

function SessionChip({
  session,
  single = false,
}: {
  session: UsageFooterSession;
  single?: boolean;
}) {
  const t = useT();
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [loginState, setLoginState] = useState<ProviderSignInState>("idle");
  const [loginError, setLoginError] = useState<string | null>(null);
  const authRequired = Boolean(session.authRequired && loginState !== "complete");
  const canLogin = authRequired && supportsHarnessLogin(session.harness);

  // A finished sign-in is forgotten once the session no longer needs auth, so a
  // later auth failure shows the sign-in prompt again.
  if (!session.authRequired && loginState === "complete") setLoginState("idle");

  const dismiss = useDismissPopover(setOpen, trigger);

  const signIn = async () => {
    setLoginState("running");
    setLoginError(null);
    try {
      await loginHarness(session.harness, session.providerAccountId);
      setOpen(false);
      setLoginState("complete");
    } catch (error) {
      setLoginError(providerAccountErrorText(error, "signIn"));
      setLoginState("error");
    }
  };

  if (!canLogin) {
    // A resting provider name is not worth a rail slot; the composer already names it.
    if (single) return null;
    return (
      <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap">
        <HarnessIcon harness={session.harness} className="icon-sm shrink-0" />
        <span>{HARNESS_LABEL[session.harness]}</span>
      </span>
    );
  }

  return (
    <>
      <Button
        variant="ghost"
        motion="none"
        ref={trigger}
        type="button"
        size="sm"
        className="min-w-0 shrink-0 gap-1.5 whitespace-nowrap"
        aria-label={t("{p0} sign-in required", { p0: HARNESS_TITLE[session.harness] })}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
      >
        <HarnessIcon harness={session.harness} className="icon-sm shrink-0" />
        {single ? (
          <StatusDot tone="warning" appearance="solid" />
        ) : (
          <>
            <span>{HARNESS_LABEL[session.harness]}</span>
            {authRequired ? (
              <Text size="caption" tone="warning">
                {t("Sign in")}
              </Text>
            ) : null}
          </>
        )}
      </Button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={300}
          onDismiss={dismiss}
          kind="dialog"
          aria-label={t("{p0} sign-in", { p0: HARNESS_TITLE[session.harness] })}
        >
          <Text as="div" size="inherit" tone="primary">
            <ProviderSignInPanel
              harness={session.harness}
              accountId={session.providerAccountId}
              state={loginState}
              error={loginError}
              onSignIn={() => void signIn()}
            />
          </Text>
        </Popover>
      ) : null}
    </>
  );
}

function RunningTerminalChip({
  terminals,
  open: panelOpen,
  onToggle,
}: {
  terminals: RunningTerminal[];
  open: boolean;
  onToggle?: (fileId: string) => void;
}) {
  const t = useT();
  const root = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const many = terminals.length > 1;
  const details = terminals.map((terminal) => terminal.label);
  const ariaLabel =
    terminals.length === 1
      ? panelOpen
        ? t("Hide terminal {p0}", { p0: terminals[0]?.process ?? "" })
        : t("Show terminal {p0}", { p0: terminals[0]?.process ?? "" })
      : panelOpen
        ? t("Hide running terminals")
        : t("Running terminals");

  const toggle = (fileId: string) => {
    setMenuOpen(false);
    onToggle?.(fileId);
  };

  return (
    <>
      <Button
        iconOnly
        label={ariaLabel}
        variant="ghost"
        motion="none"
        ref={root}
        type="button"
        size="sm"
        aria-pressed={panelOpen}
        aria-expanded={many && !panelOpen ? menuOpen : undefined}
        aria-haspopup={many && !panelOpen ? "menu" : undefined}
        tooltipDetails={details}
        onClick={() => {
          if (panelOpen || !many) {
            const target = terminals[0];
            if (target) toggle(target.id);
            return;
          }
          setMenuOpen((value) => !value);
        }}
      >
        <WorkingIndicator className="shrink-0" />
      </Button>
      {menuOpen && many && !panelOpen ? (
        <DropdownMenu
          anchor={root}
          label={t("Running terminals")}
          side="top"
          align="end"
          size="sm"
          items={terminals.map((terminal) => ({
            kind: "item" as const,
            id: terminal.id,
            label: terminal.process,
            description: terminal.label,
          }))}
          onPick={toggle}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </>
  );
}
