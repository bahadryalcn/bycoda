import { describe, expect, it } from "vitest";
import type {
  LiveStreamLiveAccount,
  LiveStreamLiveStatus,
  LiveStreamStatus,
} from "../../../shared/model/host-contracts/live-stream";
import { buildLiveOverview } from "./liveOverview";

function makeStatus(overrides: Partial<LiveStreamStatus> = {}): LiveStreamStatus {
  return {
    connection: {
      platform: "tiktok",
      channel: "",
      attempts: 0,
      status: "idle",
    },
    snapshot: {
      viewers: 0,
      totals: { diamonds: 0, gifts: 0, comments: 0, likes: 0, follows: 0, peakViewers: 0 },
      topGifters: [],
    },
    obs: {
      configured: false,
    },
    eulerKeyConfigured: false,
    events: [],
    ...overrides,
  };
}

describe("buildLiveOverview", () => {
  it("reports OBS honestly as configured-unknown when configured without a live probe result", () => {
    const overview = buildLiveOverview({
      status: makeStatus({ obs: { configured: true, scene: "Main Scene" } }),
    });
    expect(overview.obs).toEqual({
      target: "obs",
      state: "configured-unknown",
      scene: "Main Scene",
    });
  });

  it("distinguishes OBS not configured, idle, and streaming states", () => {
    expect(
      buildLiveOverview({ status: makeStatus({ obs: { configured: false } }) }).obs.state,
    ).toBe("not-configured");
    expect(
      buildLiveOverview({ status: makeStatus({ obs: { configured: true, streaming: false } }) }).obs
        .state,
    ).toBe("idle");
    expect(
      buildLiveOverview({
        status: makeStatus({ obs: { configured: true, streaming: true, scene: "Live" } }),
      }).obs,
    ).toEqual({
      target: "obs",
      state: "streaming",
      scene: "Live",
    });
  });

  it("summarizes idle Social accounts and active/uncertain destinations", () => {
    const accounts: LiveStreamLiveAccount[] = [
      { accountId: "yt-1", platform: "youtube", label: "Studio" },
      { accountId: "tt-1", platform: "tiktok", label: "Live" },
    ];
    const idleOverview = buildLiveOverview({
      status: makeStatus(),
      live: { state: "idle", canStop: false, destinations: [] },
      accounts,
    });
    expect(idleOverview.destinations.mode).toBe("idle");
    expect(idleOverview.destinations.availableCount).toBe(2);

    const activeLive: LiveStreamLiveStatus = {
      state: "streaming",
      canStop: true,
      destinations: [
        {
          accountId: "yt-1",
          platform: "youtube",
          label: "Studio",
          orientation: "horizontal",
          state: "streaming",
        },
        {
          accountId: "tt-1",
          platform: "tiktok",
          label: "Live",
          orientation: "vertical",
          state: "failed",
          reason: "RELAY_FAILED",
        },
      ],
    };
    const activeOverview = buildLiveOverview({
      status: makeStatus({ obs: { configured: true, streaming: true } }),
      live: activeLive,
      accounts,
    });
    expect(activeOverview.destinations.mode).toBe("active");
    expect(activeOverview.destinations.counts).toEqual({
      total: 2,
      streaming: 1,
      starting: 0,
      failed: 1,
      ended: 0,
    });

    const uncertainOverview = buildLiveOverview({
      status: makeStatus({ obs: { configured: true, streaming: false } }),
      live: {
        ...activeLive,
        state: "uncertain",
        needsPlatformConfirmation: true,
        reason: "STOP_UNCERTAIN",
      },
      accounts,
    });
    expect(uncertainOverview.destinations.mode).toBe("confirmation");
  });

  it("reports manual OBS streaming when no managed destinations exist", () => {
    const overview = buildLiveOverview({
      status: makeStatus({ obs: { configured: true, streaming: true } }),
      live: { state: "idle", canStop: false, destinations: [] },
    });
    expect(overview.destinations.mode).toBe("manual-streaming");
  });

  it("normalizes public channel handle for intake and exposes session totals", () => {
    const overview = buildLiveOverview({
      status: makeStatus({
        connection: {
          platform: "tiktok",
          channel: "https://www.tiktok.com/@creator_live",
          attempts: 1,
          status: "connected",
        },
        snapshot: {
          viewers: 142,
          totals: {
            diamonds: 520,
            gifts: 14,
            comments: 87,
            likes: 310,
            follows: 9,
            peakViewers: 180,
          },
          topGifters: [],
        },
      }),
    });
    expect(overview.intake).toEqual({
      target: "source",
      status: "connected",
      platform: "tiktok",
      channel: "creator_live",
      viewers: 142,
      connected: true,
    });
    expect(overview.session).toEqual({
      target: "report",
      totals: {
        diamonds: 520,
        gifts: 14,
        comments: 87,
        likes: 310,
        follows: 9,
        peakViewers: 180,
      },
    });
  });
});
