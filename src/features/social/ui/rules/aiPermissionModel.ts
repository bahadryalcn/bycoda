/** "What AI may do" for one account or all of them, as one pure model. React-free. */
import { formatNumber, getLocale, t } from "../../../../shared/i18n";
import {
  addPermissions,
  linkedProjects,
  missingPermissions,
  NO_REVIEW_ACTIONS,
  permissionsFor,
  writeLevel,
  type SocialRequest,
} from "../../model/aiPermissions";
import {
  DEFAULT_AUTONOMY,
  type AutonomyAction,
  type AutonomyLevel,
  type AutonomyPolicy,
} from "../../model/autonomy";
import type { EmailAccount } from "../../model/outreach";
import type { SocialAccount, SocialPermission } from "../../model/social";
import { clockText, weekdayLabels } from "../accounts/accountsModel";

export const MAIN_ACTIONS: readonly AutonomyAction[] = [
  "publish",
  "reply",
  "comment",
  "message",
  "email",
];
export const MORE_ACTIONS: readonly AutonomyAction[] = ["outreach", "audience", "contacts"];

export function aiActionLabel(action: AutonomyAction): string {
  switch (action) {
    case "publish":
      return t("Publish posts");
    case "reply":
      return t("Answer people");
    case "comment":
      return t("Comment on posts");
    case "message":
      return t("Start messages");
    case "email":
      return t("Send email");
    case "outreach":
      return t("Run message series");
    case "audience":
      return t("Collect and tag people");
    case "contacts":
      return t("Change contacts");
  }
}

/** Levels a person can choose. Where the Host has no review queue, "Asks me" would only prepare. */
export function levelChoices(action: AutonomyAction): AutonomyLevel[] {
  return NO_REVIEW_ACTIONS.includes(action)
    ? ["suggest", "autonomous"]
    : ["suggest", "approve", "autonomous"];
}

/** One account AI levels belong to. `account` is absent for an email account. */
export type AiSubject = { id: string; name: string; account?: SocialAccount };

export function aiSubjects(
  accounts: readonly SocialAccount[],
  emails: readonly EmailAccount[],
): AiSubject[] {
  return [
    ...accounts.map((account) => ({ id: account.id, name: account.name, account })),
    ...emails.map(({ id, name }) => ({ id, name })),
  ];
}

/** An email account only sends email, and only an email account does. */
export function subjectsFor(
  action: AutonomyAction,
  subjects: readonly AiSubject[],
): readonly AiSubject[] {
  return subjects.filter((subject) => (action === "email") === !subject.account);
}

export type Levels = Readonly<Record<string, AutonomyPolicy | undefined>>;

/** The level as the person sees it: "Asks me" without a review queue only prepares. */
export function shownLevel(policy: AutonomyPolicy, action: AutonomyAction): AutonomyLevel {
  const level = policy.levels[action];
  return level === "approve" && NO_REVIEW_ACTIONS.includes(action) ? "suggest" : level;
}

/** The value all accounts share, "mixed" when they differ, undefined while one is unread. */
export function sharedValue<T>(
  subjects: readonly AiSubject[],
  levels: Levels,
  read: (policy: AutonomyPolicy) => T,
): T | "mixed" | undefined {
  let shared: T | undefined;
  for (const [index, { id }] of subjects.entries()) {
    const policy = levels[id];
    if (!policy) return undefined;
    const value = read(policy);
    if (index && JSON.stringify(value) !== JSON.stringify(shared)) return "mixed";
    shared = value;
  }
  return shared;
}

export const dailyLimit = (policy: AutonomyPolicy, action: AutonomyAction): number =>
  policy.limits[action] ?? DEFAULT_AUTONOMY.limits[action] ?? 0;

export function permissionText(permission: SocialPermission): string {
  switch (permission) {
    case "read":
      return t("Read");
    case "draft":
      return t("Prepare drafts");
    case "publish":
      return t("Publish (permission)");
    case "reply":
      return t("Answer (permission)");
    case "message":
      return t("Start messages");
    case "comment":
      return t("Comment");
  }
}

