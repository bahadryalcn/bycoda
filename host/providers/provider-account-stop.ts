import { withTimeout } from "../../src/shared/lib/withTimeout";
import { NativeGuardianChild } from "../provider-guardian";
import type { ProviderChild } from "./provider-child";

const STOP_DEADLINE_MS = 20_000;

export type ProviderAccountRef = { provider: string; id: string };

const key = ({ provider, id }: ProviderAccountRef) => `${provider}:${id}`;

/** Every provider CLI of this Host belongs to one account; a spawn without one uses the default. */
export function spawnAccount(args: Record<string, unknown>): ProviderAccountRef | undefined {
  const account = args.account as { provider?: string; id?: string } | undefined;
  const provider = account?.provider ?? args.binaryProvider;
  return typeof provider === "string" ? { provider, id: account?.id || "default" } : undefined;
}

/**
 * Stops the CLIs of an account before its credentials go away, and starts none until that work
 * ends: a CLI that is still running could write the credentials again.
 */
export class ProviderAccountStop {
  private readonly closed = new Set<string>();
  private readonly owners = new WeakMap<ProviderChild, string>();

  constructor(
    private readonly children: () => Iterable<ProviderChild>,
    private readonly retire: (child: ProviderChild) => Promise<void>,
    private readonly deadlineMs = STOP_DEADLINE_MS,
  ) {}

  assertOpen(account: ProviderAccountRef | undefined): void {
    if (account && this.closed.has(key(account)))
      throw new Error("This account is being removed or signed out.");
  }

  own(child: ProviderChild, account: ProviderAccountRef | undefined): void {
    if (account) this.owners.set(child, key(account));
  }

  async run<T>(account: ProviderAccountRef, work: () => Promise<T>): Promise<T> {
    const id = key(account);
    this.assertOpen(account);
    this.closed.add(id);
    try {
      const running = [...this.children()].filter((child) => this.owners.get(child) === id);
      const stopped = await Promise.all(running.map((child) => this.stop(child)));
      if (stopped.includes(false))
        throw new Error(
          "A running process of this account could not be stopped. Nothing was removed. Try again.",
        );
      return await work();
    } finally {
      this.closed.delete(id);
    }
  }

  private async stop(child: ProviderChild): Promise<boolean> {
    try {
      await withTimeout(this.retire(child), this.deadlineMs, "Provider account stop");
      return true;
    } catch (error) {
      // Off Windows a guardian cannot verify descendants, so its rejected proof alone is no failure.
      const known = child instanceof NativeGuardianChild && !child.retirementUnknown;
      const gone = ![...this.children()].includes(child);
      if (known && gone) return true;
      console.warn("[host] a provider process of a removed account did not stop:", error);
      return false;
    }
  }
}
