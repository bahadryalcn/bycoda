import { checkProposedAccess } from "../rules/rule-access";
import { audienceSummary, type Sender } from "./owner-audience-summary";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { SocialList } from "../../../src/features/social/model/audience";
import { autonomyLevel } from "../../../src/features/social/model/autonomy";
import { LIST_MEMBER_BATCH_LIMIT } from "../../../src/features/social/model/socialActions";
import type { SocialActionContext } from "../core/social-actions";
import { array, exact, str } from "../core/social-helpers";
import { prepareCollection } from "../audience/audience-collect";
import { identityBlocked, personIdFor } from "../audience/audience-person";
import {
  parseCaptureSource,
  parseCaptureAction,
  parseFilter,
} from "../audience/audience-validation";
import { canSeePerson } from "../audience/audience-access";
import {
  MAX_ENROLL_SCAN,
  memberPage,
  parseSequence,
  enrollmentBlocked,
} from "../outreach/outreach-sequences";
import { CHANNEL_ACTION } from "../outreach/outreach-input";
import { checkVersion } from "../rules/rule-authority";
import type { SocialPrincipal } from "../social";
import { readAutonomyPolicy } from "./autonomy-policy";
import type { OwnerChatSource } from "./owner-chat-operations";

type Input = Record<string, unknown>;
export const audienceOperations: Record<string, { input: string }> = {
  "lists.save": { input: "id?, name, kind, projectIds, filter?" },
  "lists.addMembers": { input: "listId, personIds" },
  "audience.collect": { input: "source, targetListId?, limit?, cursor? (one page)" },
  "captureRules.save": {
    input: "id?, expectedVersion?, name, source, targetListId, filter?, action?, enabled?, access?",
  },
  "captureRules.setEnabled": { input: "id, expectedVersion?, enabled, access?" },
  "captureRules.delete": { input: "id, expectedVersion?" },
  "sequences.save": {
    input: "id?, expectedVersion?, listId, name, steps (1-10), pacing, status?, access?",
  },
  "sequences.start": { input: "sequenceId, expectedVersion?, access? (adds new list members)" },
  "sequences.resume": {
    input: "sequenceId, expectedVersion?, access? (existing enrollments only)",
  },
};

export type AudienceContext = Pick<SocialActionContext, "now" | "store">;

async function members(ctx: AudienceContext, list: SocialList) {
  const ids = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await memberPage(ctx.store, list, cursor);
    for (const id of page.ids) ids.add(id);
    cursor = page.next;
  } while (cursor);
  return ids;
}

/** Only the requested grant delta is proposed. A one-time decision cannot raise AI levels. */
function checkGrants(raw: unknown, accounts: Map<string, Set<string>>, projectIds: string[]) {
  if (raw === undefined) return;
  if (!Array.isArray(raw)) throw new Error("Invalid access changes.");
  for (const change of raw) {
    if (!change || typeof change !== "object") throw new Error("Invalid access change.");
    exact(change, ["accountId", "projectId", "add"]);
    const allowed = accounts.get(change.accountId);
    if (
      !allowed ||
      !projectIds.includes(change.projectId) ||
      !Array.isArray(change.add) ||
      change.add.some(
        (permission: unknown) => typeof permission !== "string" || !allowed.has(permission),
      )
    )
      throw new Error("Only grants needed by this operation can be proposed.");
  }
}

