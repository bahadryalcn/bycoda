import {
  ModelRoutingItemChoiceSchema,
  type ModelRoutingItemChoice,
} from "../../../shared/model/host-contracts/model-routing";
import { isRemoteProvider, type RemoteProvider } from "../../connections/model/protocol";
import type { RuntimeMode } from "../../sessions/model/session";
import { parseAppearance, parseAvatar, parseHandle, type CrewAppearance } from "./crewIdentity";
import { parseCrewTools, type CrewToolProfile } from "./crewTools";
import type { MemberAvatarChoice } from "./memberAvatarTraits";

export const HOST_CREWS = "crews.v1";
export const HOST_CREW_TASKS = "crews.tasks.v1";
export const HOST_CREW_RUN_DELETE = "crews.run-delete.v1";
export const HOST_CREW_DELETE = "crews.delete.v1";
/** Library members carry specialty groups and crews remember which profile a member came from. */
export const HOST_CREW_AGENT_GROUPS = "crews.agent-groups.v1";
/** Renaming or deleting a library group is one atomic Host call (`crews.agent.group.update`). */
export const HOST_CREW_AGENT_GROUP_UPDATE = "crews.agent-group-update.v1";
export const HOST_CREW_ACCESS = "crews.access.v1";
/** Members carry an avatar choice and handle; crews carry their appearance. */
export const HOST_CREW_IDENTITY = "crews.identity.v1";
/** Host-wide owner read of crew members currently working (`crews.active.list`). */
export const HOST_CREW_ACTIVE = "crews.active.v1";
/** Read the active and paused managed sessions without loading the Crew directory. */
export const HOST_CREW_MANAGED_LIST = "crews.managed-list.v1";
/** Owner `@member` ask: one library member runs in its own conversation (`crews.member.ask`). */
export const HOST_CREW_MEMBER_ASK = "crews.member.ask.v1";
/** Members carry a tool profile the Host enforces on their Conversation Tool calls. */
export const HOST_CREW_TOOLS = "crews.tools.v1";
export const CREW_CAPABILITIES = [
  "code",
  "review",
  "image-generation",
  "vision",
  "browser",
  "terminal",
  "subagents",
] as const;
export type CrewCapability = (typeof CREW_CAPABILITIES)[number];
export type CrewRole = "coordinator" | "specialist" | "reviewer" | "advisor";
export type CrewCandidate = {
  id: string;
  harness: RemoteProvider;
  model: string;
  providerAccountId?: string;
  modelSettings: Record<string, string>;
  capabilities: Partial<
    Record<
      CrewCapability,
      { state: "available" | "unavailable" | "unknown"; observedAt: number; source: string }
    >
  >;
};
export type CrewAgent = {
  id: string;
  name: string;
  role: CrewRole;
  instructions: string;
  selection: "fixed" | "automatic";
  modelChoice?: ModelRoutingItemChoice;
  candidates: CrewCandidate[];
  /** Specialty groups such as UI or Mobile; independent from the working role. */
  groups?: string[];
  /** The library profile this member follows until the crew customizes it. */
  source?: { id: string; updatedAt: number };
  /** The crew edited this linked member, so library edits no longer apply to it. */
  customized?: true;
  /** Owner-picked look; parts left out come from the member's seed. */
  avatar?: MemberAvatarChoice;
  /** Lowercase `@handle`; unique among library members of one visibility. */
  handle?: string;
  /** Narrows the member's session tools; absent means unchanged. */
  tools?: CrewToolProfile;
};
export type CrewPolicy = {
  maxParallel: number;
  maxAssignments: number;
  maxRunMinutes: number;
  allowSubagents: boolean;
  delegateApprovals?: boolean;
  /** Access mode for every member session of a run started from the owner UI. */
  runtimeMode?: RuntimeMode;
};
export type SavedCrewAgent = CrewAgent & { projectId?: string; updatedAt: number };
export type CrewDefinition = {
  id: string;
  name: string;
  projectId?: string;
  agents: CrewAgent[];
  policy: CrewPolicy;
  appearance?: CrewAppearance;
  updatedAt: number;
};
/**
 * `crews.list` clips each message preview to at most this many UTF-16 code units at a grapheme
 * boundary (host/crews/crews.ts), setting `previewTruncated: true` on actual loss, and omits
 * `launch`. `crews.get` returns the full stored message text.
 */
