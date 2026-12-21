import type {
  LiveStreamLiveAccount,
  LiveStreamLiveStatus,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { normalizeChannel } from "./liveEvents";

export type LiveSectionTarget = "obs" | "go-live" | "source" | "report";

export type LiveObsOverviewState = "not-configured" | "streaming" | "idle" | "configured-unknown";

export type LiveDestinationsOverviewMode =
  | "confirmation"
  | "active"
  | "manual-streaming"
  | "failed"
  | "loading"
  | "error"
  | "idle";

export type LiveOverviewInput = {
  status: LiveStreamStatus;
  live?: LiveStreamLiveStatus;
  accounts?: readonly LiveStreamLiveAccount[];
  accountsPending?: boolean;
  accountsError?: boolean;
};

export type LiveOverview = {
  obs: {
    target: "obs";
    state: LiveObsOverviewState;
    scene?: string;
  };
  destinations: {
    target: "go-live";
    mode: LiveDestinationsOverviewMode;
    liveState?: LiveStreamLiveStatus["state"];
    counts: {
      total: number;
      streaming: number;
      starting: number;
      failed: number;
      ended: number;
    };
    availableCount: number;
  };
  intake: {
    target: "source";
    status: LiveStreamStatus["connection"]["status"];
    platform: LiveStreamStatus["connection"]["platform"];
    channel: string;
    viewers: number;
    connected: boolean;
  };
  session: {
    target: "report";
    totals: LiveStreamStatus["snapshot"]["totals"];
  };
};

function trimOptional(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Projects the four top-level Control Room KPIs from the existing Host snapshots.
 * Never infers live OBS WebSocket connectivity from `obs.configured` alone.
 */
export function buildLiveOverview({
  status,
  live,
  accounts,
  accountsPending = false,
  accountsError = false,
}: LiveOverviewInput): LiveOverview {
  const obsStreaming =
    status.obs.streaming !== undefined ? status.obs.streaming : live?.obsStreaming;
  const obsState: LiveObsOverviewState = !status.obs.configured
    ? "not-configured"
    : obsStreaming === true
      ? "streaming"
      : obsStreaming === false
        ? "idle"
        : "configured-unknown";

  const destinations = live?.destinations ?? [];
  const counts = {
    total: destinations.length,
    streaming: destinations.filter((entry) => entry.state === "streaming").length,
    starting: destinations.filter((entry) => entry.state === "starting").length,
    failed: destinations.filter((entry) => entry.state === "failed").length,
    ended: destinations.filter((entry) => entry.state === "ended").length,
  };
  const hasManagedActivity = Boolean(
    live && (destinations.length > 0 || live.canStop || live.state !== "idle"),
  );

  let mode: LiveDestinationsOverviewMode;
  if (
    live?.needsPlatformConfirmation ||
    live?.state === "uncertain" ||
    live?.state === "owner_step"
  ) {
    mode = "confirmation";
  } else if (
    hasManagedActivity &&
    live &&
    (live.state === "failed" ||
      (counts.total > 0 &&
        counts.failed === counts.total &&
        counts.streaming === 0 &&
        counts.starting === 0))
  ) {
    mode = "failed";
  } else if (hasManagedActivity && counts.total > 0) {
    mode = "active";
  } else if (live?.state === "streaming" || obsStreaming === true) {
    mode = "manual-streaming";
  } else if (accountsPending) {
    mode = "loading";
  } else if (accountsError) {
    mode = "error";
  } else {
    mode = "idle";
  }

  const { connection, snapshot } = status;
  const publicChannel =
    connection.platform === "tiktok" ? normalizeChannel(connection.channel) : "";
  const connected = ["connecting", "connected", "reconnecting"].includes(connection.status);

  return {
    obs: {
      target: "obs",
      state: obsState,
      scene: trimOptional(status.obs.scene) ?? trimOptional(live?.scene),
    },
    destinations: {
      target: "go-live",
      mode,
      liveState: live?.state,
      counts,
      availableCount: accounts?.length ?? 0,
    },
    intake: {
      target: "source",
      status: connection.status,
      platform: connection.platform,
      channel: publicChannel,
      viewers: snapshot.viewers,
      connected,
    },
    session: {
      target: "report",
      totals: snapshot.totals,
    },
  };
}
