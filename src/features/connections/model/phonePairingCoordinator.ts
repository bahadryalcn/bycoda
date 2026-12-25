import { MOBILE_PAIRING_TTL_MS } from "../../../integrations/mobile-pairing";
import {
  enablePhoneAccess,
  phoneAccessCode,
  readPhoneAccess,
  readyPhoneRoutes,
} from "./phoneAccess";
import { phonePairingError } from "./phonePairingContract";
import type { RemoteMachine } from "./protocol";
import type { PhoneAccess, PhonePairingApi, PhonePairingState } from "./phonePairingTypes";

const CLOSED: PhonePairingState = { stage: "closed" };
/** Addresses change while the dialog waits, so an older reading is taken again before a code. */
const ACCESS_FRESH_MS = 15_000;

/** A pairing flow owns a short-lived ticket and releases it with its target. */
export class PhonePairingCoordinator {
  private state: PhonePairingState = CLOSED;
  private generation = 0;
  private listeners = new Set<() => void>();
  private pollId: string | undefined;
  private accessReadAt = 0;

  constructor(
    private readonly api: PhonePairingApi,
    private readonly now: () => number = Date.now,
  ) {}

  getSnapshot = (): PhonePairingState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private publish(state: PhonePairingState): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }

  private release(state: PhonePairingState): void {
    if (state.stage === "qr") {
      void this.api.cancel(state.machine, state.session.pairingId).catch(() => {});
    }
  }

  private async readAccess(machine: RemoteMachine): Promise<PhoneAccess> {
    const access = await readPhoneAccess(this.api, machine);
    this.accessReadAt = this.now();
    return access;
  }

  close = (): void => {
    const previous = this.state;
    this.generation++;
    this.publish(CLOSED);
    this.release(previous);
  };

  /** Reads what this computer can offer a phone. Turns nothing on. */
  open = async (machine: RemoteMachine): Promise<void> => {
    const previous = this.state;
    const generation = ++this.generation;
    this.publish({ stage: "checking", machine });
    this.release(previous);
    try {
      const access = await this.readAccess(machine);
      if (generation !== this.generation) return;
      this.publish({ stage: "access", machine, access });
    } catch (error) {
      if (generation !== this.generation) return;
      this.publish({ stage: "error", machine, error: phonePairingError(error) });
    }
  };

  refresh = async (): Promise<void> => {
    const state = this.state;
    if (state.stage === "closed" || state.stage === "checking" || state.stage === "creating")
      return;
    await this.open(state.machine);
  };

  /**
   * The owner's one action: turns on phone access on every private network this computer has and
   * shows a code that carries them all. `lanAddress` picks another address after a failed start.
   */
  showCode = async (lanAddress?: string): Promise<void> => {
    const state = this.state;
    if (state.stage !== "access" && state.stage !== "expired") return;
    const { machine } = state;
    const generation = ++this.generation;
    this.publish({ stage: "creating", machine });
    let pairingId: string | undefined;
    try {
      const fresh =
        state.stage === "access" && Math.abs(this.now() - this.accessReadAt) < ACCESS_FRESH_MS;
      const known = fresh ? state.access : await this.readAccess(machine);
      if (generation !== this.generation) return;
      const access = await enablePhoneAccess(this.api, machine, known, lanAddress);
      if (generation !== this.generation) return;
      if (!readyPhoneRoutes(access).length) {
        this.publish({ stage: "access", machine, access });
        return;
      }
      const created = await this.api.create(machine);
      pairingId = created.pairingId;
      if (generation !== this.generation) {
        await this.api.cancel(machine, created.pairingId).catch(() => {});
        return;
      }
      const code = phoneAccessCode(machine, access, created);
      this.publish({
        stage: "qr",
        machine,
        access,
        session: {
          pairingId: created.pairingId,
          code,
          endsAt: this.now() + MOBILE_PAIRING_TTL_MS,
        },
        remainingSeconds: MOBILE_PAIRING_TTL_MS / 1_000,
      });
    } catch (error) {
      if (pairingId) {
        void this.api.cancel(machine, pairingId).catch(() => {});
      }
      if (generation !== this.generation) return;
      this.publish({ stage: "error", machine, error: phonePairingError(error) });
    }
  };

  tick = (): void => {
    const state = this.state;
    if (state.stage !== "qr") return;
    const remainingSeconds = Math.max(0, Math.ceil((state.session.endsAt - this.now()) / 1_000));
    if (!remainingSeconds) {
      this.publish({ stage: "expired", machine: state.machine });
      this.release(state);
    } else if (remainingSeconds !== state.remainingSeconds) {
      this.publish({ ...state, remainingSeconds });
    }
  };

  check = async (): Promise<void> => {
    this.tick();
    const state = this.state;
    if (state.stage !== "qr" || this.pollId === state.session.pairingId) return;
    const pairingId = state.session.pairingId;
    const generation = this.generation;
    this.pollId = pairingId;
    try {
      const status = await this.api.status(state.machine, pairingId);
      const current = this.state;
      if (
        generation !== this.generation ||
        current.stage !== "qr" ||
        current.session.pairingId !== pairingId
      )
        return;
      if (status.state === "paired") {
        this.publish({
          stage: "paired",
          machine: state.machine,
          deviceName: status.deviceName,
        });
      } else if (status.state === "expired" || status.state === "cancelled") {
        this.publish({ stage: "expired", machine: state.machine });
      } else if (current.statusError) {
        this.publish({ ...current, statusError: undefined });
      }
    } catch (error) {
      const current = this.state;
      if (
        generation === this.generation &&
        current.stage === "qr" &&
        current.session.pairingId === pairingId
      )
        this.publish({ ...current, statusError: phonePairingError(error) });
    } finally {
      if (this.pollId === pairingId) this.pollId = undefined;
    }
  };
}
