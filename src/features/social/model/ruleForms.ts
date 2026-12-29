/**
 * Saves what the rule forms hold, in the shape and order the Host accepts. React-free: the Host
 * tests run these functions against the real service.
 */
import {
  addPermissions,
  missingPermissions,
  STEP_ACTION,
  type SocialRequest,
} from "./aiPermissions";
import type { CaptureRule, CaptureSource, SocialList } from "./audience";
import type { Sequence, SequenceStep } from "./outreach";
import type {
  PublicFact,
  SocialAccount,
  SocialPermission,
  SocialProjectProfile,
  SocialRule,
} from "./social";
import type { RuleAccess } from "./socialActions";

type RuleAccount = Pick<SocialAccount, "id" | "grants">;

/** A rule that was saved but could not be turned on keeps its reason here. */
export type RuleSaved<T> = { saved: T; turnOnError?: unknown };

/** What a failed write means for the rest. The caller hands it in and reads it after the failure. */
export type LeftBehind = {
  /** The access a refused write asked for; the Host stores it only together with the rule. */
  asked?: readonly RuleAccess[];
  /** The Host is too old for what the write needs. */
  outdated?: true;
  /** The rule, or what it needs, is not what the person saw. */
  changed?: true;
  /** The list made for this rule. */
  listId?: string;
  /** The series' list was given to the project that sends. */
  listProject?: true;
  /** A running series that is turned off now. */
  paused?: true;
  /** The rule's version after the write put it back as it was. */
  version?: number;
};

type Versioned = { version?: number };

/** Names the version that was on screen, so the Host refuses to change a rule nobody looked at. */
export const reviewed = ({ version }: Versioned): { expectedVersion?: number } =>
  version === undefined ? {} : { expectedVersion: version };

/** A Host that can edit, delete and fence rules gives each of them a version. */
export const canChangeRule = (rule: Versioned): boolean => rule.version !== undefined;

export type ReplyAnswer = {
  keyword: string;
  text: string;
  /** The project's saved fact this answer came from, with its text as the person saw it. */
  fact?: Pick<PublicFact, "id" | "text"> & { projectId: string };
};

export type ReplyRuleForm = {
  name: string;
  account: RuleAccount;
  projectId: string;
  trigger: SocialRule["trigger"];
  /** "all": AI answers every message. "exact": a fixed answer to a fixed message. */
  answer: "all" | "exact";
  instructions: string;
  answers: ReplyAnswer[];
  mode: "approval" | "automatic";
  dailyLimit: number;
  stopWords: string[];
};

export const REPLY_DAILY_LIMIT = { all: 1000, exact: 100 } as const;

/** What the project must hold on the account for a reply rule to work. */
export function replyPermissions(mode: SocialRule["mode"]): SocialPermission[] {
  return mode === "automatic" ? ["read", "draft", "reply"] : ["read", "draft"];
}

/** What a project still misses on each account, as far as this screen knows. */
export function missingAccess(
  accounts: readonly RuleAccount[],
  projectId: string,
  needed: ReadonlyMap<string, readonly SocialPermission[]>,
): RuleAccess[] {
  return [...needed].flatMap(([accountId, permissions]) => {
    const account = accounts.find((item) => item.id === accountId);
    const add = account ? missingPermissions(account, projectId, permissions) : [];
    return add.length ? [{ accountId, projectId, add }] : [];
  });
}

/** The Host's refusals of a rule, list, project or account the person has not seen as it is now. */
const CHANGED = /RULE_ACCESS_CHANGED|\bchanged\b.*\b(?:review|refresh|reopen)\b/i;
export const isChanged = (error: unknown): boolean => CHANGED.test(String(error));
const accessChanged = () =>
  new Error("RULE_ACCESS_CHANGED: This rule or its access changed. Review it again.");

/** Turning a rule on: the Host action and its input, without the access it may need. */
export type RuleActivation = { action: string; input: Record<string, unknown> };

/** What turning a rule on would newly allow. An older Host cannot say, so `known` stands there. */
export async function neededAccess(
  request: SocialRequest,
  { action, input }: RuleActivation,
  known: readonly RuleAccess[],
): Promise<readonly RuleAccess[]> {
  try {
    return await request<RuleAccess[]>("rules.access", { action, input });
  } catch (error) {
    // That Host collects people without any access of the project.
    if (String(error).includes("Unsupported social operation."))
      return action.startsWith("captureRules.") ? [] : known;
    throw error;
  }
}

const grantsOf = (access: readonly RuleAccess[]) =>
  access.flatMap(({ accountId, projectId, add = [] }) =>
    add.map((permission) => JSON.stringify([accountId, projectId, permission])),
  );
