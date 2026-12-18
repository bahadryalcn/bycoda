import { emptyMinutes, setMinute } from "../activity.ts";
import {
  APPEARANCE_SCHEMA_VERSION,
  type AppearanceBackgroundImage,
  type AppearanceImageContentType,
  type AppearanceImageSize,
  type ReportAppearanceRequest,
  type SharedAppearancePayload,
  type SharedAppearanceSummary,
  type StaffHideReason,
} from "../appearances.ts";
import type { HostDeviceAccessReport } from "../hostDeviceAccess.ts";
import { defaultNotificationSettings } from "../notifications.ts";
import type {
  Announcement,
  ConnectInfoUpdate,
  DataExport,
  Device,
  EntitlementsSummary,
  User,
  UserUsageProviderDay,
  UserUsageProviderHour,
} from "../models.ts";
import type { NotificationItem, NotificationSettings } from "../notifications.ts";

export interface MockPairRequest {
  id: string;
  computerDeviceId: string;
  phoneDeviceId: string;
  phonePublicKey: string;
  state: "pending" | "sealed" | "delivered" | "denied" | "expired";
  desktopPublicKey?: string;
  sealed?: string;
  createdAt: string;
  expiresAt: string;
}

interface MockAppearance extends SharedAppearanceSummary {
  hiddenByStaff?: boolean;
  hiddenReason?: StaffHideReason | null;
}

export interface MockAppearanceImageRendition {
  bytes: Uint8Array<ArrayBuffer>;
  contentType: AppearanceImageContentType;
  width: number;
  height: number;
}

export interface MockState {
  user: User;
  entitlements: EntitlementsSummary;
  devices: Map<string, Device>;
  /** Device the mock treats as the caller, set by `POST /v1/devices`. */
  currentDeviceId: string | null;
  pushTokens: Map<string, string>;
  /** Desktop device id to published connect info. */
  connectInfo: Map<string, ConnectInfoUpdate & { updatedAt: string }>;
  pairRequests: Map<string, MockPairRequest>;
  hostDeviceAccess: HostDeviceAccessReport[];
  /** `${deviceId}|${date}` to `{ timeZone, minutes }`. */
  activity: Map<string, { deviceId: string; date: string; timeZone: string; minutes: Uint8Array }>;
  /** `${deviceId}|${date}|${provider}|${model ?? ""}` to uploaded daily provider usage. */
  usageDays: Map<string, UserUsageProviderDay>;
  /** `${deviceId}|${date}|${hour}|${provider}` to uploaded hourly provider usage. */
  usageHours: Map<string, UserUsageProviderHour>;
  settings: NotificationSettings;
  notifications: NotificationItem[];
  announcements: Announcement[];
  exports: Map<string, DataExport>;
  tickets: { id: string; createdAt: string }[];
  feedback: { id: string; createdAt: string; signedIn: boolean }[];
  diagnostics: { id: string; createdAt: string; signedIn: boolean; trigger: string }[];
  appearances: Map<string, MockAppearance>;
  appearanceImages: Map<string, Partial<Record<AppearanceImageSize, MockAppearanceImageRendition>>>;
  ownedAppearanceIds: Set<string>;
  savedAppearanceIds: Set<string>;
  appearanceReports: (ReportAppearanceRequest & { appearanceId: string })[];
  pings: unknown[];
  nextId: number;
}

export type MockSeed = Partial<
  Pick<MockState, "user" | "entitlements" | "announcements" | "hostDeviceAccess">
> & {
  /** Fixed clock for deterministic tests. */
  now?: () => Date;
};

// Two renditions of a generated navy and sea-glass gradient, encoded as PNG.
const midnightPng = {
  full:
    "iVBORw0KGgoAAAANSUhEUgAAABAAAAAJCAIAAAC0SDtlAAABe0lEQVR4nF3K20/aUACA8fMI9nIOp+fQ0xak" +
    "qAViK5dWSwFbqJXGMRgy1k1G2AMzKvGSSIzJlv3xCz6oMfm9fMkHONXi8w1Bd8XdtmgEsNSDpRAaIdzriTuB" +
    "WDgWch7PnA3Z5uQGgOUAWX1cH0rORHIT0rwgzRlxf5KjmWR/x7UpNseoNIDFSMgdC1obYHtIvIQGC/nkkvVX" +
    "LL5j8QPr37OTW7m7ynauaHNJnF+SlSDjs7gdAsmb0u6Cxdfq6FH7+if37Z82+auOnpWzNYvu5eAm21oSZ44P" +
    "pqg8EPUQYHdM/YtstGSDW/XLWh0/qaO18umBna6y3d+0vSCHP3D1HFXO4E5P0DyQqcXYGUrNc9JJqD+jwZz6" +
    "c9KZES+RDieZ2hDtx9DoCXqLV+0tsg9EowUrPjRDZEXo4HTDiqAZwoovGm2h6PL5BqdYaVJKIT0FdcApJqdV" +
    "+XydL9h8wXlh8/k6p1U5xdyi5TTeTcHCK/AWqJjObKRQ8f3xwX/X5EfM8qZ5rgAAAABJRU5ErkJggg==",
  thumb:
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAFCAIAAAD38zoCAAAAfElEQVR4nGPgltLhVTTnV7XjV3PkV7bnlbXk" +
    "kTDmFjdkEDLyEbOLk3DLknDLFXfIErNIFtYN45NzZBAy8xd3SZbyL5b0LhB3TBMxixTU9OKVtmDgU7Xk13YU" +
    "0HMR0HHiU7PhkTPmElXn4Fdg4OCX5xBQ4BRU4hBQALFhCAAKdhKcEDVciQAAAABJRU5ErkJggg==",
};

