import type { MobileAccessStatus } from "../../../integrations/mobile-access";
import type { MobileAccessMode } from "../../../integrations/mobile-lan";
import type {
  MobilePairingCode,
  MobilePairingStatus,
  MobilePairingTicket,
} from "../../../integrations/mobile-pairing";
import type { RemoteMachine } from "./protocol";

export type PhonePairingCreated = MobilePairingTicket;
export type PhonePairingStatus = MobilePairingStatus;

/** What a computer's two private phone listeners report; one that could not be read is absent. */
export type PhoneAccess = Partial<Record<MobileAccessMode, MobileAccessStatus>>;

export type PhonePairingApi = {
  access(machine: RemoteMachine, mode?: MobileAccessMode): Promise<MobileAccessStatus>;
  enable(
    machine: RemoteMachine,
    mode?: MobileAccessMode,
    address?: string,
  ): Promise<MobileAccessStatus>;
  disable?(machine: RemoteMachine, mode?: MobileAccessMode): Promise<MobileAccessStatus>;
  /** `kind` labels the credential the Host issues; Hosts that predate it ignore it. */
  create(
    machine: RemoteMachine,
    kind?: "phone" | "desktop",
    options?: { readAllFiles?: boolean },
  ): Promise<PhonePairingCreated>;
  status(machine: RemoteMachine, pairingId: string): Promise<PhonePairingStatus>;
  cancel(machine: RemoteMachine, pairingId: string): Promise<void>;
};

export type PhonePairingError =
  | "connection"
  | "host-update"
  | "invalid-response"
  | "management-required";

export type PhonePairingSession = {
  pairingId: string;
  code: MobilePairingCode;
  /** When the code ends on this computer's clock; `code.expiresAt` is the Host's. */
  endsAt: number;
};

export type PhonePairingState =
  | { stage: "closed" }
  | {
      stage: "checking" | "creating";
      machine: RemoteMachine;
    }
  | {
      stage: "access";
      machine: RemoteMachine;
      access: PhoneAccess;
    }
  | {
      stage: "qr";
      machine: RemoteMachine;
      access: PhoneAccess;
      session: PhonePairingSession;
      remainingSeconds: number;
      statusError?: PhonePairingError;
    }
  | {
      stage: "expired";
      machine: RemoteMachine;
    }
  | {
      stage: "paired";
      machine: RemoteMachine;
      deviceName?: string;
    }
  | {
      stage: "error";
      machine: RemoteMachine;
      error: PhonePairingError;
    };

export type PhonePairingFlowProps = {
  machines: RemoteMachine[];
  state: Exclude<PhonePairingState, { stage: "closed" }>;
  onSelect: (machine: RemoteMachine) => void;
  onClose: () => void;
  onRefresh: () => void;
  /** Turns on phone access on this computer's private networks and shows a code for all of them. */
  onShowCode: (lanAddress?: string) => void;
};
