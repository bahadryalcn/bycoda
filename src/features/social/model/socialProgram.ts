import type { CampaignVariant, SocialAgent, SocialMedia, SocialPlatform } from "./social";

export const SOCIAL_PROGRAM_CAPABILITY = "social.programs.v2";
export const PROGRAM_STEPS = ["text", "image", "adaptation", "schedule", "publish"] as const;
export type ProgramStep = (typeof PROGRAM_STEPS)[number];
export type ImageProvider = "automatic" | "codex" | "gemini" | "comfyui" | "openai-api";
export type ProgramSchedule = {
  mode: "interval" | "times" | "frequency";
  timeZone: string;
  startsAt: number;
  endsAt?: number;
  days: number[]; // ISO weekdays, Monday=1
  /**
   * Post once a month on this date (1–31), at `times`. A shorter month uses its last day. Needs
   * mode "times" and every weekday in `days`.
   */
  monthDay?: number;
  startTime: string;
  endTime: string;
  times: string[];
  minIntervalMinutes: number;
  maxIntervalMinutes: number;
  frequency: number;
  period: "day" | "week";
};
export type ProgramConfig = {
  name: string;
  projectId: string;
  accountIds: string[];
  brief: {
    topic: string;
    title: string;
    description: string;
    audience: string;
    language: string;
    voice: string;
    cta: string;
    link?: string;
    factIds: string[];
    angles?: string[];
  };
  textAgent?: SocialAgent;
  image: {
    mode: "none" | "existing" | "generate";
    provider: ImageProvider;
    model?: string;
    aspectRatio: "1:1" | "4:5" | "16:9";
    media: SocialMedia[];
  };
  strategy: "unique" | "repeat" | "pool";
  poolCampaignIds: string[];
  approval: { mode: "approved" | "semi" | "automatic"; steps: ProgramStep[] };
  schedule: ProgramSchedule;
  totalPosts: number | null;
  limits: {
    dailyPosts: number;
    dailyGenerations: number;
    totalGenerations: number;
    maxImageGenerations: number;
  };
  youtube?: CampaignVariant["youtube"];
  mediaOverrides?: Record<string, SocialMedia[]>;
};
export type SocialProgram = ProgramConfig & {
  id: string;
  revision: number;
  enabled: boolean;
  cancelled?: boolean;
  reason?: string;
  createdAt: number;
  updatedAt: number;
  executorId: string;
  generationCount: number;
  imageGenerationCount: number;
  generationDay: string;
  dailyGenerationCount: number;
  nextSequence: number;
  nextAt?: number;
  authorization?: { actorId: string; revision: number; signature: string; activatedAt: number };
};
export type ProgramTarget = {
  accountId: string;
  platform: SocialPlatform;
  status:
    | "pending"
    | "generating"
    | "review"
    | "ready"
    | "queued"
    | "succeeded"
    | "failed"
    | "cancelled";
  variant?: CampaignVariant;
  textAgent?: SocialAgent;
  imageProvider?: ImageProvider;
  imageModel?: string;
  imagePrompt?: string;
  approvals: Partial<Record<ProgramStep, string>>;
  generation: {
    attempts: number;
    runId?: string;
    inputSignature?: string;
    startedAt?: number;
    completedAt?: number;
    providerJobId?: string;
    imageProgress?: number;
    transitions: string[];
  };
  campaignId?: string;
  jobId?: string;
  platformId?: string;
  url?: string;
  error?: string;
};
export type SocialOccurrence = {
  settled?: boolean;
  id: string;
  programId: string;
  programRevision: number;
  sequence: number;
  scheduledAt: number;
  originalAt: number;
  revision: number;
  targets: ProgramTarget[];
};
export type ProgramDetail = {
  program: SocialProgram;
  occurrences: SocialOccurrence[];
  firstSample?: SocialOccurrence;
  nextBefore?: number;
};
export type ImageCapability = {
  provider: Exclude<ImageProvider, "automatic">;
  available: boolean;
  reason: string;
  models: string[];
};
export type ProgramFeatures = {
  capability: typeof SOCIAL_PROGRAM_CAPABILITY;
  executorId: string;
  images: ImageCapability[];
  formats: Record<
    string,
    { formats: string[]; reason?: string; requiresReview: boolean; allowsRepeat: boolean }
  >;
};