/** Keep provider results in memory across the question. Never fetch a different page on consent. */
export async function reviewAudienceOperation(
  env: AudienceContext,
  service: SocialActionContext["service"],
  source: OwnerChatSource,
  owner: SocialPrincipal,
  action: string,
  input: Input,
) {
  const { store } = env;
  const principal = "principal" in source ? source.principal : undefined;
  const projectId = principal?.projectId;
  const asOwner = { ...owner };
  const ctx = { ...env, service, principal: asOwner, operationId: "owner-review" };
  async function snapshot() {
    if ((await service.setting("ai.stopped")) === "true")
      throw new Error("AI actions are stopped by the owner.");
    const accounts = (await service.accounts(principal ?? owner)).filter(
      (account) => principal || account.assistantGrant?.permissions.includes("read"),
    );
    const allowed = new Map<string, Set<string>>();
    const senders = new Map<string, Sender>();
    const fingerprint = createHash("sha256");
    const bind = (value: unknown) => fingerprint.update(JSON.stringify([value]));
    const requireLevel = async (id: string, kind: "audience" | "outreach", email = false) => {
      const account = email ? undefined : accounts.find((a) => a.id === id);
      const mail = email ? await store.getRecord("email-account", id) : undefined;
      if (!account && !mail) throw new Error("This conversation cannot read the account.");
      const policy = await readAutonomyPolicy(store, id);
      if (autonomyLevel(policy, kind) === "suggest")
        throw new Error("Only prepares does not allow this operation.");
      bind([id, account?.platformId, account?.grants, account?.connected, mail, policy.version]);
      senders.set(id, {
        id,
        name: account?.name ?? mail?.name,
        platform: account?.platform ?? "email",
        from: mail?.from,
        grants: projectId ? account?.grants[projectId] : account?.grants,
        workingHours: policy.workingHours,
        levels: policy.levels,
      });
      if (account && !allowed.has(id)) allowed.set(id, new Set(["read"]));
    };
    const capture = action.startsWith("captureRules.");
    const series = action.startsWith("sequences.");
    const saveList = action === "lists.save";
    const id =
      series && action !== "sequences.save"
        ? str(input.sequenceId, "message series", 200)
        : input.id === undefined
          ? undefined
          : str(input.id, "item", 300);
    const rule = capture && id ? await store.getRecord("capture-rule", id) : undefined;
    const previous = series && id ? await store.getRecord("sequence", id) : undefined;
    if ((series && id && !previous) || (capture && !rule && action !== "captureRules.save"))
      throw new Error("Reviewed item not found.");
    const version = (previous ?? rule)?.version ?? 0;
    if (series || capture) checkVersion({ version }, input.expectedVersion);
    const listId = saveList
      ? id
      : action === "audience.collect" && input.targetListId === undefined
        ? undefined
        : str(
            input.listId ?? input.targetListId ?? rule?.targetListId ?? previous?.listId,
            "list",
            300,
          );
    const list = listId ? await store.getList(listId) : undefined;
    if (listId && !list && !saveList) throw new Error("List not found.");
    const projects =
      saveList && input.projectIds !== undefined
        ? array(input.projectIds, "projects", 20)
        : (list?.projectIds ?? (projectId ? [projectId] : []));
    if (
      projectId &&
      ((list && !list.projectIds.includes(projectId)) ||
        (projects.some((p) => p !== projectId) && saveList) ||
        (series && projects[0] !== projectId))
    )
      throw new Error("This project does not own the list.");
    if (action.startsWith("lists.")) {
      if (!accounts.length) throw new Error("You need read access to an account to manage people.");
      for (const account of accounts) await requireLevel(account.id, "audience");
    }
    let sequence = previous;
    let postLabel: string | undefined;
    if (capture || action === "audience.collect") {
      const postSource =
        action === "captureRules.save" || action === "audience.collect"
          ? parseCaptureSource(input.source)
          : rule?.source;
      if (postSource?.kind === "own_post_comments" && postSource.accountId && postSource.postRef)
        postLabel = await store.capturePostLabel(postSource.accountId, postSource.postRef);
      if (rule?.source.accountId) await requireLevel(rule.source.accountId, "audience");
      if (rule?.system) throw new Error("System rules require the owner.");
      if (action === "captureRules.save" || action === "audience.collect") {
        const accountId = parseCaptureSource(input.source).accountId;
        await requireLevel(accountId, "audience");
      }
      const effect =
        action === "captureRules.save" ? parseCaptureAction(input.action) : rule?.action;
      if (effect?.kind === "enroll") {
        sequence = await store.getRecord("sequence", effect.sequenceId);
        if (!sequence) throw new Error("Message series not found.");
      }
    }
    if (action === "sequences.save") {
      const parsed = await parseSequence(input, {
        store,
        service,
        principal: asOwner,
        existing: previous,
        now: 0,
      });
      // Generated IDs have no effect on the message or its schedule.
      sequence = {
        ...parsed,
        id: previous?.id ?? "",
        steps: parsed.steps.map((step, index) => ({
          ...step,
          id: ((input.steps as Input[])[index].id as string) ?? "",
        })),
      };
    }
    for (const candidate of new Set([previous, sequence])) {
      if (!candidate) continue;
      const target = await store.getList(candidate.listId);
      if (!target || (projectId && target.projectIds[0] !== projectId))
        throw new Error("Message series belongs to another project.");
      bind(target);
      for (const step of candidate.steps) {
        const accountId = str(step.accountId, "account", 200);
        await requireLevel(accountId, "outreach", step.channel === "email");
        if (candidate === sequence) {
          allowed.get(accountId)?.add("draft");
          allowed.get(accountId)?.add(CHANNEL_ACTION[step.channel]);
        }
      }
    }
    checkGrants(input.access, allowed, projects.slice(0, 1));
    if (series || (capture && action !== "captureRules.delete")) {
      await checkProposedAccess(ctx, action, input);
    }
    const current = list ? await members(env, list) : new Set<string>();
    bind([...current]);
    const after = saveList
      ? await members(env, {
          id: listId ?? "",
          kind: input.kind === "dynamic" ? "dynamic" : "static",
          ...(input.kind === "dynamic" ? { filter: parseFilter(input.filter) } : {}),
          name: String(input.name),
          projectIds: projects,
          createdAt: 0,
        })
      : new Set(current);
    if (saveList) bind([...after]);
    const collectedNames = new Map<string, string>();
    const joining: string[] = [],
      continuing: string[] = [],
      leaving: string[] = [];
    let collected: number | undefined,
      comments = 0,
      records = 0;
    if (action === "lists.addMembers") {
      for (const personId of new Set(array(input.personIds, "people", LIST_MEMBER_BATCH_LIMIT))) {
        const person = await store.getPerson(personId);
        if (!person || (principal && !(await canSeePerson({ ...ctx, principal }, person))))
          throw new Error("Person not found.");
        const blocked = await identityBlocked(store, person.handles, person.id);
        bind([person, blocked]);
        if (!blocked) after.add(person.id);
      }
    }
    if (action === "audience.collect") {
      const prep = await prepareCollection(ctx, input);
      if (!("page" in prep)) throw new Error(prep.unsupported ?? "Collection is unavailable.");
      asOwner.reviewedCollection ??= {
        page: structuredClone(prep.page),
        projectIds: projectId ? [projectId] : prep.projectIds,
      };
      const ids = new Set<string>();
      for (const item of prep.page.people.slice(0, prep.limit)) {
        if (!item.platformId) continue;
        const person = await store.findPersonByHandle(prep.account.id, item.platformId);
        const blocked = await identityBlocked(
          store,
          [{ platform: prep.account.platform, platformId: item.platformId }],
          person?.id,
        );
        bind([person, blocked]);
        if (!blocked) {
          const id = person?.id ?? personIdFor(prep.account.id, item.platformId);
          ids.add(id);
          records++;
          if (item.kind === "comment") comments++;
          if (list) after.add(id);
          const name = item.name ?? person?.name;
          const handle =
            item.username ?? person?.handles.find((h) => h.accountId === prep.account.id)?.username;
          collectedNames.set(
            id,
            [name === item.platformId ? undefined : name, handle && "@" + handle.replace(/^@/, "")]
              .filter(Boolean)
              .join(" ") || "—",
          );
        }
      }
      collected = ids.size;
      if (!list) joining.push(...ids);
    }
    const addedIds = [...after].filter((id) => !current.has(id));
    const removedIds = [...current].filter((id) => !after.has(id));
    const peopleAdded = addedIds.length;
    joining.push(...addedIds);
    leaving.push(...removedIds);
    let enrollments;
    if (series && sequence) {
      const existing = new Set<string>();
      let active = 0,
        cursor: string | undefined;
      const due = new Map<number, { step: number; people: number; earliestAt?: number }>();
      if (previous)
        do {
          const page = await store.listEnrollments({ sequenceId: previous.id, cursor, limit: 200 });
          for (const row of page.items) {
            existing.add(row.personId);
            bind(row);
            if (row.status === "active") {
              active++;
              (previous.listId !== sequence.listId ? leaving : continuing).push(row.personId);
              const step = row.stepIndex + 1;
              const group = due.get(step) ?? { step, people: 0 };
              group.people++;
              if (row.nextAt !== undefined)
                group.earliestAt = Math.min(row.nextAt, group.earliestAt ?? Infinity);
              due.set(step, group);
              bind(await store.getPerson(row.personId));
            }
          }
          cursor = page.next;
        } while (cursor);
      let added = 0,
        suppressed = 0;
      if (action === "sequences.start" && sequence.status !== "active") {
        for (const personId of [...current].slice(0, MAX_ENROLL_SCAN)) {
          if (existing.has(personId)) continue;
          const person = await store.getPerson(personId);
          bind(person);
          if (person) {
            added++;
            const blocked = await enrollmentBlocked(store, person, sequence.steps[0]);
            bind(blocked);
            if (blocked) suppressed++;
            else joining.push(personId);
          }
        }
      }
      enrollments = {
        active,
        added,
        suppressed,
        scheduled: [
          ...due.values(),
          ...(added > suppressed
            ? [{ step: 1, people: added - suppressed, delayHours: sequence.steps[0].delayHours }]
            : []),
        ],
        resumeExistingOnly: action === "sequences.resume",
        ...(previous && previous.listId !== sequence.listId
          ? { stopExistingEnrollments: true }
          : {}),
      };
    }
    const people = [];
    for (const [label, ids] of [
      [action === "audience.collect" && !list ? "Collected" : "Joining", joining],
      ["Continuing", continuing],
      ["Leaving", leaving],
    ] as const) {
      if (!ids.length) continue;
      const names = [];
      for (const id of ids.slice(0, 10)) {
        const person = await store.getPerson(id);
        const handle = person?.handles.find((h) => h.username)?.username;
        const name = person?.handles.some((h) => h.platformId === person.name)
          ? undefined
          : person?.name;
        names.push(
          collectedNames.get(id) ??
            ([name, handle && "@" + handle.replace(/^@/, "")].filter(Boolean).join(" ") || "—"),
        );
      }
      people.push({ label, count: ids.length, names });
    }
    const projectNames = new Map<string, string>();
    for (const id of projects) projectNames.set(id, (await service.project(owner, id)).name);
    const summary = audienceSummary(action, input, {
      projects: projectNames,
      postLabel,
      senders,
      list,
      rule,
      sequence,
      before: current.size,
      after: after.size,
      added: peopleAdded,
      removed: removedIds.length,
      collected,
      comments,
      people,
      enrollments,
    });
    const subject = {
      summary,
      peopleRemoved: removedIds.length,
      peopleAfter: after.size,
      ...(collected !== undefined ? { comments } : {}),
      list,
      projectIds: projects,
      peopleOnList: current.size,
      peopleAdded,
      collected: collected === undefined ? undefined : records,
      people: collected,
      rule,
      sequence: action === "sequences.save" ? previous : sequence,
      enrollments,
      accounts: [...senders.values()],
      version,
      ...(capture
        ? { futureCollection: action !== "captureRules.delete" && input.enabled === true }
        : {}),
    };
    return { subject, fingerprint: fingerprint.digest("hex") };
  }
  const reviewed = await snapshot();
  const verify = async () => {
    if (!isDeepStrictEqual(reviewed, await snapshot()))
      throw new Error("The reviewed content changed during approval. Ask again.");
  };
  const bound = { ...input };
  if (action === "lists.save") bound.projectIds = reviewed.subject.projectIds;
  if (reviewed.subject.rule || (action.startsWith("sequences.") && reviewed.subject.sequence))
    bound.expectedVersion = reviewed.subject.version;
  return { subject: reviewed.subject, verify, owner: asOwner, bound };
}
