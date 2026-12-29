import { InfoPopover } from "../../../../shared/ui/InfoPopover";
import { InlineError, InlineMessage } from "../../../../shared/ui/InlineError";
import { Skeleton } from "../../../../shared/ui/Skeleton";
import { SkeletonList } from "../../../../shared/ui/SkeletonList";
import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { t } from "../../../../shared/i18n";
import { Button } from "../../../../shared/ui/Button";

import { Select } from "../../../../shared/ui/Select";
import { Surface } from "../../../../shared/ui/Surface";
import { Switch } from "../../../../shared/ui/Switch";
import type { RemoteMachine } from "../../../connections/public/protocol";
import type { BrowserSettings as BrowserSettingsValue } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { LiveBrowserPanel } from "../browser/LiveBrowserPanel";
import { errorText } from "../../../../shared/lib/errors";
import { presentRemoteError } from "../../../connections/public/remoteFailure";
import { accountBlockedReason } from "./blockedReason";
import { useAccountWrite } from "./useAccountWrite";
import "./accounts.css";

export type BrowserSettingsProps = {
  client: SocialClient;
  accountId: string;
  accountName: string;
  disabled: boolean;
};

/**
 * Browser options of one account, saved as they change: whether its window is visible, and whether
 * it may use the desktop of another computer while the owner is away. The live view shows the
 * window on demand.
 */
export function BrowserSettings({
  client,
  accountId,
  accountName,
  disabled,
}: BrowserSettingsProps) {
  const [saved, setSaved] = useState<BrowserSettingsValue>();
  const [draft, setDraft] = useState<BrowserSettingsValue>();
  const [computers, setComputers] = useState<RemoteMachine[]>([]);
  const [loadError, setLoadError] = useState<{ details: string } | undefined>();
  const [attempt, setAttempt] = useState(0);
  const [live, setLive] = useState(false);
  const { failureTitle, details, is, write } = useAccountWrite(
    t("The browser settings could not be saved. Try again."),
  );

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Reads this account's browser settings and the linked computers from the Host/Tauri; both are external, and `alive` drops a read that finishes after the account changed.
  useEffect(() => {
    let alive = true;
    client.browser.settings.get(accountId).then(
      (value) => {
        if (!alive) return;
        setLoadError(undefined);
        setSaved(value);
        setDraft(value);
      },
      (cause: unknown) => {
        if (alive)
          setLoadError({
            details: presentRemoteError(cause, { explicit: true }) || errorText(cause),
          });
      },
    );
    invoke<RemoteMachine[]>("remote_machines").then(
      (list) => alive && setComputers(list),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [accountId, client, attempt]);

  if (!saved || !draft) {
    return (
      <section className="social-stack social-sign-in" aria-label={t("Browser")}>
        {loadError ? (
          <InlineError
            details={loadError.details}
            retry={{ onRetry: () => setAttempt((value) => value + 1) }}
          >
            {t("The browser settings could not be read. Try again.")}
          </InlineError>
        ) : (
          <Skeleton
            delay={false}
            label={t("Loading…")}
            placeholder={<SkeletonList lines={2} rows={3} trailing="control" seed={4} />}
          />
        )}
      </section>
    );
  }

  const locked = disabled || is("browser");
  const change = (next: BrowserSettingsValue) => {
    setDraft(next);
    // Desktop control means nothing without its computer: it stays a choice on screen until both
    // are known, and never holds back a change of the other setting.
    const incomplete = next.desktopControl.allowed && !next.desktopControl.computerId;
    if (incomplete && next.visibility === saved.visibility) return;
    const input = incomplete ? { ...next, desktopControl: saved.desktopControl } : next;
    void write("browser", () => client.browser.settings.set(input))
      .then((result) => {
        // A refused change goes back to what the Host has, so the switch never shows a wrong state.
        const current = result ?? saved;
        setSaved(current);
        setDraft(incomplete ? { ...current, desktopControl: next.desktopControl } : current);
      })
      .catch(() => undefined);
  };

  return (
    <section className="social-stack social-sign-in" aria-label={t("Browser")}>
      <Switch
        label={t("Show the browser window")}
        checked={draft.visibility === "visible"}
        disabled={locked}
        onCheckedChange={(visible) =>
          change({ ...draft, visibility: visible ? "visible" : "hidden" })
        }
      />
      <div className="social-field-row">
        <Button
          variant="secondary"
          size="sm"
          disabled={disabled}
          disabledReason={accountBlockedReason(disabled)}
          onClick={() => setLive((value) => !value)}
        >
          {live ? t("Close live view") : t("Open live view")}
        </Button>
      </div>
      <div className="social-card-head">
        <Switch
          label={t("Allow desktop control")}
          checked={draft.desktopControl.allowed}
          disabled={locked}
          onCheckedChange={(allowed) =>
            change({
              ...draft,
              desktopControl: {
                allowed,
                computerId:
                  draft.desktopControl.computerId ??
                  (computers.length === 1 ? computers[0]?.id : undefined),
              },
            })
          }
        />
        <InfoPopover className="shrink-0">
          {t("Desktop control runs only when you're away and on another computer.")}
        </InfoPopover>
      </div>
      {draft.desktopControl.allowed ? (
        <Select
          label={t("Computer for desktop control")}
          value={draft.desktopControl.computerId ?? ""}
          disabled={locked}
          options={[
            computers.length === 0
              ? {
                  value: "",
                  label: t("No other computer is linked"),
                  disabled: true,
                }
              : { value: "", label: t("Choose a computer"), disabled: true },
            ...computers.map((machine) => ({
              value: machine.id,
              label: machine.name,
            })),
          ]}
          onValueChange={(computerId) =>
            change({
              ...draft,
              desktopControl: { allowed: true, computerId },
            })
          }
        />
      ) : null}
      {draft.desktopControl.allowed && !draft.desktopControl.computerId ? (
        <InlineMessage tone="info" live="off">
          {t("Desktop control turns on when you choose a computer.")}
        </InlineMessage>
      ) : null}
      {failureTitle ? <InlineError details={details}>{failureTitle}</InlineError> : null}
      {live ? (
        <Surface
          variant="card"
          padding="sm"
          className="social-live-view"
          aria-label={t("Live view of {p1}", { p1: accountName })}
        >
          <LiveBrowserPanel client={client} accountId={accountId} onClose={() => setLive(false)} />
        </Surface>
      ) : null}
    </section>
  );
}