export const CREW_LIST_MESSAGE_LIMIT = 1000;
export type CrewMessage = {
  id: string;
  from: string;
  text: string;
  taskId?: string;
  createdAt: number;
  resolvedAt?: number;
  /** True when the stored message itself was shortened at its storage cap. */
  truncated?: boolean;
  /** True when a list view clipped this message to a preview; `crews.get` returns full stored text. */
  previewTruncated?: boolean;
  routingWait?: {
    memberId: string;
    required: CrewCapability[];
    nextResetAt?: number;
    requestFingerprint?: string;
  };
};
export type CrewAssignment = {
  id: string;
  memberId: string;
  taskId: string;
  title: string;
  files?: string[];
  integration?: boolean;
  candidate: CrewCandidate;
  reason: string;
  estimatedCost?: number;
  requestFingerprint?: string;
};
export type CrewRun = {
  attachments?: import("../../connections/public/protocol").RemoteAttachment[];
  /** Short work title from the delivery's first line; older runs derive it from their launch. */
  title?: string;
  sourceTaskId?: string;
  requestedBySessionId?: string;
  id: string;
  projectId: string;
  definition: CrewDefinition;
  status: "active" | "paused" | "finished";
  coordinatorSessionId?: string;
  coordinatorCandidate?: CrewCandidate;
  /** No session exists yet; retry routing on the next scheduler tick/reset. */
  routingWait?: { nextResetAt?: number };
  launch?: { candidate: CrewCandidate; runtimeMode: RuntimeMode; prompt: string };
  requestFingerprint?: string;
  assignments: CrewAssignment[];
  messages: CrewMessage[];
  notifications: Record<string, string>;
  pendingDelivery?: { commandId: string; text: string; notifications: Record<string, string> };
  createdAt: number;
  updatedAt: number;
  error?: string;
};
/** A delivery's first non-empty line, shortened; never the whole prompt. */
export function crewWorkTitle(prompt: string | undefined): string | undefined {
  const line = prompt
    ?.split(/\r?\n/)
    .map((part) => part.trim())
    .find(Boolean);
  if (!line) return undefined;
  return line.length > 72 ? `${line.slice(0, 71).trimEnd()}…` : line;
}
export const defaultCrewPolicy: CrewPolicy = {
  maxParallel: 2,
  maxAssignments: 20,
  maxRunMinutes: 30,
  allowSubagents: false,
};

const record = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid crew object");
  return value as Record<string, unknown>;
};
const text = (value: unknown, max = 200): string => {
  if (typeof value !== "string" || !value.trim() || value.length > max)
    throw new Error("Invalid crew text");
  return value.trim();
};
const number = (value: unknown, min: number, max: number): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw new Error("Invalid crew number");
  return value;
};
export function parseCrewCandidate(value: unknown): CrewCandidate {
  const c = record(value);
  if (!isRemoteProvider(c.harness)) throw new Error("Invalid crew provider");
  const settings = record(c.modelSettings ?? {});
  if (
    Object.keys(settings).length > 32 ||
    Object.values(settings).some((v) => typeof v !== "string" || v.length > 256)
  )
    throw new Error("Invalid model settings");
  const capabilities: CrewCandidate["capabilities"] = {};
  for (const [key, value] of Object.entries(record(c.capabilities ?? {}))) {
    if (!CREW_CAPABILITIES.includes(key as CrewCapability)) throw new Error("Unknown capability");
    const evidence = record(value);
    if (!["available", "unavailable", "unknown"].includes(String(evidence.state)))
      throw new Error("Invalid capability evidence");
    capabilities[key as CrewCapability] = {
      state: evidence.state as "available",
      observedAt: number(evidence.observedAt, 0, Number.MAX_SAFE_INTEGER),
      source: text(evidence.source, 500),
    };
  }
  return {
    id: text(c.id),
    harness: c.harness,
    model: text(c.model),
    ...(c.providerAccountId === undefined ? {} : { providerAccountId: text(c.providerAccountId) }),
    modelSettings: settings as Record<string, string>,
    capabilities,
  };
}
export function parseCrewAgent(value: unknown): CrewAgent {
  const a = record(value);
  if (!["coordinator", "specialist", "reviewer", "advisor"].includes(String(a.role)))
    throw new Error("Invalid crew role");
  if (a.selection !== "fixed" && a.selection !== "automatic")
    throw new Error("Invalid member selection");
  if (!Array.isArray(a.candidates) || !a.candidates.length || a.candidates.length > 20)
    throw new Error("Choose at least one model per member");
  const candidates = a.candidates.map(parseCrewCandidate);
  if (new Set(candidates.map((c) => c.id)).size !== candidates.length)
    throw new Error("Duplicate candidate IDs");
  let groups: string[] | undefined;
  if (a.groups !== undefined) {
    if (!Array.isArray(a.groups) || a.groups.length > 12) throw new Error("Invalid member groups");
    groups = [...new Set(a.groups.map((group) => text(group, 40)))];
  }
  let source: CrewAgent["source"];
  if (a.source !== undefined) {
    const s = record(a.source);
    source = { id: text(s.id), updatedAt: number(s.updatedAt, 0, Number.MAX_SAFE_INTEGER) };
  }
  const avatar = a.avatar === undefined ? undefined : parseAvatar(a.avatar);
  const handle = a.handle === undefined ? undefined : parseHandle(a.handle);
  const tools = a.tools === undefined ? undefined : parseCrewTools(a.tools);
  return {
    id: text(a.id),
    name: text(a.name),
    role: a.role as CrewRole,
    instructions: typeof a.instructions === "string" ? a.instructions.slice(0, 12000) : "",
    selection: a.selection,
    ...(a.modelChoice === undefined
      ? {}
      : { modelChoice: ModelRoutingItemChoiceSchema.parse(a.modelChoice) }),
    candidates,
    ...(groups?.length ? { groups } : {}),
    ...(source ? { source } : {}),
    ...(a.customized === true ? { customized: true as const } : {}),
    ...(avatar ? { avatar } : {}),
    ...(handle ? { handle } : {}),
    ...(tools ? { tools } : {}),
  };
}

