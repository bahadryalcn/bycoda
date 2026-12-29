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
import { useFormat, useT } from "../../shared/i18n";
import { Terminal } from "../../shared/ui/icons";
import { useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { Popover } from "../../shared/ui/Popover";
import { DropdownMenu } from "../../shared/ui/DropdownMenu";
import {
  consumeClaudeLimitReset,
  consumeCodexRateLimitResetCredit,
  type CodexRateLimitResetOutcome,
} from "../../features/providers/model/rateLimitsFetch";
import {
  clampUsedPercent,
  errorRateLimits,
  formatUsagePercentWith,
  unavailableRateLimits,
  type RateLimitProvider,
} from "../../features/providers/model/rateLimits";
import {
  clearCachedRateLimits,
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
import {
  UsageProviderChip,
  UsageProviderDetails,
  type UsageProviderChipProps,
} from "./UsageProviderChip";
import { peakUsedPercent, usageAttentionTone } from "./usageProviderLabels";
import { StatusDot } from "../../shared/ui/StatusDot";
import { WorkingIndicator } from "../../shared/ui/WorkingIndicator";
import { observeVisible } from "../../shared/lib/observeVisible";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { providerAccountSignedOut } from "../../features/providers/model/accountUsage";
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
  refreshProviderAccountChoices,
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

const USAGE_ROTATION_MS = 25_000;

type UsageProviderEntry = {
  provider: RateLimitProvider;
  props: UsageProviderChipProps;
};

/**
 * Provider usage as quiet text: one chip per provider, each opening its details. `single`
 * keeps the fullest provider in the title bar. The rail rotates one percentage at a time.
 * Terminal props keep the terminal controls beside the strip where no title bar hosts them.
 */
export function UsageFooter({
  embedded = false,
  rail = false,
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
  rail?: boolean;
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
  const format = useFormat();
  const showRemaining = useShowRemainingUsage();
  const showStandardUsage = session?.harness !== "pi";
  const wantClaude = showStandardUsage && providers.includes("claude");
  const wantCodex = showStandardUsage && providers.includes("codex");
  const wantOpencode = showStandardUsage && providers.includes("opencode");
  const wantGrok = showStandardUsage && providers.includes("grok");
  const wantAntigravity = showStandardUsage && providers.includes("antigravity");
  // One shared minute clock (paused while hidden); countdowns show whole minutes.
  const now = useMinuteNow();
  const [refreshing, setRefreshing] = useState(false);
  const [openProvider, setOpenProvider] = useState<RateLimitProvider | null>(null);
  const [rotationIndex, setRotationIndex] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [stripVisible, setStripVisible] = useState(true);
  const popoverAnchor = useRef<HTMLDivElement>(null);
  const inflight = useRef<Promise<void | boolean> | null>(null);
  // Set only by refresh; null for consume/reconnect operations, which refresh joins as before.
  const inflightKey = useRef<string | null>(null);
  // A legacy thread without a pin runs on "default", not the current default.
  const preferredClaudeAccountId = useUsageDisplayAccount("claude");
  const preferredCodexAccountId = useUsageDisplayAccount("codex");
  const preferredAgyAccountId = useUsageDisplayAccount("antigravity");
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
  const agyAccounts = useProviderAccounts("antigravity");
  const agySessionAccountId =
    session?.harness === "antigravity"
      ? sessionProviderAccountIdIn(agyAccounts, session)
      : undefined;
  // The quota display can use an existing account even when the conversation's pin was removed or remote.
  const agyAccountId =
    agyAccounts.find((account) => account.id === preferredAgyAccountId)?.id ??
    agyAccounts.find((account) => account.id === agySessionAccountId)?.id ??
    defaultProviderAccountIdIn(agyAccounts);
  const antigravity = useRateLimitQuery("antigravity", agyAccountId, wantAntigravity);
  const claude = claudeAccountAvailable
    ? cachedClaude
    : unavailableRateLimits("claude", t("This conversation uses a removed account"));

  const refresh = useCallback(async (provider: RateLimitProvider, accountId = "default") => {
    // A refresh for another account or provider set waits behind unrelated work instead of joining it.
    const key = JSON.stringify([provider, accountId]);
    while (inflight.current) {
      if (inflightKey.current === key) return inflight.current;
      await inflight.current;
    }
    setRefreshing(true);
    const run = loadRateLimits(provider, accountId, true)
      .then(
        (result) => result.status === "ok",
        () => false,
      )
      .finally(() => {
        if (inflight.current === run) {
          inflight.current = null;
          inflightKey.current = null;
          setRefreshing(false);
        }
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
          const message = error instanceof Error ? error.message : t("Could not use this reset");
          setCachedRateLimits(
            provider,
            accountId,
            errorRateLimits(provider, message, getCachedRateLimits(provider, accountId)),
          );
          throw error;
        }
      })();
      let stored: Promise<void> | null = null;
      const tracked = operation.finally(() => {
        if (inflight.current === stored) {
          inflight.current = null;
          inflightKey.current = null;
          setRefreshing(false);
        }
      });
      stored = tracked.catch(() => undefined);
      inflight.current = stored;
      inflightKey.current = null;
      await tracked;
      return outcome!;
    },
    [t],
  );

  const reconnectProvider = useCallback(
    async (provider: RateLimitProvider, accountId: string) => {
      while (inflight.current) await inflight.current;
      setRefreshing(true);
      const operation = (async () => {
        try {
          await (accountId === "default"
            ? loginHarness(provider)
            : loginHarness(provider, accountId, undefined, { createProfile: true }));
          clearCachedRateLimits(provider, accountId);
          const value = await loadRateLimits(provider, accountId, true);
          if (providerAccountSignedOut(value)) {
            throw new Error(
              value.error ||
                t("{p0} sign-in could not be verified.", { p0: HARNESS_TITLE[provider] }),
            );
          }
        } catch (error) {
          const message = providerAccountErrorText(error, "signIn");
          setCachedRateLimits(
            provider,
            accountId,
            errorRateLimits(provider, message, getCachedRateLimits(provider, accountId)),
          );
          throw error;
        } finally {
          refreshProviderAccountChoices();
        }
      })();
      let stored: Promise<void> | null = null;
      const tracked = operation.finally(() => {
        if (inflight.current === stored) {
          inflight.current = null;
          inflightKey.current = null;
          setRefreshing(false);
        }
      });
      stored = tracked.catch(() => undefined);
      inflight.current = stored;
      inflightKey.current = null;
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

  const candidateEntries: Array<UsageProviderEntry | null> = [
    wantClaude
      ? {
          provider: "claude" as const,
          props: {
            limits: claude,
            usageOnly: true,
            iconOnly: single,
            now,
            accounts: claudeAccounts,
            accountId: claudeAccountId,
            onSelectUsageAccount: (accountId: string) =>
              saveUsageDisplayAccount("claude", accountId),
            onSelectAccount: (accountId: string) => selectAccount("claude", accountId),
            onAddAccount: registerProviderAccount,
            onManageAccounts: onManageAccounts ? () => onManageAccounts("claude") : undefined,
            onConsumeReset: (creditId?: string) =>
              consumeReset("claude", claudeAccountId, creditId),
            onReconnect: reconnectClaude,
            refreshing,
            onRefresh: claudeAccountAvailable
              ? (accountId?: string) => refresh("claude", accountId)
              : undefined,
          },
        }
      : null,
    wantCodex
      ? {
          provider: "codex" as const,
          props: {
            limits: codex,
            usageOnly: true,
            iconOnly: single,
            now,
            accounts: codexAccounts,
            accountId: codexAccountId,
            onSelectUsageAccount: (accountId: string) =>
              saveUsageDisplayAccount("codex", accountId),
            onSelectAccount: (accountId: string) => selectAccount("codex", accountId),
            onAddAccount: registerProviderAccount,
            onManageAccounts: onManageAccounts ? () => onManageAccounts("codex") : undefined,
            onConsumeReset: (creditId?: string) => consumeReset("codex", codexAccountId, creditId),
            onReconnect: reconnectCodex,
            refreshing,
            onRefresh: (accountId?: string) => refresh("codex", accountId),
          },
        }
      : null,
    showOpencodeChip
      ? {
          provider: "opencode" as const,
          props: {
            limits: opencode,
            iconOnly: single,
            now,
            refreshing,
            onRefresh: () => refresh("opencode"),
          },
        }
      : null,
    showGrokChip
      ? {
          provider: "grok" as const,
          props: {
            limits: grok,
            iconOnly: single,
            now,
            refreshing,
            onRefresh: () => refresh("grok"),
          },
        }
      : null,
    showAntigravityChip
      ? {
          provider: "antigravity" as const,
          props: {
            limits: antigravity,
            usageOnly: true,
            iconOnly: single,
            now,
            accounts: agyAccounts,
            accountId: agyAccountId,
            onSelectUsageAccount: (accountId: string) =>
              saveUsageDisplayAccount("antigravity", accountId),
            onSelectAccount: (accountId: string) => selectAccount("antigravity", accountId),
            onAddAccount: registerProviderAccount,
            onManageAccounts: onManageAccounts ? () => onManageAccounts("antigravity") : undefined,
            onReconnect: () => reconnectProvider("antigravity", agyAccountId),
            refreshing,
            onRefresh: (accountId?: string) => refresh("antigravity", accountId ?? agyAccountId),
          },
        }
      : null,
  ];
  // oxlint-disable-next-line react-hooks-js/refs -- Entries carry event callbacks for provider chips; no ref is read during render.
  const providerEntries = candidateEntries.filter(
    (entry): entry is UsageProviderEntry => entry !== null,
  );

  const unifiedPopover = embedded || single;
  const rotating = showStandardUsage && embedded && !single && providerEntries.length > 1;

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Syncs rotation pause state with element visibility.
  useEffect(() => {
    if (!rotating) return;
    const element = popoverAnchor.current;
    if (!element) return;
    return observeVisible(element, setStripVisible);
  }, [rotating]);

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Advances sidebar usage only while visible and idle.
  useEffect(() => {
    if (!rotating || hovered || focused || openProvider !== null || !stripVisible) return;
    if (
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    ) {
      return;
    }
    const count = providerEntries.length;
    let timer: number | undefined;
    const pause = () => {
      window.clearInterval(timer);
      timer = undefined;
    };
    const resume = () => {
      if (timer !== undefined || !document.hasFocus()) return;
      timer = window.setInterval(
        () => {
          setRotationIndex((current) => (current + 1) % count);
        },
        rail ? 12_000 : USAGE_ROTATION_MS,
      );
    };
    resume();
    window.addEventListener("focus", resume);
    window.addEventListener("blur", pause);
    return () => {
      pause();
      window.removeEventListener("focus", resume);
      window.removeEventListener("blur", pause);
    };
  }, [rotating, rail, hovered, focused, openProvider, stripVisible, providerEntries.length]);

  const dismissPopover = useDismissPopover((next) => {
    if (!next) setOpenProvider(null);
  }, popoverAnchor);

  const toggleProvider = (provider: RateLimitProvider) => {
    setOpenProvider((current) => (current === provider ? null : provider));
  };

  // One button stands for every provider: the fullest one, so a warning or limit is never the
  // hidden one. The conversation's own provider wins a tie.
  const fullest = providerEntries.reduce<UsageProviderEntry | undefined>((best, entry) => {
    if (!best) return entry;
    const lead =
      (peakUsedPercent(entry.props.limits, now) ?? 0) -
      (peakUsedPercent(best.props.limits, now) ?? 0);
    return lead > 0 || (lead === 0 && entry.provider === session?.harness) ? entry : best;
  }, undefined);

  const activeEntry =
    unifiedPopover && openProvider !== null
      ? (providerEntries.find((entry) => entry.provider === openProvider) ?? fullest)
      : undefined;

  const providerSwitcher =
    unifiedPopover && providerEntries.length > 1 ? (
      <div className="flex flex-wrap items-center gap-1">
        {providerEntries.map((entry) => {
          const selected = activeEntry?.provider === entry.provider;
          const limits = entry.props.limits;
          const disconnected = providerAccountSignedOut(limits);
          const peak = peakUsedPercent(limits, now);
          const hasWindows = Boolean(limits.session || limits.weekly || limits.monthly);
          const attention = disconnected ? "warning" : usageAttentionTone(peak ?? 0);
          return (
            <Button
              key={entry.provider}
              variant="tab"
              size="xs"
              padding={{ inline: "xs" }}
              motion="none"
              type="button"
              className="gap-1"
              aria-pressed={selected}
              tooltip={HARNESS_TITLE[entry.provider]}
              onClick={() => setOpenProvider(entry.provider)}
            >
              <HarnessIcon harness={entry.provider} />
              {disconnected ? (
                <StatusDot tone="warning" appearance="solid" />
              ) : hasWindows ? (
                <Text
                  as="span"
                  size="inherit"
                  tone={
                    attention === "danger"
                      ? "danger"
                      : attention === "warning"
                        ? "warning"
                        : "inherit"
                  }
                  className="tabular-nums"
                >
                  {peak === null
                    ? "—"
                    : formatUsagePercentWith(
                        showRemaining ? 100 - clampUsedPercent(peak) : peak,
                        format,
                      )}
                </Text>
              ) : null}
            </Button>
          );
        })}
      </div>
    ) : undefined;

  const fullestIndex = fullest
    ? Math.max(
        0,
        providerEntries.findIndex((entry) => entry.provider === fullest.provider),
      )
    : 0;
  const primaryIndex =
    providerEntries.length > 0 ? (fullestIndex + rotationIndex) % providerEntries.length : 0;
  const primaryEntry = providerEntries[primaryIndex];
  const secondaryEntry =
    !rail && providerEntries.length > 1
      ? providerEntries[(primaryIndex + 1) % providerEntries.length]
      : undefined;

  const strip =
    session?.harness === "pi" ? (
      <PiUsage model={session.model} now={now} iconOnly={single} rail={rail} />
    ) : showUsage ? (
      single ? (
        fullest ? (
          <UsageProviderChip
            key={fullest.provider}
            {...fullest.props}
            expanded={activeEntry !== undefined}
            onTriggerClick={() => toggleProvider(fullest.provider)}
          />
        ) : null
      ) : embedded ? (
        primaryEntry ? (
          <div className="flex min-w-0 items-center gap-0.5">
            <UsageProviderChip
              {...primaryEntry.props}
              compactStat={rail ? "rail" : true}
              expanded={activeEntry?.provider === primaryEntry.provider}
              onTriggerClick={() => toggleProvider(primaryEntry.provider)}
            />
            {secondaryEntry ? (
              <span className="contents @max-[6.5rem]/usage:hidden">
                <UsageProviderChip
                  {...secondaryEntry.props}
                  compactStat
                  expanded={activeEntry?.provider === secondaryEntry.provider}
                  onTriggerClick={() => toggleProvider(secondaryEntry.provider)}
                />
              </span>
            ) : null}
          </div>
        ) : null
      ) : (
        // Too narrow for one mark per provider, the strip keeps the fullest instead of
        // scrolling a warning out of sight. Every chip keeps its wrapper, so the fullest
        // changing never remounts an open popover.
        providerEntries.map((entry) => (
          <span
            key={entry.provider}
            className={
              entry.provider === fullest?.provider
                ? "contents"
                : `contents ${FULLEST_ONLY_BELOW[providerEntries.length] ?? ""}`
            }
          >
            <UsageProviderChip {...entry.props} />
          </span>
        ))
      )
    ) : session ? (
      <SessionChip key={session.id ?? session.harness} session={session} single={single || rail} />
    ) : null;

  return (
    <Text
      as="footer"
      size="caption"
      tone="secondary"
      aria-label={ariaLabel}
      {...surfaceAttributes(
        embedded ? {} : { frame: "pane", edge: "top" },
        single || rail
          ? "flex shrink-0 items-center justify-center"
          : `flex h-(--ui-control-height-compact) min-w-0 items-center gap-1 ${embedded ? "flex-1" : "shrink-0 px-1.5"}`,
      )}
    >
      {single ? (
        <div ref={popoverAnchor} data-provider-usage className="flex shrink-0 items-center">
          {strip}
        </div>
      ) : embedded ? (
        <div
          ref={popoverAnchor}
          data-provider-usage
          className={
            rail
              ? "flex items-center"
              : "@container/usage flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
          }
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onMouseEnter={() => setHovered(true)}
          onMouseLeave={() => setHovered(false)}
        >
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
      {activeEntry ? (
        <UsageFooterDetailsPopover
          key={activeEntry.provider}
          entry={activeEntry}
          popoverSide={rail || (single && embedded) ? "right" : "top"}
          providerSwitcher={providerSwitcher}
          anchor={popoverAnchor}
          dismiss={dismissPopover}
          close={() => setOpenProvider(null)}
        />
      ) : null}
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

function UsageFooterDetailsPopover({
  entry,
  popoverSide,
  providerSwitcher,
  anchor,
  dismiss,
  close,
}: {
  entry: UsageProviderEntry;
  popoverSide: "top" | "right";
  providerSwitcher?: ReactNode;
  anchor: RefObject<HTMLElement | null>;
  dismiss: (reason: string) => void;
  close: () => void;
}) {
  const [usageAccountId, setUsageAccountId] = useState<string | null>(null);
  return (
    <UsageProviderDetails
      {...entry.props}
      popoverSide={popoverSide}
      providerSwitcher={providerSwitcher}
      trigger={anchor}
      dismiss={dismiss}
      close={close}
      usageAccountId={usageAccountId}
      setUsageAccountId={setUsageAccountId}
    />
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
          <Terminal className="icon-md" strokeWidth={1.5} aria-hidden />
        </Button>
      ) : null}
      {tools ? <ConversationToolsButton tools={tools} /> : null}
    </>
  );
}

function loginAccount(harness: HarnessId, accountId?: string): Promise<void> {
  return accountId && accountId !== "default"
    ? loginHarness(harness, accountId, undefined, { createProfile: true })
    : loginHarness(harness, accountId);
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
      await loginAccount(session.harness, session.providerAccountId);
      refreshProviderAccountChoices();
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
        <HarnessIcon harness={session.harness} />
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
        <HarnessIcon harness={session.harness} />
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
            icon: <Terminal className="icon-sm" strokeWidth={1.5} />,
          }))}
          onPick={toggle}
          onClose={() => setMenuOpen(false)}
        />
      ) : null}
    </>
  );
}
