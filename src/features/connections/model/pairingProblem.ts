import { t } from "../../../shared/i18n";
import { errorText } from "../../../shared/lib/errors";
import { sanitizeConnectionError } from "./connectionReason";
import { classifySshFailure, parseSshStartFailure } from "./sshFailure";

/** What happened and the one next step, with the sanitized raw text for Details. */
export type AddProblem = { title: string; details?: string };

/** A failure whose message is already the translated sentence to show. */
export class PairingProblem extends Error {}

const didNotAnswer = (name: string) =>
  t("{p0} did not answer. Check that it is on and awake, then try again.", { p0: name });

/** Why adding a computer over SSH failed, from the setup job's raw error. */
export function sshAddProblem(raw: string, name: string): AddProblem {
  const details = sanitizeConnectionError(raw);
  const failure = classifySshFailure(parseSshStartFailure(raw) ?? { stderr: raw });
  const title = /Connection refused/i.test(raw)
    ? t(
        "{p0} does not accept SSH connections. Turn on SSH there (Remote Login on a Mac), then try again.",
        { p0: name },
      )
    : /Could not resolve|not known|No such host/i.test(raw)
      ? t("No computer was found at this address. Check it, then try again.")
      : failure.kind === "host-key"
        ? t(
            "{p0} has a different SSH key than before. If it was reinstalled, remove its old entry from known_hosts, then try again.",
            { p0: name },
          )
        : failure.kind === "needs-auth"
          ? t("{p0} did not accept the user name or password. Check them, then try again.", {
              p0: name,
            })
          : /different (?:computer|host)/i.test(raw)
            ? t("Another computer answered at this address. Check it, then try again.")
            : /timed out|unreachable|No route to host|reset|closed by|did not answer/i.test(raw)
              ? didNotAnswer(name)
              : /is being set up|is running/i.test(raw)
                ? t("Another setup is still running. Try again when it is done.")
                : t("bycoda could not be set up on {p0}. Try again.", { p0: name });
  return { title, details };
}

/** Why this computer could not answer a device that asked to connect. */
export function pairingRequestProblem(reason: unknown): AddProblem {
  if (reason instanceof PairingProblem) return { title: reason.message };
  return {
    title: t("The device could not be connected. Try again."),
    details: sanitizeConnectionError(errorText(reason)),
  };
}

/** Why pairing with another bycoda computer failed, after a link or an account approval. */
export function pairingProblem(reason: unknown, name: string, via: "link" | "account"): AddProblem {
  if (reason instanceof PairingProblem) return { title: reason.message };
  const raw = errorText(reason);
  const title = /different computer|identity changed/i.test(raw)
    ? t("Another computer answered instead of {p0}. Check that it is on, then try again.", {
        p0: name,
      })
    : /too many/i.test(raw)
      ? t("{p0} got too many requests. Wait a minute, then try again.", { p0: name })
      : /expired|already used|refused|possession proof|ticket|connection ended/i.test(raw)
        ? // An ended connection may have used the one-time ticket, so the same link is not enough.
          via === "link"
          ? t("This link has expired or was already used. Copy a new one on {p0}.", { p0: name })
          : t("{p0} did not accept the request. Try again.", { p0: name })
        : /reach|timed out|did not answer/i.test(raw)
          ? t(
              "{p0} did not answer. Check that both computers are on the same network or use Tailscale, then try again.",
              { p0: name },
            )
          : t("Could not connect to {p0}. Try again.", { p0: name });
  return { title, details: sanitizeConnectionError(raw) };
}
