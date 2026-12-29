/** A Host that keeps the records of the Rules screen, so a test sees what a write changed on screen. */
import type { CaptureRule } from "../../model/audience";
import type { AutonomyPolicy } from "../../model/autonomy";
import type { Sequence, SequenceEnrollment } from "../../model/outreach";
import {
  COLLECT_NEEDS,
  missingAccess,
  replyPermissions,
  seriesPermissions,
} from "../../model/ruleForms";
import type {
  PublicFact,
  SocialAccount,
  SocialPermission,
  SocialProjectProfile,
  SocialRule,
  SocialWorkspaceQuery,
} from "../../model/social";
import type { RuleAccess } from "../../model/socialActions";
import type { SocialClient } from "../../model/socialClient";
import { FEED_NEEDS, FOLLOW_UP_NEEDS, REPEAT_NEEDS, type RulesInput } from "./ruleRows";
import { followUp, input, policy, replyRule } from "./rulesTestKit";

type Fields = Record<string, unknown>;
export type HostCall = { action: string; input: Fields };

const READS = /\.(list|get|stats|status|waiting|access)$/;
/** Enrollments come in pages this small, so a test meets the second page. */
const PEOPLE_PAGE = 2;

type Extra = {
  enrollments?: SequenceEnrollment[];
  /** Names by person; the others are called by their id. */
  people?: Record<string, string>;
  profiles?: SocialProjectProfile[];
};

const forEachAccount = (accountIds: readonly string[], needs: readonly SocialPermission[]) =>
  new Map(accountIds.map((id) => [id, needs]));