/** Whether everything in `access` was shown to the person. */
function wasShown(shown: readonly RuleAccess[], access: readonly RuleAccess[]): boolean {
  const known = new Set(grantsOf(shown));
  return grantsOf(access).every((grant) => known.has(grant));
}

type WriteOptions = { access?: readonly RuleAccess[]; left?: LeftBehind };

/**
 * One write of a rule. The Host stores the rule, its access and its new facts together or not at
 * all. An older Host refuses the fields it does not know before it stores anything, so the write
 * fails there: access given in a call of its own would outlive a refused rule.
 */
export async function writeRule<T>(
  request: SocialRequest,
  action: string,
  input: Record<string, unknown>,
  { access = [], left = {} }: WriteOptions = {},
): Promise<T> {
  try {
    return await request<T>(action, access.length ? { ...input, access } : input);
  } catch (error) {
    if (access.length) left.asked = access;
    if (isChanged(error)) left.changed = true;
    if (
      String(error).includes("Unknown or protected social field.") ||
      // The one action where an older Host drops the field and then misses the access.
      (access.length && action === "automations.activate" && input.expectedVersion === undefined)
    )
      left.outdated = true;
    throw error;
  }
}

/**
 * Turns a rule on from its form, which showed what that allows (`shown`). The Host says what is
 * missing now; when that is more than was shown, the person looks at it first.
 */
export async function turnOnShown<T>(
  request: SocialRequest,
  activation: RuleActivation,
  { access: shown = [], left = {} }: WriteOptions = {},
): Promise<T> {
  const access = await neededAccess(request, activation, shown);
  if (!wasShown(shown, access)) {
    left.asked = access;
    left.changed = true;
    throw accessChanged();
  }
  return await writeRule<T>(request, activation.action, activation.input, { access, left });
}

/**
 * Gives the project of a rule that is on already what the person just allowed. Nothing is given
 * when the rule needs something else by now.
 */
export async function allowAccess(
  request: SocialRequest,
  activation: RuleActivation,
  allowed: readonly RuleAccess[],
  left: LeftBehind = {},
): Promise<void> {
  const access = await neededAccess(request, activation, allowed);
  if (!wasShown(allowed, access)) {
    left.asked = access;
    left.changed = true;
    throw accessChanged();
  }
  for (const { accountId, projectId, add = [] } of access)
    if (projectId) await addPermissions(request, accountId, projectId, add);
}

/** The saved fact an answer still shows; an edited answer, or one moved to another project, has none. */
function shownFact({ fact, text }: ReplyAnswer, projectId: string) {
  return fact?.projectId === projectId && fact.text.trim() === text.trim() ? fact : undefined;
}

/**
 * Set when the fact behind an answer nobody edited was deleted, or got another text (`current`).
 * The old text is not sent again until the person says so.
 */
export function movedFact(
  answer: ReplyAnswer,
  projectId: string,
  profile: SocialProjectProfile | undefined,
): { current?: string } | undefined {
  const shown = shownFact(answer, projectId);
  if (!shown) return undefined;
  const current = profile?.facts.find((fact) => fact.id === shown.id)?.text;
  return current === shown.text ? undefined : { current };
}

/** The Host sends a fixed answer only when it is a saved fact of the project. */
function answerFacts(
  profile: SocialProjectProfile | undefined,
  projectId: string,
  answers: ReplyRuleForm["answers"],
  idFor: (name: string) => string,
) {
  const added: Omit<PublicFact, "verifiedAt">[] = [];
  const used = answers.map((answer) => {
    if (movedFact(answer, projectId, profile))
      throw new Error("A saved answer changed in the project's knowledge.");
    const keyword = answer.keyword.trim();
    const text = answer.text.trim();
    const shown = shownFact(answer, projectId);
    const same = (fact: { text: string }) => fact.text === text;
    let fact =
      (shown && profile?.facts.find((item) => item.id === shown.id)) ??
      profile?.facts.find(same) ??
      added.find(same);
    if (!fact) {
      const id = idFor(JSON.stringify([keyword, text]));
      fact = { id, topic: keyword, text, source: "Reply rule" };
      added.push(fact);
    }
    return { keyword, fact, isNew: added.some(({ id }) => id === fact.id) };
  });
  return { used, added };
}