/** The project on screen, if one is chosen, and every project of this computer. */
export type ProjectScope = { projectId?: string; projectIds: readonly string[] };
/** Exactly these permissions are added for this project. */
export type AccessGrant = { accountId: string; projectId: string; add: SocialPermission[] };
/** The projects of one account that could get the access. With more than one the owner chooses. */
export type AccessOffer = { id: string; name: string; options: AccessGrant[] };

/**
 * The access an account needs before AI can work at `level`. With one project on screen it goes to
 * that project; otherwise to the account's own projects, and only while none of them can do it
 * yet, so a project that was given reading alone keeps reading alone.
 */
function accessOffer(
  { id, name, account }: AiSubject,
  action: AutonomyAction,
  level: AutonomyLevel,
  scope: ProjectScope,
): AccessOffer {
  const needed = permissionsFor(action, level);
  if (!account || !needed.length) return { id, name, options: [] };
  const missing = (projectId: string) => missingPermissions(account, projectId, needed);
  const linked = linkedProjects(account);
  const projects = scope.projectId
    ? [scope.projectId]
    : linked.some((projectId) => !missing(projectId).length)
      ? []
      : linked.length
        ? linked.filter((projectId) => scope.projectIds.includes(projectId))
        : scope.projectIds;
  return {
    id,
    name,
    options: projects
      .map((projectId) => ({ accountId: id, projectId, add: missing(projectId) }))
      .filter(({ add }) => add.length > 0),
  };
}

const RANK: Record<AutonomyLevel, number> = { suggest: 0, approve: 1, autonomous: 2 };

/** The access that goes with a new level. A lower level, or an account no project uses, gets none. */
export function offersForLevel(
  subjects: readonly AiSubject[],
  levels: Levels,
  action: AutonomyAction,
  level: AutonomyLevel,
  scope: ProjectScope,
): AccessOffer[] {
  return subjects
    .filter(({ id }) => RANK[level] >= RANK[levels[id]?.levels[action] ?? "suggest"])
    .flatMap((subject) => {
      const offer = accessOffer(subject, action, level, scope);
      const used = !!subject.account && linkedProjects(subject.account).length > 0;
      return offer.options.length === 1 || (used && offer.options.length) ? [offer] : [];
    });
}

/** The access each account misses for the level it already has. */
export function offersForAccess(
  subjects: readonly AiSubject[],
  levels: Levels,
  action: AutonomyAction,
  scope: ProjectScope,
): AccessOffer[] {
  return subjects.flatMap((subject) => {
    const policy = levels[subject.id];
    if (!policy) return [];
    const offer = accessOffer(subject, action, shownLevel(policy, action), scope);
    return offer.options.length ? [offer] : [];
  });
}

/** Accounts whose level allows an action that no project of theirs may do, so nothing happens. */
export function powerlessSubjects(
  action: AutonomyAction,
  subjects: readonly AiSubject[],
  levels: Levels,
  projectId: string | undefined,
): AiSubject[] {
  return subjects.filter(({ id, account }) => {
    const policy = levels[id];
    if (!account || !policy) return false;
    const needed = permissionsFor(action, shownLevel(policy, action));
    if (needed.length < 2) return false;
    const scope = projectId ? [projectId] : linkedProjects(account);
    return !scope.some((project) => !missingPermissions(account, project, needed).length);
  });
}

export type SaveOutcome = {
  policies: AutonomyPolicy[];
  /** What went wrong, by account. `saved`: the part of the change that was stored before that. */
  failed: { id: string; name: string; saved?: "access" | "level"; error: unknown }[];
  /** Accounts whose project got new access. */
  granted: string[];
  /** Accounts no project uses yet, so the level alone does nothing. */
  unused: string[];
};

const nothingSaved = (): SaveOutcome => ({ policies: [], failed: [], granted: [], unused: [] });

