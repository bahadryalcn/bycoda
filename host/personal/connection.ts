import type { PersonalAccountFailure } from "../../src/shared/model/host-contracts/personal-accounts";
import type { Account } from "./accounts";
import { agenda } from "./calendar/agenda";
import { discover } from "./calendar/discovery";
import { EventRefs } from "./calendar/refs";
import { today } from "./calendar/time";
import { ConnectionFailure } from "./errors";
import { imap } from "./mail/imap";
import { smtp, type Network } from "./mail/smtp";

async function probe(stage: PersonalAccountFailure["stage"], task: () => Promise<unknown>) {
  try {
    await task();
  } catch (error) {
    if (error instanceof ConnectionFailure) throw error;
    const e = error as {
      responseCode?: number;
      message?: string;
      response?: string;
      responseText?: string;
      authenticationFailed?: boolean;
      code?: string;
    };
    const reason = [e.message, e.response, e.responseText].join(" ");
    let code: PersonalAccountFailure["code"] = "unavailable";
    if (
      e.authenticationFailed ||
      e.responseCode === 535 ||
      e.code === "EAUTH" ||
      /authenticationfailed|invalid credentials/i.test(reason)
    )
      code = "wrong_credentials";
    if (/application.specific|app.password/i.test(reason) || e.responseCode === 534)
      code = "app_password_required";
    if (/oauth.*required|basic auth.*disabled/i.test(reason)) code = "oauth_required";
    if (/imap.*disabled|enable imap/i.test(reason)) code = "imap_disabled";
    throw new ConnectionFailure({ stage, code });
  }
}
export async function testAccount(a: Account, signal: AbortSignal, network: Network) {
  if (a.mail) {
    await probe("mail_read", () => imap(a, signal, undefined, network));
    await probe("mail_send", () => smtp(a, signal, undefined, network));
  }
  if (a.calendar)
    await probe("calendar", async () => {
      const [calendar] = await discover(a, signal, network);
      const target = { ...a, collectionUrl: calendar.url.href };
      await agenda(target, signal, today(a.timeZone), network, new EventRefs());
    });
}
