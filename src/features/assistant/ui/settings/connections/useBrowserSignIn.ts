import { useEffect, useRef, useState } from "react";
import { openExternal } from "../../../../../platform/tauri/openExternal";
import { t } from "../../../../../shared/i18n";
import { useStableCallback } from "../../../../../shared/hooks/useStableCallback";
import {
  classifyRemoteError,
  describeRemoteError,
  type RemoteErrorView,
} from "../../../../connections/public/remoteFailure";
import type {
  AccountsSnapshot,
  ConnectionsClient,
  OAuthStart,
} from "../../../model/connectionsClient";
import { accountFailureText, type AccountService, type MissingService } from "./accountForm";

const POLL_INTERVAL_MS = 2000;

type Waiting = {
  kind: "waiting";
  id: string;
  /** What was asked for; Microsoft connects these one after the other, each with its own code. */
  input: Omit<OAuthStart, "op">;
  /** The page and code to use now. Absent for a moment between two Microsoft codes. */
  url?: string;
  userCode?: string;
  service?: AccountService;
};
export type SignInPhase =
  | { kind: "idle" }
  | { kind: "starting" }
  | Waiting
  | { kind: "cancelling" }
  | { kind: "failed"; problem: Partial<RemoteErrorView> & { message: string } };

/**
 * One browser sign-in at a time. The Host owns the tokens and the deadline; this opens the
 * provider's page, asks the Host for the outcome and cancels a sign-in nobody will finish.
 */
export function useBrowserSignIn(
  client: ConnectionsClient,
  /** At least one service is connected; `missing` names the one that is not. */
  onConnected: (snapshot: AccountsSnapshot, missing?: MissingService) => void,
  /** The sign-in ended without a certain outcome, so the accounts are read again. */
  onUncertain: () => void,
) {
  const [phase, setPhase] = useState<SignInPhase>({ kind: "idle" });
  /** Bumped by every start, cancel and unmount, so an older reply is dropped. */
  const run = useRef(0);
  const pending = useRef<string | null>(null);
  const connected = useStableCallback((reply: AccountsSnapshot) => {
    const { code, service } = reply.oauth ?? {};
    onConnected(reply, code && service ? { code, service } : undefined);
  });

  function release() {
    const id = pending.current;
    pending.current = null;
    // The Host also expires an abandoned sign-in by itself.
    if (id) client.accounts({ op: "oauth.cancel", id }).catch(() => undefined);
  }

  const abandon = useStableCallback(() => {
    run.current += 1;
    release();
  });
  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Cancels the Host's pending sign-in when this dialog unmounts.
  useEffect(() => abandon, [abandon]);

  /** Ends a sign-in on purpose. A service that is already connected stays and is reported. */
  const stop = useStableCallback((next: SignInPhase, done?: () => void) => {
    run.current += 1;
    const mine = run.current;
    const id = pending.current;
    pending.current = null;
    if (!id) {
      setPhase(next);
      done?.();
      return;
    }
    const ended = () => {
      setPhase(next);
      onUncertain();
      done?.();
    };
    setPhase({ kind: "cancelling" });
    client.accounts({ op: "oauth.cancel", id }).then(
      (reply) => {
        if (mine !== run.current) return;
        if (reply.oauth?.state !== "connected") return ended();
        setPhase({ kind: "idle" });
        connected(reply);
      },
      () => {
        if (mine === run.current) ended();
      },
    );
  });

  // oxlint-disable-next-line bycoda/effect-names-its-sync -- Polls the Host's pending sign-in with a timer while the dialog waits for the browser.
  useEffect(() => {
    if (phase.kind !== "waiting") return;
    let current = true;
    let timer: number | undefined;
    const fail = (message: string) => {
      pending.current = null;
      setPhase({ kind: "failed", problem: { message } });
    };
    const schedule = () => {
      timer = window.setTimeout(() => {
        client.accounts({ op: "oauth.status", id: phase.id }).then(
          (reply) => {
            if (!current) return;
            const status = reply.oauth;
            if (status?.state === "connected") {
              pending.current = null;
              setPhase({ kind: "idle" });
              connected(reply);
            } else if (status?.state === "pending") {
              const { url, userCode, service } = status;
              // Google has one page and no code, so its status repeats neither.
              if (
                phase.input.provider === "google" ||
                (url === phase.url && userCode === phase.userCode && service === phase.service)
              )
                schedule();
              else setPhase({ ...phase, url, userCode, service });
            } else if (status?.state === "expired")
              fail(t("The sign-in request expired. Start sign-in again."));
            else fail(accountFailureText(status?.code ?? reply.failure?.code));
          },
          (cause: unknown) => {
            if (!current) return;
            // A dropped connection does not end the sign-in; the Host still holds it.
            const { kind } = classifyRemoteError(cause);
            if (kind === "temporary" || kind === "unreachable") schedule();
            else stop({ kind: "failed", problem: describeRemoteError(cause) });
          },
        );
      }, POLL_INTERVAL_MS);
    };
    schedule();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [phase, client, connected, stop]);

  const open = (url: string) => {
    const mine = run.current;
    openExternal(url).catch(() => {
      if (mine !== run.current) return;
      stop({ kind: "failed", problem: { message: t("Could not open the sign-in page.") } });
    });
  };

  return {
    phase,
    start: (input: Omit<OAuthStart, "op">) => {
      abandon();
      const mine = run.current;
      setPhase({ kind: "starting" });
      client.startSignIn(input).then(
        ({ id, url, userCode, service }) => {
          pending.current = id;
          if (mine !== run.current) return release();
          setPhase({ kind: "waiting", id, input, url, userCode, service });
          open(url);
        },
        (cause: unknown) => {
          if (mine === run.current)
            setPhase({ kind: "failed", problem: describeRemoteError(cause) });
        },
      );
    },
    open,
    /** `done` runs unless a service was already connected; then `onConnected` reports it. */
    cancel: (done?: () => void) => stop({ kind: "idle" }, done),
  };
}