/** Sets one level on every account, with the access in `grants`. One refusal does not stop the others. */
export async function changeLevel(
  request: SocialRequest,
  subjects: readonly AiSubject[],
  action: AutonomyAction,
  level: AutonomyLevel,
  grants: readonly AccessGrant[],
): Promise<SaveOutcome> {
  const outcome = nothingSaved();
  for (const { id, name, account } of subjectsFor(action, subjects)) {
    const own = grants.filter((grant) => grant.accountId === id);
    const result = await writeLevel(
      request,
      { accountId: id, action, level },
      own.map(({ projectId, add }) => ({ projectId, add })),
    );
    if (result.granted) outcome.granted.push(name);
    if (result.policy) outcome.policies.push(result.policy);
    if (result.error !== undefined || !result.policy)
      outcome.failed.push({
        id,
        name,
        saved: result.policy ? "level" : result.granted ? "access" : undefined,
        error: result.error,
      });
    if (account && level !== "suggest" && !own.length && !linkedProjects(account).length)
      outcome.unused.push(name);
  }
  return outcome;
}

/** Adds access and leaves every level as it is. */
export async function allowAccess(
  request: SocialRequest,
  offers: readonly AccessOffer[],
  grants: readonly AccessGrant[],
): Promise<SaveOutcome> {
  const outcome = nothingSaved();
  for (const { id, name } of offers) {
    const own = grants.filter((grant) => grant.accountId === id);
    try {
      for (const { projectId, add } of own) await addPermissions(request, id, projectId, add);
      if (own.length) outcome.granted.push(name);
    } catch (error) {
      outcome.failed.push({ id, name, error });
    }
  }
  return outcome;
}

/** Saves limits or working hours on every account. What each account stored is in `policies`. */
export async function savePolicies(
  request: SocialRequest,
  subjects: readonly AiSubject[],
  policy: Record<string, unknown>,
): Promise<SaveOutcome> {
  const outcome = nothingSaved();
  for (const { id, name } of subjects) {
    try {
      outcome.policies.push(
        await request<AutonomyPolicy>("autonomy.set", {
          accountId: id,
          policy,
          confirm: "ENABLE_AUTONOMY",
        }),
      );
    } catch (error) {
      outcome.failed.push({ id, name, error });
    }
  }
  return outcome;
}

/** Names every account a change did not reach. */
export function saveFailureText({ failed, policies, granted }: SaveOutcome): string {
  const names = (saved: "access" | "level" | undefined) =>
    failed
      .filter((item) => item.saved === saved)
      .map((item) => item.name)
      .join(", ");
  const [access, level, none] = [names("access"), names("level"), names(undefined)];
  const texts = [];
  if (access)
    texts.push(
      t("{p0}: the project now has access, but the level was not saved. Try again.", {
        p0: access,
      }),
    );
  if (level)
    texts.push(
      t(
        "{p0}: the level was saved, but not every project you chose got access. Check “Who can use this account”.",
        { p0: level },
      ),
    );
  if (none)
    texts.push(
      !access && !level && (policies.length || granted.length)
        ? t("Not saved for {p0}. The other accounts are saved.", { p0: none })
        : t("Not saved for {p0}. Try again.", { p0: none }),
    );
  return texts.join(" ");
}

/** "Studio: 8 a day · Shop: 5 a day", for accounts whose limits differ. */
export function limitsText(
  subjects: readonly AiSubject[],
  levels: Levels,
  action: AutonomyAction,
): string {
  return eachAccount(subjects, levels, (policy) =>
    t("{p0} a day", { p0: formatNumber(dailyLimit(policy, action)) }),
  );
}

/** "Studio: at any time · Shop: 09:00–17:00, Mon, Tue (Europe/Istanbul)". */
export function hoursText(subjects: readonly AiSubject[], levels: Levels): string {
  const days = weekdayLabels(getLocale());
  return eachAccount(subjects, levels, ({ workingHours: hours }) => {
    if (!hours) return t("at any time");
    const time = `${clockText(hours.start)}–${clockText(hours.end)}`;
    const names = days.filter(({ day }) => hours.days.includes(day)).map(({ label }) => label);
    return `${[time, ...(names.length < 7 ? names : [])].join(", ")} (${hours.timeZone})`;
  });
}

function eachAccount(
  subjects: readonly AiSubject[],
  levels: Levels,
  text: (policy: AutonomyPolicy) => string,
): string {
  return subjects
    .flatMap(({ id, name }) => {
      const policy = levels[id];
      return policy ? [t("{p0}: {p1}", { p0: name, p1: text(policy) })] : [];
    })
    .join(" · ");
}
