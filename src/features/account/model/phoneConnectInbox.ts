import {
  AccountApiError,
  type AccountClient,
  type PendingPairRequest,
} from "@bycoda/account-contracts";
import {
  pairSasCode,
  sealPairTicket,
  type PairRandomBytes,
} from "../../../integrations/account-pair-crypto";
import { startForegroundPolling } from "../../../shared/lib/foregroundPolling";

export const PAIR_POLL_VISIBLE_MS = 3_000;
// No mailbox push in the account contract. At 4× this leaves time to surface
// an unsolicited request before its two-minute expiry.
export const PAIR_POLL_DISCOVERY_MS = 12_000;
const pairingListeners = new Set<(open: boolean) => void>();
let pairingViews = 0;

export function watchPairingView() {
  if (++pairingViews === 1) for (const listener of pairingListeners) listener(true);
  return () => {
    if (--pairingViews === 0) for (const listener of pairingListeners) listener(false);
  };
}

export type PhoneConnectInboxDeps = {
  api: Pick<AccountClient, "listPairRequests">;
  onRequests: (requests: PendingPairRequest[]) => void;
  onError?: (error: unknown) => void;
};

/** Polls the pair requests addressed to this computer; a 404 (old API) ends it quietly. */
export function startPhoneConnectInbox(deps: PhoneConnectInboxDeps): () => void {
  let stopped = false;
  let pending = false;
  const poll = startForegroundPolling(tick, PAIR_POLL_DISCOVERY_MS, { immediate: false });
  function updatePeriod() {
    const urgent = pending || pairingViews > 0;
    poll.setPeriod(urgent ? PAIR_POLL_VISIBLE_MS : PAIR_POLL_DISCOVERY_MS, urgent);
  }
  const onPairing = (open: boolean) => {
    updatePeriod();
    if (open) poll.refresh();
  };
  const stop = () => {
    stopped = true;
    pairingListeners.delete(onPairing);
    poll.stop();
  };

  async function tick(): Promise<void> {
    try {
      const list = await deps.api.listPairRequests();
      if (stopped) return;
      pending = list.items.length > 0;
      updatePeriod();
      deps.onRequests(list.items);
    } catch (error) {
      if (error instanceof AccountApiError && error.status === 404) stop();
      else if (!stopped) deps.onError?.(error);
    }
  }

  pairingListeners.add(onPairing);
  updatePeriod();
  poll.refresh();
  return stop;
}

/** The six digits both screens show, so the owner can compare them. */
export const pairRequestCode = (request: PendingPairRequest): string =>
  pairSasCode(request.id, request.phonePublicKey);

/** Binds the sealed box to this request and both devices. Fixed by the protocol; the phone builds the same string. */
export const pairAad = (
  request: Pick<PendingPairRequest, "id" | "phoneDeviceId">,
  desktopDeviceId: string,
  environmentId: string,
): string =>
  `bycoda-pair|${request.id}|${request.phoneDeviceId}|${desktopDeviceId}|${environmentId}`;

export type PairingCodeSource = {
  /** The pairing code object the QR flow would show, from a freshly created owner-gated ticket. */
  code: unknown;
  /** Releases the ticket again when the handoff fails. */
  cancel: () => Promise<void>;
};

export type ApprovePairDeps = {
  api: Pick<AccountClient, "putPairTicket">;
  desktopDeviceId: string;
  environmentId: string;
  createPairingCode: () => Promise<PairingCodeSource>;
  randomBytes?: PairRandomBytes;
};

/** Owner said Allow: create the pairing, seal it to the phone key and hand it to the mailbox. */
export async function approvePairRequest(
  request: PendingPairRequest,
  deps: ApprovePairDeps,
): Promise<void> {
  const source = await deps.createPairingCode();
  try {
    const sealed = await sealPairTicket(
      JSON.stringify(source.code),
      request.phonePublicKey,
      pairAad(request, deps.desktopDeviceId, deps.environmentId),
      deps.randomBytes,
    );
    await deps.api.putPairTicket({ params: { id: request.id }, body: sealed });
  } catch (error) {
    await source.cancel().catch(() => undefined);
    throw error;
  }
}

/** What the handler needs of a request; the account's and the local network's both have it. */
type AskableRequest = Pick<PendingPairRequest, "id" | "createdAt" | "expiresAt">;

export type PairRequestHandlerDeps<T extends AskableRequest = PendingPairRequest> = {
  api: Pick<AccountClient, "denyPairRequest">;
  /**
   * Shows the request until `endsAt` and resolves true on Allow (after running `approve`, which may
   * reject and keep the dialog open) or false on Deny, dismissal or when the time is up.
   */
  ask: (request: T, approve: () => Promise<void>, endsAt: number) => Promise<boolean>;
  approve: (request: T) => Promise<void>;
  onError?: (error: unknown) => void;
  now?: () => number;
};

/**
 * When a request ends on this computer's clock. The account's times count while the clocks agree;
 * otherwise the request's own lifetime runs from when it was first seen here.
 */
function pairRequestEndsAt(request: AskableRequest, now: number): number {
  const created = Date.parse(request.createdAt);
  const expires = Date.parse(request.expiresAt);
  const clocksAgree = now >= created - 30_000 && now < expires;
  return clocksAgree ? expires : now + (expires - created);
}

/** Ids remembered so a request that is still listed is asked once; the oldest are forgotten. */
export const PAIR_SEEN_LIMIT = 100;

/**
 * Asks about one request at a time, each request once; a Deny or dismissal tells the service. A
 * request whose time is up is dropped, so it never holds back the next one.
 * `dispose()` ends it: queued requests are not asked, an answer that arrives later is dropped
 * (no deny, no approve), so a re-run effect or unmount leaves nothing pending.
 */
export function createPairRequestHandler<T extends AskableRequest = PendingPairRequest>(
  deps: PairRequestHandlerDeps<T>,
) {
  const seen = new Set<string>();
  const now = deps.now ?? Date.now;
  let chain: Promise<void> = Promise.resolve();
  let disposed = false;
  const handle = (requests: T[]): void => {
    if (disposed) return;
    for (const request of requests) {
      if (seen.has(request.id)) continue;
      seen.add(request.id);
      if (seen.size > PAIR_SEEN_LIMIT) seen.delete(seen.values().next().value as string);
      const endsAt = pairRequestEndsAt(request, now());
      chain = chain.then(async () => {
        if (disposed || now() >= endsAt) return;
        try {
          const allowed = await deps.ask(
            request,
            async () => {
              if (disposed) throw new Error("This request is no longer being handled.");
              await deps.approve(request);
            },
            endsAt,
          );
          if (!allowed && !disposed && now() < endsAt)
            await deps.api.denyPairRequest({ params: { id: request.id } });
        } catch (error) {
          if (!disposed) deps.onError?.(error);
        }
      });
    }
  };
  return Object.assign(handle, {
    dispose: () => {
      disposed = true;
    },
  });
}