export async function saveReplyRule(
  request: SocialRequest,
  form: ReplyRuleForm,
  options: {
    /** The rule being edited. */
    ruleId?: string;
    /** Its version when the person opened it. */
    version?: number;
    /** The project's knowledge; an answer that is in it already is not added again. */
    profile?: SocialProjectProfile;
    /** A model of the rule's own, which the form does not show. */
    agent?: SocialRule["agent"];
    turnOn: boolean;
    left?: LeftBehind;
    /** The same id for the same name, so a repeated save makes no second fact. */
    idFor?: (name: string) => string;
  },
): Promise<RuleSaved<SocialRule>> {
  const { left, idFor = () => crypto.randomUUID() } = options;
  const fields: Record<string, unknown> = {
    name: form.name.trim(),
    accountId: form.account.id,
    projectId: form.projectId,
    mode: form.mode,
    trigger: form.trigger,
    dailyLimit: form.dailyLimit,
    stopWords: form.stopWords,
    ...(options.agent ? { agent: options.agent } : {}),
  };
  if (form.answer === "all") {
    fields.replyTo = "all";
    if (form.instructions.trim()) fields.instructions = form.instructions.trim();
  } else {
    const { used, added } = answerFacts(options.profile, form.projectId, form.answers, idFor);
    if (added.length) fields.profileFacts = added;
    fields.topics = [...new Set(used.map(({ fact }) => fact.topic))];
    fields.answers = used.map(({ keyword, fact, isNew }) => ({
      keyword,
      factId: fact.id,
      // The Host refuses the save when a saved answer is not this text any more.
      ...(isNew ? {} : { expectedText: fact.text }),
    }));
  }
  const saved = await writeRule<SocialRule>(
    request,
    options.ruleId ? "automations.update" : "automations.create",
    options.ruleId ? { id: options.ruleId, ...fields, ...reviewed(options) } : fields,
    { left },
  );
  if (!options.turnOn) return { saved };
  try {
    const needed = new Map([[form.account.id, replyPermissions(form.mode)]]);
    const access = missingAccess([form.account], form.projectId, needed);
    return { saved: await turnOnShown(request, replyActivation(saved), { access, left }) };
  } catch (turnOnError) {
    return { saved, turnOnError };
  }
}

export const replyActivation = (
  rule: Pick<SocialRule, "id" | "mode" | "version">,
): RuleActivation => ({
  action: "automations.activate",
  input: {
    id: rule.id,
    ...(rule.mode === "automatic" ? { confirm: "ENABLE_AUTOMATIC_REPLIES" } : {}),
    ...reviewed(rule),
  },
});

/**
 * The sources a collect rule can fill a list from. The Host runs these rules on incoming comments
 * and messages only; every other source is a one-time search in People.
 */
export const COLLECT_SOURCES = ["own_post_comments", "dm_senders"] as const;
export type CollectSource = (typeof COLLECT_SOURCES)[number];
/** What the project of its list must hold on the account of a collect rule. */
export const COLLECT_NEEDS: readonly SocialPermission[] = ["read"];

export function isCollectSource(kind: CaptureSource["kind"]): kind is CollectSource {
  return COLLECT_SOURCES.some((source) => source === kind);
}

/** Why a saved collect rule never adds anyone, or undefined when it can. */
export function idleCollectReason(
  rule: Pick<CaptureRule, "source" | "filter">,
): "source" | "followers" | "language" | undefined {
  if (!isCollectSource(rule.source.kind)) return "source";
  if (rule.filter.minFollowers !== undefined) return "followers";
  return rule.filter.language ? "language" : undefined;
}

export type CollectRuleForm = {
  name: string;
  account: RuleAccount;
  projectId: string;
  source: CollectSource;
  /** Only comments on this post. */
  postRef?: string;
  keywords: string[];
  sentiment?: CaptureRule["filter"]["sentiment"];
  /** An existing list, or the name of a new one. */
  list: { id: string } | { name: string };
  action?: CaptureRule["action"];
  enabled: boolean;
};

export async function saveCollectRule(
  request: SocialRequest,
  form: CollectRuleForm,
  ruleId?: string,
  /** `access`: what the form showed that turning the rule on allows. */
  options: { version?: number; access?: readonly RuleAccess[]; left?: LeftBehind } = {},
): Promise<CaptureRule> {
  const list =
    "id" in form.list
      ? form.list
      : await request<SocialList>("lists.save", {
          name: form.list.name.trim(),
          kind: "static",
          projectIds: [form.projectId],
        });
  if (!("id" in form.list) && options.left) options.left.listId = list.id;
  const input = {
    ...(ruleId ? { id: ruleId, ...reviewed(options) } : {}),
    name: form.name.trim(),
    enabled: form.enabled,
    source: {
      kind: form.source,
      accountId: form.account.id,
      ...(form.postRef ? { postRef: form.postRef } : {}),
    },
    filter: {
      ...(form.keywords.length ? { keywords: form.keywords } : {}),
      ...(form.sentiment ? { sentiment: form.sentiment } : {}),
    },
    targetListId: list.id,
    ...(form.action ? { action: form.action } : {}),
  };
  const { access, left } = options;
  return form.enabled
    ? await turnOnShown(request, { action: "captureRules.save", input }, { access, left })
    : await writeRule(request, "captureRules.save", input, { left });
}

