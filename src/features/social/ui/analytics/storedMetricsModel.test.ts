import { describe, expect, it } from "vitest";
import type { MetricSample } from "../../model/publishingKit";
import type { SocialJob } from "../../model/social";
import type { AnalyticsPostRow } from "./analyticsModel";
import { availableMetrics, dailyGains, rangeDays, withStoredMetrics } from "./storedMetricsModel";

const HOUR = 60 * 60 * 1000;
/** Local wall-clock time in December 2026, so day edges hold in any time zone. */
const at = (day: number, hour = 12, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const days = rangeDays(at(10, 0), 5);
const sample = (jobId: string, time: number, views?: number): MetricSample => ({
  jobId,
  accountId: "a1",
  at: time,
  ...(views === undefined ? {} : { views }),
});

describe("dailyGains", () => {
  it("counts differences, leaves gaps empty and never turns a decrease into a loss", () => {
    const gains = dailyGains({
      // Out of order on purpose.
      samples: [
        sample("j1", at(13), 90),
        sample("j1", at(10), 100),
        sample("j1", at(11), 140),
        sample("j1", at(14), 120),
      ],
      metric: "views",
      publishedAt: new Map([["j1", at(10) - HOUR]]),
      days,
    });
    expect(gains).toEqual([100, 40, 0, 0, 30]);
  });

  it("treats a late or unknown-age first sample as a baseline, per post", () => {
    const gains = dailyGains({
      samples: [
        sample("new", at(11), 10),
        sample("old", at(11), 5000),
        sample("unknown", at(11), 700),
        sample("new", at(12), 25),
        sample("old", at(12), 5010),
        sample("unknown", at(12), 701),
      ],
      metric: "views",
      publishedAt: new Map([
        ["new", at(11) - 48 * HOUR],
        ["old", at(11) - 49 * HOUR],
      ]),
      days,
    });
    expect(gains).toEqual([0, 10, 26, 0, 0]);
  });

  it("splits at local midnight and uses a pre-range sample only as the baseline", () => {
    const gains = dailyGains({
      samples: [
        sample("j1", at(9, 23, 59), 50),
        sample("j1", at(10, 0, 0), 60),
        sample("j1", at(10, 23, 59), 75),
        sample("j1", at(11, 0, 0), 80),
      ],
      metric: "views",
      publishedAt: new Map([["j1", at(1)]]),
      days,
    });
    expect(gains).toEqual([25, 5, 0, 0, 0]);
  });
});

it("offers only metrics that have data", () => {
  expect(availableMetrics([sample("j1", at(10)), { ...sample("j2", at(10)), likes: 0 }])).toEqual([
    "likes",
  ]);
});

it("fills post rows from the newest stored sample only where live metrics are missing", () => {
  const job = (id: string, patch: Partial<SocialJob>) =>
    ({ id, kind: "publish", campaignId: "c1", accountId: "a1", ...patch }) as SocialJob;
  const row = { id: "c1", metricsScore: null } as AnalyticsPostRow;
  const [filled] = withStoredMetrics({
    rows: [row],
    jobs: [job("j1", { platformId: "live" }), job("j2", { platformId: "stored" })],
    accountId: "",
    samples: [sample("j2", at(12), 30), sample("j2", at(11), 20), sample("j1", at(12), 999)],
    liveByPostId: { live: { views: 100 } },
  });
  expect(filled.metrics).toEqual({ views: 130 });
  expect(filled.storedAt).toBe(at(12));

  const [untouched] = withStoredMetrics({
    rows: [row],
    jobs: [job("j1", { platformId: "live" })],
    accountId: "",
    samples: [sample("j1", at(12), 999)],
    liveByPostId: { live: { views: 100 } },
  });
  expect(untouched.storedAt).toBeUndefined();
});