function midnightRendition(size: AppearanceImageSize): MockAppearanceImageRendition {
  const bytes = Uint8Array.from(atob(midnightPng[size]), (char) => char.charCodeAt(0));
  const header = new DataView(bytes.buffer);
  return {
    bytes,
    contentType: "image/png",
    width: header.getUint32(16),
    height: header.getUint32(20),
  };
}

function communityAppearances(
  now: string,
  midnightImage: AppearanceBackgroundImage,
): Map<string, MockAppearance> {
  type Seed = Pick<
    SharedAppearanceSummary,
    "code" | "name" | "description" | "tags" | "saveCount" | "backgroundImage"
  > & {
    displayName?: string;
    payload: Omit<SharedAppearancePayload, "schema">;
  };
  const samples: Seed[] = [
    {
      code: "midnight-tide",
      name: "Midnight Tide",
      description: "Dark navy surfaces with a cool sea-glass accent.",
      tags: ["blue", "calm"],
      saveCount: 126,
      displayName: "North Studio",
      backgroundImage: midnightImage,
      payload: {
        scheme: "dark",
        hue: 218,
        saturation: 42,
        darkLightness: 9,
        accent: "#69c8df",
        canvasBackground: "tinted",
        background: {
          media: "image",
          scope: "all",
          emptyOpacity: 0.5,
          sessionOpacity: 0.42,
          blur: 0,
          effect: "none",
          veil: true,
        },
        layout: {
          uiScale: 1,
          controlDensity: "comfortable",
          sessionList: { density: "detailed", showModel: true, showBranch: true },
          stripes: {
            projects: false,
            groups: false,
            sessions: true,
            sessionFolders: false,
            tone: "accent",
          },
        },
        motion: {
          crewTheme: "classic",
          workingMascot: "follow-crew",
          showCrew: true,
          crewGrowth: false,
          tabAnimations: true,
        },
        transcript: {
          chatWidth: "wide",
          wordWrap: true,
          transcriptSurface: "reply",
          transcriptSurfaceOpacity: 68,
          transcriptSurfaceBlur: 8,
          transcriptBodyInk: 96,
          transcriptFileRefs: "colored",
          fileToneCode: "teal",
          messageColor: "theme",
          userMessageOpacity: 42,
        },
        gradient: {
          style: "linear",
          angle: 142,
          strength: 32,
          stops: [
            { color: "#18375e", position: 0 },
            { color: "#1c4765", position: 52 },
            { color: "#102438", position: 100 },
          ],
        },
      },
    },
    {
      code: "warm-linen",
      name: "Warm Linen",
      description: "A warm paper canvas with terracotta accents.",
      tags: ["warm", "paper"],
      saveCount: 94,
      payload: {
        scheme: "light",
        hue: 31,
        saturation: 64,
        darkLightness: 11,
        accent: "#b95739",
        canvasBackground: "tinted",
        gradient: {
          style: "solid",
          angle: 0,
          strength: 24,
          stops: [{ color: "#ead7bf", position: 0 }],
        },
      },
    },
    {
      code: "cedar-night",
      name: "Cedar Night",
      description: "Deep forest green with a muted brass accent.",
      tags: ["green", "earthy"],
      saveCount: 71,
      displayName: "Cedar Works",
      payload: {
        scheme: "dark",
        hue: 146,
        saturation: 32,
        darkLightness: 11,
        accent: "#d4b871",
        canvasBackground: "tinted",
        interactionTint: { source: "theme", strength: 100 },
      },
    },
    {
      code: "lilac-mist",
      name: "Lilac Mist",
      description: "A lilac wash with slate ink and violet accents.",
      tags: ["violet", "soft"],
      saveCount: 58,
      payload: {
        scheme: "light",
        hue: 274,
        saturation: 51,
        darkLightness: 12,
        accent: "#7756ac",
        canvasBackground: "tinted",
        textColor: { source: "custom", customColor: "#342e49" },
        gradient: {
          style: "radial",
          angle: 0,
          strength: 28,
          stops: [
            { color: "#dac9f0", position: 0 },
            { color: "#e9e4f7", position: 55 },
            { color: "#fbf8fe", position: 100 },
          ],
        },
      },
    },
    {
      code: "graphite",
      name: "Graphite",
      description: "Neutral surfaces and crisp ink in either system scheme.",
      tags: ["neutral", "minimal"],
      saveCount: 35,
      payload: {
        scheme: "system",
        hue: 0,
        saturation: 0,
        darkLightness: 8,
        accent: null,
        accentReadability: "strong",
      },
    },
  ];
  return new Map(
    samples.map(({ displayName, payload, ...sample }, index) => {
      const id = `community_${sample.code}`;
      const time = new Date(Date.parse(now) - (samples.length - index) * 86_400_000).toISOString();
      return [
        id,
        {
          ...sample,
          id,
          visibility: "public",
          showAuthor: displayName !== undefined,
          author: displayName === undefined ? null : { displayName },
          createdAt: time,
          updatedAt: time,
          payload: { ...payload, schema: APPEARANCE_SCHEMA_VERSION },
        },
      ];
    }),
  );
}