export function rulesHost(records: Partial<RulesInput> & Extra = {}) {
  const state = {
    enrollments: [] as SequenceEnrollment[],
    people: {} as Record<string, string>,
    profiles: [] as SocialProjectProfile[],
    ...input(),
    ...records,
  };
  const calls: HostCall[] = [];
  /** Actions that fail, with the Host's text. */
  const failing = new Map<string, string>();
  /** Actions the Host carries out while its answer gets lost. */
  const lost = new Set<string>();
  /** Answers of actions that store nothing here. */
  const answers = new Map<string, unknown>();
  /** `old`: a released Host, which knows neither `access`, new facts, feed versions nor these reads. */
  const mode = { old: false };
  const refuseUnknown = (action: string, fields: Fields) => {
    if (["automations.waiting", "rules.access", "feeds.setEnabled"].includes(action))
      throw new Error("Unsupported social operation.");
    const unknown = [
      "access",
      "profileFacts",
      ...(action === "feeds.save" ? ["expectedUpdatedAt"] : []),
    ].filter((name) => fields[name] !== undefined);
    if (!unknown.length) return;
    // The one action that drops what it does not know, and then misses the access.
    if (action === "automations.activate")
      throw new Error("Grant this project's draft permission before activating the rule.");
    throw new Error(`Unknown or protected social field. Unexpected: ${unknown.join(", ")}.`);
  };

  /** What the project still misses, from this Host's own records. Undefined when it turns nothing on. */
  const needOf = (action: string, fields: Fields): readonly RuleAccess[] | undefined => {
    if (fields.enabled === false) return undefined;
    const missing = (
      projectId: string,
      accountIds: readonly string[],
      needs: readonly SocialPermission[],
    ) => missingAccess(state.accounts, projectId, forEachAccount(accountIds, needs));
    switch (action) {
      case "automations.activate": {
        const rule = state.reply.find((item) => item.id === fields.id);
        return rule && missing(rule.projectId, [rule.accountId], replyPermissions(rule.mode));
      }
      case "sequences.start":
      case "sequences.resume": {
        const item = state.series.find((one) => one.id === fields.sequenceId);
        const list = state.lists.find((one) => one.id === item?.listId);
        return (
          item &&
          missingAccess(state.accounts, list?.projectIds[0] ?? "", seriesPermissions(item.steps))
        );
      }
      case "programs.activate": {
        const program = state.repeats.find((item) => item.id === fields.id);
        return program && missing(program.projectId, program.accountIds, REPEAT_NEEDS);
      }
      case "captureRules.save":
      case "captureRules.setEnabled": {
        const rule =
          action === "captureRules.save"
            ? (fields as unknown as CaptureRule)
            : state.collect.find((item) => item.id === fields.id);
        const project = state.lists.find((item) => item.id === rule?.targetListId)?.projectIds[0];
        return rule?.source.accountId && project && !rule.system
          ? missing(project, [rule.source.accountId], COLLECT_NEEDS)
          : [];
      }
      case "feeds.save":
        return missing(String(fields.projectId), fields.accountIds as string[], FEED_NEEDS);
      case "feeds.setEnabled": {
        const item = state.feeds.find((one) => one.id === fields.id);
        return item && missing(item.projectId, item.accountIds, FEED_NEEDS);
      }
      case "boosts.setEnabled": {
        const rule = state.followUps.find((item) => item.id === fields.id);
        return rule && missing(rule.projectId, [rule.accountId], FOLLOW_UP_NEEDS);
      }
    }
    return undefined;
  };
  /** Refuses access that is not exactly what the rule needs now. */
  const checkAccess = (action: string, fields: Fields) => {
    const need = needOf(action, fields);
    const flat = (access: readonly RuleAccess[] = []) =>
      JSON.stringify(
        access
          .flatMap(({ accountId, projectId, add = [] }) =>
            add.map((permission) => `${projectId} ${accountId} ${permission}`),
          )
          .sort(),
      );
    if (need && flat(need) !== flat(fields.access as RuleAccess[] | undefined))
      throw new Error("RULE_ACCESS_CHANGED: This rule or its access changed. Review it again.");
  };
  /** A write names the version of the feed or follow-up, and the text of the facts, it was made for. */
  const checkReviewed = (action: string, fields: Fields) => {
    const dated = [...state.feeds, ...state.followUps].find((item) => item.id === fields.id);
    if (fields.expectedUpdatedAt !== undefined && fields.expectedUpdatedAt !== dated?.updatedAt)
      throw new Error("This rule changed in another client. Reopen it before saving.");
    if (!action.startsWith("automations.")) return;
    const facts = state.profiles.find((item) => item.projectId === fields.projectId)?.facts ?? [];
    for (const { factId, expectedText } of (fields.answers ?? []) as {
      factId: string;
      expectedText?: string;
    }[])
      if (
        expectedText !== undefined &&
        facts.find((fact) => fact.id === factId)?.text !== expectedText
      )
        throw new Error("This fact changed. Review the current project knowledge.");
  };

  /** A write that names a version is refused when the record moved on. */
  const fence = (record: { version?: number } | undefined, fields: Fields) => {
    if (fields.expectedVersion !== undefined && fields.expectedVersion !== record?.version)
      throw new Error("The rule changed in another client.");
  };
  const next = (record: { version?: number } | undefined) => (record?.version ?? 0) + 1;
  const patchReply = (id: unknown, patch: Partial<SocialRule>) => {
    state.reply = state.reply.map((rule) =>
      rule.id === id ? { ...rule, ...patch, version: next(rule) } : rule,
    );
    return state.reply.find((rule) => rule.id === id);
  };
  const patchSeries = (id: unknown, patch: Partial<Sequence>) => {
    state.series = state.series.map((item) =>
      item.id === id ? { ...item, ...patch, version: next(item) } : item,
    );
    return state.series.find((item) => item.id === id);
  };
  const fenced = (action: string, fields: Fields) => {
    const id = fields.id ?? fields.sequenceId;
    const [kind] = action.split(".");
    const records: readonly { id: string; version?: number }[] =
      kind === "automations"
        ? state.reply
        : kind === "captureRules"
          ? state.collect
          : kind === "sequences"
            ? state.series
            : [];
    fence(
      records.find((record) => record.id === id),
      fields,
    );
  };
  const patchAccount = (id: unknown, patch: (account: SocialAccount) => Partial<SocialAccount>) => {
    state.accounts = state.accounts.map((item) =>
      item.id === id ? { ...item, ...patch(item) } : item,
    );
    return state.accounts.find((item) => item.id === id);
  };
  const answer = (action: string, fields: Fields): unknown => {
    if (action === "rules.simplify") {
      // The Host proposes only for the rules it is asked about.
      const found = answers.get(action) as { proposals: { ruleId: string }[]; notes: string[] };
      const asked = fields.ruleIds as string[];
      return { ...found, proposals: found.proposals.filter((item) => asked.includes(item.ruleId)) };
    }
    if (answers.has(action)) return answers.get(action);
    switch (action) {
      case "automations.waiting":
        return state.waiting ?? {};
      case "accounts.list":
        return state.accounts;
      case "captureRules.list":
        return { items: state.collect };
      case "sequences.list":
        return { items: state.series };
      case "sequences.stats":
        return { sent: 0, replied: 0, positive: 0, optedOut: 0, failed: 0 };
      case "lists.list":
        return { items: state.lists };
      case "email.accounts.list":
        return { items: state.emails };
      case "enrollments.list": {
        const people = state.enrollments.filter((item) => item.sequenceId === fields.sequenceId);
        const start = Number(fields.cursor ?? 0);
        const end = start + PEOPLE_PAGE;
        return {
          items: people.slice(start, end),
          ...(end < people.length ? { next: String(end) } : {}),
        };
      }
      case "rules.access":
        return needOf(String(fields.action), fields.input as Fields) ?? [];
      case "people.get": {
        const id = String(fields.personId);
        return {
          person: {
            id,
            name: state.people[id] ?? `Person ${id}`,
            handles: [
              { accountId: "a1", platform: "x", platformId: id, contactId: id, username: id },
            ],
            emails: [],
          },
        };
      }
      case "enrollments.continue":
      case "enrollments.remove": {
        const held = state.enrollments.find((item) => item.id === fields.id);
        if (!held?.reviewId || held.reviewId !== fields.reviewId)
          throw new Error("This review changed. Refresh the series.");
        if (action === "enrollments.continue" && held.deliveryUncertain && !fields.confirm)
          throw new Error("Confirm skipping this step.");
        const { reviewId: _id, reviewReason: _reason, deliveryUncertain: _sent, ...rest } = held;
        const status = action === "enrollments.continue" ? "active" : "stopped";
        const decided: SequenceEnrollment = { ...rest, status };
        state.enrollments = state.enrollments.map((item) => (item === held ? decided : item));
        return decided;
      }
      case "profiles.save": {
        const profile = fields as unknown as SocialProjectProfile;
        state.profiles = [
          ...state.profiles.filter((item) => item.projectId !== profile.projectId),
          profile,
        ];
        return profile;
      }
      case "programs.list":
        return state.repeats;
      case "programs.status":
        return { program: state.repeats.find((item) => item.id === fields.id), occurrences: [] };
      case "feeds.list":
        return state.feeds;
      case "boosts.list":
        return state.followUps;
      case "autonomy.get":
        return (
          state.levels[String(fields.accountId)] ?? policy(String(fields.accountId), "suggest")
        );
      case "autonomy.set": {
        const id = String(fields.accountId);
        const before = state.levels[id] ?? policy(id, "suggest");
        const change = fields.policy as Partial<AutonomyPolicy>;
        const next: AutonomyPolicy = {
          ...before,
          levels: { ...before.levels, ...change.levels },
          limits: { ...before.limits, ...change.limits },
          ...("workingHours" in change ? { workingHours: change.workingHours ?? undefined } : {}),
        };
        state.levels = { ...state.levels, [id]: next };
        return next;
      }
      case "accounts.grants":
        return patchAccount(fields.accountId, (account) => ({
          grants: {
            ...account.grants,
            [String(fields.projectId)]: fields.permissions as SocialAccount["grants"][string],
          },
        }));
      case "accounts.pause":
        return patchAccount(fields.accountId, () => ({ paused: fields.paused === true }));
      case "automations.create": {
        const rule = replyRule({
          ...(fields as Partial<SocialRule>),
          id: `r${state.reply.length + 1}`,
          enabled: false,
          version: 1,
        });
        state.reply = [...state.reply, rule];
        return rule;
      }
      case "automations.update": {
        const { expectedVersion: _version, ...change } = fields;
        return patchReply(fields.id, { ...(change as Partial<SocialRule>), enabled: false });
      }
      case "automations.activate":
        return patchReply(fields.id, { enabled: true });
      case "automations.pause":
        return patchReply(fields.id, { enabled: false });
      case "automations.delete":
        state.reply = state.reply.filter((rule) => rule.id !== fields.id);
        return { deleted: true };
      case "captureRules.setEnabled":
        state.collect = state.collect.map((rule) =>
          rule.id === fields.id
            ? { ...rule, enabled: fields.enabled === true, version: next(rule) }
            : rule,
        );
        return state.collect.find((rule) => rule.id === fields.id);
      case "captureRules.save": {
        const { expectedVersion: _version, ...saved } = fields;
        const before = state.collect.find((item) => item.id === fields.id);
        const rule = { id: "c-new", createdAt: 1, ...saved, version: next(before) } as CaptureRule;
        state.collect = [...state.collect.filter((item) => item.id !== rule.id), rule];
        return rule;
      }
      case "captureRules.delete":
        state.collect = state.collect.filter((item) => item.id !== fields.id);
        return { deleted: true };
      case "lists.save": {
        const id = `l-new${state.lists.some((item) => item.id === "l-new") ? "-2" : ""}`;
        const list = { id, createdAt: 1, ...fields } as RulesInput["lists"][number];
        state.lists = [...state.lists.filter((item) => item.id !== list.id), list];
        return list;
      }
      case "sequences.save": {
        const { expectedVersion: _version, ...saved } = fields;
        const before = state.series.find((item) => item.id === fields.id);
        if (before?.status === "active") throw new Error("Pause the sequence before editing it.");
        const item = {
          id: "s-new",
          status: "draft",
          stopOnReply: true,
          createdAt: 1,
          ...before,
          ...saved,
          version: next(before),
        } as Sequence;
        state.series = [...state.series.filter((other) => other.id !== item.id), item];
        return item;
      }
      case "sequences.start":
        return { sequence: patchSeries(fields.sequenceId, { status: "active" }), enrolled: 1 };
      case "sequences.resume":
        return { sequence: patchSeries(fields.sequenceId, { status: "active" }), enrolled: 0 };
      case "sequences.pause":
        return patchSeries(fields.sequenceId, { status: "paused" });
      case "sequences.delete":
        state.series = state.series.filter((item) => item.id !== fields.sequenceId);
        return { deleted: true };
      case "ai.resume":
        return { stopped: false };
      case "programs.activate":
      case "programs.pause":
        state.repeats = state.repeats.map((item) =>
          item.id === fields.id ? { ...item, enabled: action === "programs.activate" } : item,
        );
        return state.repeats.find((item) => item.id === fields.id);
      case "feeds.save":
      case "feeds.setEnabled": {
        const { expectedUpdatedAt: _seen, ...change } = fields;
        state.feeds = state.feeds.map((item) =>
          item.id === fields.id ? { ...item, ...change, updatedAt: item.updatedAt + 1 } : item,
        );
        return state.feeds.find((item) => item.id === fields.id);
      }
      case "programs.cancel":
        state.repeats = state.repeats.filter((item) => item.id !== fields.id);
        return { cancelled: true };
      case "boosts.save": {
        const saved = followUp({ ...fields, enabled: false });
        state.followUps = [...state.followUps, saved];
        return saved;
      }
      case "boosts.setEnabled":
        state.followUps = state.followUps.map((item) =>
          item.id === fields.id ? { ...item, enabled: fields.enabled === true } : item,
        );
        return state.followUps.find((item) => item.id === fields.id);
    }
    throw new Error(`The stub has no answer for ${action}.`);
  };
  /** What a rule write stores beside the rule. */
  const storeWith = (access: readonly RuleAccess[], projectId: string, facts: PublicFact[]) => {
    for (const { accountId, projectId: project = "", add = [] } of access)
      patchAccount(accountId, ({ grants }) => ({
        grants: { ...grants, [project]: [...new Set([...(grants[project] ?? []), ...add])] },
      }));
    if (!facts.length) return;
    const before = state.profiles.find((item) => item.projectId === projectId);
    state.profiles = [
      ...state.profiles.filter((item) => item.projectId !== projectId),
      {
        projectId,
        productName: before?.productName ?? "Shop",
        brandVoice: before?.brandVoice ?? "Clear and friendly",
        facts: [...(before?.facts ?? []), ...facts],
      },
    ];
  };
  /** The Host answers a repeated request with its first answer and stores nothing twice. */
  const receipts = new Map<string, unknown>();
  const request = async (action: string, fields: Fields = {}, requestId?: string) => {
    // This Host is one that stores full permission lists, so its writes show what is left of them.
    if (action === "accounts.changeAccess") throw new Error("Unsupported social operation.");
    if (!READS.test(action)) calls.push({ action, input: structuredClone(fields) });
    const failure = failing.get(action);
    if (failure) throw new Error(failure);
    if (requestId && receipts.has(requestId)) return structuredClone(receipts.get(requestId));
    fenced(action, fields);
    if (mode.old) refuseUnknown(action, fields);
    checkReviewed(action, fields);
    checkAccess(action, fields);
    const { access = [], profileFacts = [], ...stored } = fields;
    const result = structuredClone(answer(action, stored));
    storeWith(access as RuleAccess[], String(fields.projectId), profileFacts as PublicFact[]);
    if (requestId) receipts.set(requestId, result);
    if (lost.has(action)) throw new Error("The connection was lost.");
    return result;
  };
  const client = {
    request,
    sectionSnapshot: async ({ limit = 50, offsets = {} }: SocialWorkspaceQuery = {}) => {
      const failure = failing.get("snapshot");
      if (failure) throw new Error(failure);
      const page = <T>(items: readonly T[], offset = 0) => items.slice(offset, offset + limit);
      return {
        snapshot: structuredClone({
          accounts: state.accounts,
          capabilities: state.capabilities,
          policies: state.policies,
          profiles: state.profiles,
          rules: page(state.reply, offsets.rules),
          jobs: page(state.jobs),
          pages: { rules: { offset: offsets.rules ?? 0, limit, total: state.reply.length } },
        }),
      };
    },
    captureRules: { list: () => request("captureRules.list") },
    automations: { waiting: (fields: Fields) => request("automations.waiting", fields) },
    sequences: {
      list: () => request("sequences.list"),
      stats: (sequenceId: string) => request("sequences.stats", { sequenceId }),
    },
    lists: { list: () => request("lists.list") },
    email: { accounts: { list: () => request("email.accounts.list") } },
    enrollments: {
      continue: (fields: Fields) => request("enrollments.continue", fields),
      remove: (fields: Fields) => request("enrollments.remove", fields),
    },
    people: { get: (personId: string) => request("people.get", { personId }) },
    ai: { resume: () => request("ai.resume") },
  } as unknown as SocialClient;
  return { client, state, calls, failing, lost, answers, mode };
}