export type SeriesForm = {
  name: string;
  list: SocialList;
  /** Used when the list has no project yet; the Host sends for the list's first project. */
  projectId: string;
  /** Every step names the account that sends it. */
  steps: (SequenceStep & { accountId: string })[];
  pacing: Sequence["pacing"];
};

/** The project a series sends for. */
export function seriesProject(list: SocialList | undefined, chosen: string): string {
  return list?.projectIds[0] ?? chosen;
}

/** Lists a series can use: a built-in list has no project and cannot be given one. */
export function canSendToList(list: SocialList): boolean {
  return !list.system || list.projectIds.length > 0;
}

/** What the sending project needs on each account of the series; an email account needs nothing. */
export function seriesPermissions(
  steps: readonly Pick<SequenceStep, "channel" | "accountId">[],
): Map<string, SocialPermission[]> {
  const needed = new Map<string, Set<SocialPermission>>();
  for (const { accountId, channel } of steps) {
    const action = STEP_ACTION[channel];
    if (action === "email" || !accountId) continue;
    const permissions = needed.get(accountId) ?? new Set<SocialPermission>(["read", "draft"]);
    needed.set(accountId, permissions.add(action));
  }
  return new Map([...needed].map(([accountId, permissions]) => [accountId, [...permissions]]));
}

/**
 * Turns a series on. `start` also adds everyone on its list; `resume` goes on with the people
 * already in it, so it is the only one that may put back what an edit paused.
 */
export const seriesActivation = (
  series: Pick<Sequence, "id" | "version">,
  how: "start" | "resume" = "start",
): RuleActivation => ({
  action: `sequences.${how}`,
  input: { sequenceId: series.id, ...reviewed(series) },
});

/**
 * Saves a series, and gives its project and list access only when it is turned on. The Host
 * refuses to edit a running series, so it is paused for the save.
 */
export async function saveSeries(
  request: SocialRequest,
  form: SeriesForm,
  options: {
    series?: Sequence;
    accounts: readonly RuleAccount[];
    start: boolean;
    left?: LeftBehind;
  },
): Promise<RuleSaved<Sequence>> {
  const { list } = form;
  const { series, left = {} } = options;
  const projectId = seriesProject(list, form.projectId);
  const running = series?.status === "active";
  let current = series;
  if (running) {
    current = await request<Sequence>("sequences.pause", {
      sequenceId: series.id,
      ...reviewed(series),
    });
    left.paused = true;
  }
  let saved: Sequence;
  try {
    saved = await request<Sequence>("sequences.save", {
      ...(current ? { id: current.id, status: "paused", ...reviewed(current) } : {}),
      name: form.name.trim(),
      listId: list.id,
      steps: form.steps,
      pacing: form.pacing,
    });
  } catch (error) {
    // A refused edit changed nothing, so the series goes on as it was. When only the answer was
    // lost the version moved on, and the Host refuses to turn the unseen edit on.
    if (running && current)
      await turnOnShown<{ sequence: Sequence }>(request, seriesActivation(current, "resume")).then(
        ({ sequence: { version } }) => {
          delete left.paused;
          left.version = version;
        },
        () => undefined,
      );
    throw error;
  }
  delete left.paused;
  if (!options.start) return { saved };
  try {
    if (!list.projectIds.length) {
      await request("lists.save", {
        id: list.id,
        name: list.name,
        kind: list.kind,
        ...(list.kind === "dynamic" ? { filter: list.filter } : {}),
        projectIds: [projectId],
      });
      left.listProject = true;
    }
    // An edit adds nobody; only a new list brings new people into a running series.
    const how = running && series.listId === list.id ? "resume" : "start";
    // Without this access the Host fails every person of the series.
    const access = missingAccess(options.accounts, projectId, seriesPermissions(form.steps));
    const { sequence } = await turnOnShown<{ sequence: Sequence }>(
      request,
      seriesActivation(saved, how),
      { access, left },
    );
    return { saved: sequence };
  } catch (turnOnError) {
    return { saved, turnOnError };
  }
}