export function createMockState(seed: MockSeed = {}): MockState {
  const now = (seed.now ?? (() => new Date()))().toISOString();
  const earlier = new Date(Date.parse(now) - 3_600_000).toISOString();
  const sampleDevice: Device = {
    id: "dev_sample_laptop",
    name: "Sample laptop",
    platform: "windows",
    osVersion: "Windows 11",
    appVersion: "1.0.0",
    channel: "stable",
    kind: "desktop",
    createdAt: earlier,
    lastSeenAt: earlier,
    revokedAt: null,
  };
  const day = emptyMinutes();
  for (let minute = 9 * 60; minute < 10 * 60; minute++) setMinute(day, minute);
  const date = now.slice(0, 10);
  const full = midnightRendition("full");
  const thumb = midnightRendition("thumb");
  const midnightImage: AppearanceBackgroundImage = {
    // SHA-256 of the big-endian full length followed by the full and thumb PNGs.
    version: "93ab05c53dc5e2fbe4c642948e97125bd984b474d74571a45ab88cfea1c1aadc",
    width: full.width,
    height: full.height,
    bytes: full.bytes.byteLength,
    contentType: full.contentType,
  };

  return {
    user: seed.user ?? {
      id: "usr_mock",
      email: "mock@example.com",
      displayName: "Mock User",
      avatarUrl: null,
      locale: "en",
      timeZone: "Europe/Istanbul",
      createdAt: earlier,
      signInMethods: ["google"],
      deletion: null,
      status: "active",
      deactivatedAt: null,
    },
    entitlements: seed.entitlements ?? {
      planTier: "individual",
      features: { activity_sync: true, devices_max: 10 },
    },
    devices: new Map([[sampleDevice.id, sampleDevice]]),
    currentDeviceId: null,
    pushTokens: new Map(),
    connectInfo: new Map(),
    pairRequests: new Map(),
    hostDeviceAccess: structuredClone(seed.hostDeviceAccess ?? []),
    activity: new Map([
      [
        `${sampleDevice.id}|${date}`,
        { deviceId: sampleDevice.id, date, timeZone: "Europe/Istanbul", minutes: day },
      ],
    ]),
    usageDays: new Map(),
    usageHours: new Map(),
    settings: defaultNotificationSettings(),
    notifications: [
      {
        id: "ntf_1",
        event: "account.new_device_sign_in",
        title: "New sign-in",
        body: "Sample laptop signed in.",
        createdAt: earlier,
        readAt: null,
        dedupeKey: "new_device:dev_sample_laptop",
      },
    ],
    announcements: seed.announcements ?? [
      {
        id: "ann_1",
        title: "Welcome to bycoda accounts",
        body: "Accounts are optional and free.",
        severity: "info",
        publishedAt: earlier,
      },
    ],
    exports: new Map(),
    tickets: [],
    feedback: [],
    diagnostics: [],
    appearances: communityAppearances(now, midnightImage),
    appearanceImages: new Map([["community_midnight-tide", { full, thumb }]]),
    ownedAppearanceIds: new Set(),
    savedAppearanceIds: new Set(),
    appearanceReports: [],
    pings: [],
    nextId: 1,
  };
}