/** Only the first occurrence of this revision may be carried across activation consent. */
export function activationSample(sample?: Pick<SocialOccurrence, "id" | "revision">) {
  return sample
    ? { expectedOccurrenceId: sample.id, expectedOccurrenceRevision: sample.revision }
    : {};
}

type PlannedPosts = Pick<ProgramDetail, "program" | "occurrences">;

/** The Host still sends a post in the minute after its time; later it gives it a new one. */
const isAhead = (at: number, now: number) => at >= now - 60_000;

/** The times of planned posts still due, the queued ones included. */
function duePosts({ program, occurrences }: PlannedPosts, now: number): number[] {
  return occurrences
    .filter(
      ({ programRevision, scheduledAt, targets }) =>
        programRevision === program.revision &&
        targets.some(({ jobId, status }) =>
          jobId
            ? status === "queued"
            : isAhead(scheduledAt, now) && status !== "failed" && status !== "cancelled",
        ),
    )
    .map(({ scheduledAt }) => scheduledAt);
}

/** How many posts the Host has not planned yet; Infinity without an end. */
const unplannedPosts = ({ totalPosts, nextSequence }: SocialProgram) =>
  Math.max(0, (totalPosts ?? Infinity) - nextSequence);

/** How many posts are still to come. */
export function programPostsLeft(detail: PlannedPosts, now: number): number {
  return duePosts(detail, now).length + unplannedPosts(detail.program);
}

/**
 * When a program posts next, or undefined when no post remains: the earliest post still due. The
 * Host plans posts ahead and `nextAt` follows the last of them, so it counts only while posts
 * remain to be planned. Needs the newest page of `programs.status`.
 */
export function nextProgramPost(detail: PlannedPosts, now: number): number | undefined {
  const { program } = detail;
  const due = duePosts(detail, now);
  if (program.nextAt !== undefined && isAhead(program.nextAt, now) && unplannedPosts(program) > 0)
    due.push(program.nextAt);
  return due.length ? Math.min(...due) : undefined;
}
export function programApprovalSteps(mode: ProgramConfig["approval"]["mode"]): ProgramStep[] {
  return mode === "approved"
    ? [...PROGRAM_STEPS]
    : mode === "semi"
      ? ["text", "image", "schedule"]
      : [];
}
export function programGeneratesImage(p: ProgramConfig, accountId: string) {
  return p.image.mode === "generate" && p.mediaOverrides?.[accountId] === undefined;
}
export function defaultProgram(projectId = "", now = Date.now()): ProgramConfig {
  return {
    name: "",
    projectId,
    accountIds: [],
    brief: {
      topic: "",
      title: "",
      description: "",
      audience: "",
      language: "tr",
      voice: "",
      cta: "",
      factIds: [],
    },
    image: { mode: "none", provider: "automatic", aspectRatio: "1:1", media: [] },
    strategy: "unique",
    poolCampaignIds: [],
    approval: { mode: "semi", steps: programApprovalSteps("semi") },
    schedule: {
      mode: "times",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Istanbul",
      startsAt: now,
      days: [1, 2, 3, 4, 5, 6, 7],
      startTime: "09:00",
      endTime: "18:00",
      times: ["09:00"],
      minIntervalMinutes: 120,
      maxIntervalMinutes: 300,
      frequency: 1,
      period: "day",
    },
    totalPosts: 10,
    limits: {
      dailyPosts: 10,
      dailyGenerations: 30,
      totalGenerations: 100,
      maxImageGenerations: 30,
    },
  };
}
