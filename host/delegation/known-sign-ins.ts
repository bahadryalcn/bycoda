import { elapsedSince, monotonicNow } from "../../src/shared/lib/time/timestamps";
import { withTimeout } from "../../src/shared/lib/withTimeout";

type SignIn = "signedIn" | "signedOut" | "unknown";

const FRESH_MS = 5 * 60_000;
/** The owner may sign in at any time, and until then the provider's models stay hidden. */
const SIGNED_OUT_FRESH_MS = 30_000;

/**
 * The last sign-in answer of every provider account. Asking a provider's CLI can take seconds or
 * hang, so only a caller that needs this very provider waits for it, and never without a limit.
 */
export class KnownSignIns {
  private readonly known = new Map<
    string,
    { status: SignIn; at?: number; running?: Promise<SignIn> }
  >();

  constructor(private readonly probe: (provider: string, account?: string) => Promise<SignIn>) {}

  /** What is known, at once unless `waitMs` allows a wait. Renews an old answer in the background. */
  async read(provider: string, account: string | undefined, waitMs = 0): Promise<SignIn> {
    const last = this.known.get(this.key(provider, account));
    const signedOut = last?.status === "signedOut";
    const fresh =
      last?.at !== undefined &&
      elapsedSince(last.at) < (signedOut ? SIGNED_OUT_FRESH_MS : FRESH_MS);
    // A caller that can wait asks a signed-out provider again.
    if (last && fresh && !(waitMs && signedOut)) return last.status;
    const answer = this.ask(provider, account);
    if (waitMs) await withTimeout(answer, waitMs, "Provider sign-in").catch(() => undefined);
    return this.known.get(this.key(provider, account))!.status;
  }

  /** A new answer, or "unknown" after `waitMs`. */
  async check(provider: string, account: string | undefined, waitMs: number): Promise<SignIn> {
    return await withTimeout(this.ask(provider, account), waitMs, "Provider sign-in").catch(
      () => "unknown" as const,
    );
  }

  private key(provider: string, account = "default") {
    return `${provider}:${account}`;
  }

  /** Joins the running check. An answer of "unknown" keeps the earlier definite one. */
  private ask(provider: string, account: string | undefined): Promise<SignIn> {
    const key = this.key(provider, account);
    const entry = this.known.get(key) ?? { status: "unknown" as SignIn };
    this.known.set(key, entry);
    return (entry.running ??= this.probe(provider, account)
      .catch(() => "unknown" as const)
      .then((status) => {
        entry.at = monotonicNow();
        entry.running = undefined;
        if (status !== "unknown") entry.status = status;
        return status;
      }));
  }
}