export function parseCrewDefinition(value: unknown): CrewDefinition {
  const input = record(value);
  const p = record(input.policy);
  if (!Array.isArray(input.agents) || input.agents.length < 3 || input.agents.length > 20)
    throw new Error("Choose 3 to 20 crew members, including a coordinator and reviewer");
  const agents = input.agents.map(parseCrewAgent);
  if (new Set(agents.map((a) => a.id)).size !== agents.length)
    throw new Error("Duplicate crew members");
  const handles = agents.flatMap((a) => (a.handle ? [a.handle] : []));
  if (new Set(handles).size !== handles.length) throw new Error("Duplicate member handles");
  if (
    agents.filter((a) => a.role === "coordinator").length !== 1 ||
    agents.filter((a) => a.role === "reviewer").length !== 1 ||
    !agents.some((a) => a.role === "specialist")
  )
    throw new Error("A crew needs one coordinator, one reviewer and a specialist");
  const maxParallel = number(p.maxParallel, 1, 4);
  const maxAssignments = number(p.maxAssignments, 1, 20);
  if (!Number.isInteger(maxParallel) || !Number.isInteger(maxAssignments))
    throw new Error("Crew limits must be integers");
  const appearance = input.appearance === undefined ? undefined : parseAppearance(input.appearance);
  return {
    id: text(input.id),
    name: text(input.name),
    ...(input.projectId === undefined ? {} : { projectId: text(input.projectId) }),
    agents,
    ...(appearance ? { appearance } : {}),
    policy: {
      maxParallel,
      maxAssignments,
      maxRunMinutes: number(p.maxRunMinutes, 1, 240),
      allowSubagents: p.allowSubagents === true,
      delegateApprovals: p.delegateApprovals === true,
      ...(p.runtimeMode === undefined ? {} : { runtimeMode: crewRuntimeMode(p.runtimeMode) }),
    },
    updatedAt: typeof input.updatedAt === "number" ? input.updatedAt : 0,
  };
}

const CREW_RUNTIME_MODES: readonly RuntimeMode[] = [
  "supervised",
  "auto-accept-edits",
  "auto",
  "full-access",
];
function crewRuntimeMode(value: unknown): RuntimeMode {
  const mode = CREW_RUNTIME_MODES.find((m) => m === value);
  if (!mode) throw new Error("Invalid crew access");
  return mode;
}

/** Required capability gates always precede preferences. Unknown is not support. */
export function selectCrewCandidate(
  agent: CrewAgent,
  _policy: CrewPolicy,
  required: CrewCapability[],
  available: (candidate: CrewCandidate) => boolean,
  now = Date.now(),
): { candidate: CrewCandidate; reason: string } {
  const candidate = (
    agent.selection === "fixed" ? agent.candidates.slice(0, 1) : agent.candidates
  ).find(
    (c) =>
      available(c) &&
      required.every((key) => {
        const evidence = c.capabilities[key];
        return (
          evidence?.state === "available" &&
          evidence.observedAt <= now &&
          now - evidence.observedAt < 24 * 60 * 60 * 1000
        );
      }),
  );
  if (!candidate)
    throw new Error(
      `No eligible model for ${agent.name}. Check required capabilities and model availability.`,
    );
  return {
    candidate,
    reason: `${agent.selection}; required capabilities ${required.join(", ") || "none"}`,
  };
}

/** Conservative lease comparison; root scope excludes all concurrent writers. */
export function crewScopesOverlap(a: readonly string[], b: readonly string[]): boolean {
  const normalized = (s: string) => s.replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
  return a.some((left) =>
    b.some((right) => {
      const l = normalized(left),
        r = normalized(right);
      return l === "." || r === "." || l === r || l.startsWith(`${r}/`) || r.startsWith(`${l}/`);
    }),
  );
}
export function parseCrewScopes(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    !value.length ||
    value.length > 64 ||
    value.some(
      (p) =>
        typeof p !== "string" ||
        !p.trim() ||
        p.length > 500 ||
        p.includes("\0") ||
        p.includes(":") ||
        p.startsWith("/") ||
        p.startsWith("\\") ||
        p.replace(/\\/g, "/").split("/").includes(".."),
    )
  )
    throw new Error("Choose project-relative file scopes without traversal");
  return [
    ...new Set(
      value.map(
        (p: string) =>
          p
            .replace(/\\/g, "/")
            .split("/")
            .filter((part) => part && part !== ".")
            .join("/") || ".",
      ),
    ),
  ];
}
