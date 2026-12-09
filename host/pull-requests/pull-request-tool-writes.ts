import { truncateGraphemes } from "../../src/shared/lib/text/truncate";
import {
  PULL_REQUEST_CONFIRM,
  pullRequestError,
  type MergeMethod,
  type PullRequestDetail,
  type PullRequestRef,
  type ReviewDraftComment,
  type ReviewVerdict,
} from "../../src/shared/model/host-contracts/pull-requests";
import type { RuntimeLogPrincipal } from "../execution/runtime-log-tools";
import {
  HEAD_SHA_SCHEMA,
  TARGET_SCHEMA,
  booleanField,
  checkNames,
  enumField,
  findCheck,
  headShaField,
  parsePullRequestTarget,
  stringListField,
  textField,
  toolObject,
} from "./pull-request-tool-input";
import type { PullRequestService } from "./pull-request-service";
import { requireReviewGuides } from "./review-guide/guide-job";

/** The same bounds the desktop's native review approval accepts. */
const REVIEW_BODY = 30_000;
const REVIEW_TOTAL = 60_000;
const COMMENT_BODY = 65_536;
const PR_BODY = 65_536;
const TITLE = 256;
const BRANCH = /^(?:[A-Za-z0-9-]{1,39}:)?[A-Za-z0-9._/-]{1,255}$/;
const THREAD_ID = /^[A-Za-z0-9_=-]{1,200}$/;
const METHODS = ["merge", "squash", "rebase"] as const;
const VERDICTS = ["comment", "approve", "request-changes"] as const;

const names = {
  type: "array",
  minItems: 1,
  maxItems: 20,
  items: { type: "string", minLength: 1, maxLength: 200 },
};

export const PULL_REQUEST_WRITE_TOOL_SCHEMAS = {
  "pullRequests.link": toolObject({ ...TARGET_SCHEMA }),
  "pullRequests.unlink": toolObject({ ...TARGET_SCHEMA }),
  "pullRequests.checks.rerun": toolObject({
    ...TARGET_SCHEMA,
    check: { type: "string", minLength: 1, maxLength: 500 },
  }),
  "pullRequests.create": toolObject(
    {
      title: { type: "string", minLength: 1, maxLength: TITLE },
      body: { type: "string", maxLength: PR_BODY },
      base: { type: "string", minLength: 1, maxLength: 255 },
      head: { type: "string", minLength: 1, maxLength: 300 },
      draft: { type: "boolean" },
      labels: names,
    },
    ["title", "body"],
  ),
  "pullRequests.update": toolObject({
    ...TARGET_SCHEMA,
    title: { type: "string", minLength: 1, maxLength: TITLE },
    body: { type: "string", maxLength: PR_BODY },
    ready: { type: "boolean" },
    state: { type: "string", enum: ["open", "closed"] },
    addLabels: names,
    removeLabels: names,
    requestReviewers: names,
    removeReviewers: names,
  }),
  "pullRequests.respond": toolObject({
    ...TARGET_SCHEMA,
    body: { type: "string", minLength: 1, maxLength: COMMENT_BODY },
    reviewThreadId: { type: "string", minLength: 1, maxLength: 200 },
    resolved: { type: "boolean" },
  }),
  "pullRequests.review": toolObject(
    {
      ...TARGET_SCHEMA,
      verdict: { type: "string", enum: [...VERDICTS] },
      expectedHeadSha: HEAD_SHA_SCHEMA,
      body: { type: "string", maxLength: REVIEW_BODY },
      comments: {
        type: "array",
        maxItems: 50,
        items: toolObject(
          {
            path: { type: "string", minLength: 1, maxLength: 1000 },
            line: { type: "integer", minimum: 1, maximum: 2147483647 },
            startLine: { type: "integer", minimum: 1, maximum: 2147483647 },
            side: { type: "string", enum: ["new", "old"] },
            body: { type: "string", minLength: 1, maxLength: REVIEW_BODY },
          },
          ["path", "line", "body"],
        ),
      },
    },
    ["verdict", "expectedHeadSha"],
  ),
  "pullRequests.merge": toolObject(
    {
      ...TARGET_SCHEMA,
      expectedHeadSha: HEAD_SHA_SCHEMA,
      method: { type: "string", enum: [...METHODS] },
      auto: { type: "boolean" },
    },
    ["expectedHeadSha"],
  ),
  "pullRequests.guide.write": toolObject({ ...TARGET_SCHEMA, expectedHeadSha: HEAD_SHA_SCHEMA }),
};
export type PullRequestWriteTool = keyof typeof PULL_REQUEST_WRITE_TOOL_SCHEMAS;
export const isPullRequestWriteTool = (action: string): action is PullRequestWriteTool =>
  Object.hasOwn(PULL_REQUEST_WRITE_TOOL_SCHEMAS, action);
/** Writes that always ask the owner natively (approving reviews only; see `describe`). */
export const PULL_REQUEST_OWNER_APPROVAL_TOOLS = ["pullRequests.merge", "pullRequests.review"];

export const describePullRequestWriteTool = (action: string): string | undefined => {
  if (action === "pullRequests.link")
    return "Link a GitHub pull request to this session without watching it, so the owner sees it beside the session. Pass url or number, or neither for this session's branch.";
  if (action === "pullRequests.unlink")
    return "Remove one of this session's pull request links (and its watch). Returns removed=false when this session had no such link.";
  if (action === "pullRequests.checks.rerun")
    return "Rerun one check of a pull request (check is its id or name from pullRequests.read include checks), or without check every failed one. A watch of the pull request waits for the rerun checks again.";
  if (action === "pullRequests.create")
    return "Open a GitHub pull request from this session's branch: pushes the branch first (setting its upstream when it has none), then creates the pull request and links it to this session. base defaults to the repository's default branch; head defaults to the current branch (a named other head is not pushed). A fork's pull request goes to its upstream repository. Commit before creating.";
  if (action === "pullRequests.update")
    return "Change a pull request: title, body, ready (true marks ready for review, false converts to draft), state (closed or open; closing asks the owner natively unless this Full access session may close), labels and reviewers (logins, or org/team for teams). Changes apply in that order; an error says which already applied.";
  if (action === "pullRequests.respond")
    return "Comment on a pull request, or reply in a review thread with reviewThreadId (from pullRequests.read include threads). resolved with reviewThreadId resolves or reopens that thread; body and resolved may be combined.";
  if (action === "pullRequests.review")
    return "Submit a review on the head you read: verdict comment, approve or request-changes, expectedHeadSha from pullRequests.read, body (required for request-changes) and up to 50 line comments (path, line, optional startLine and side new|old). Fails with PULL_REQUEST_HEAD_MOVED after a new push: read again first. Approving asks the owner natively unless this Full access session may approve.";
  if (action === "pullRequests.merge")
    return "Merge a pull request at the head you read (expectedHeadSha from pullRequests.read), with method merge, squash or rebase (default: the repository's first allowed). auto enables auto-merge instead, which merges once requirements pass. Asks the owner natively unless this Full access session may merge; a watch of it sends nothing for your own merge. Fails with PULL_REQUEST_HEAD_MOVED after a new push. Not for delegated sessions: report the URL to your parent.";
  if (action === "pullRequests.guide.write")
    return "Write the review guide of a pull request: a model reads a throwaway checkout of its head and writes a reading tour. Returns at once with the running run (a run already writing the current head is joined); read the result later with pullRequests.guide.read. Optional expectedHeadSha fails with PULL_REQUEST_HEAD_MOVED after a new push. Refused when review guides are off in Settings or this project is not a checkout of the pull request's repository.";
  return undefined;
};

/** What a write needs from the caller's runtime, supplied per call by the conversation route. */
export type PullRequestWritePorts = {
  /** The session works for a parent session. */
  delegated: boolean;
  /** The project's checkout: the folder the owner's native approval names. */
  projectCwd: string;
  /** Pushes `checkout`'s current branch through the Host's Git push action. */
  push(checkout: string): Promise<void>;
  /** The owner's native approval of an inbox-shaped operation, exactly as `inbox.prAction`. */
  approve(operation: Record<string, unknown>): Promise<unknown>;
};

type Service = Pick<
  PullRequestService,
  | "sessionTarget"
  | "detail"
  | "linkSet"
  | "linkRemove"
  | "checksRerun"
  | "createTarget"
  | "create"
  | "edit"
  | "action"
  | "labels"
  | "reviewers"
  | "comment"
  | "resolveThread"
  | "submitReview"
  | "reviewGuides"
>;

function reviewComments(value: unknown): ReviewDraftComment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 50)
    throw new Error("comments must list at most 50 line comments.");
  return value.map((entry, index): ReviewDraftComment => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const path = textField(item, "path", 1000, true)!;
    if (
      path.startsWith("/") ||
      /[\\:]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..")
    )
      throw new Error(`comments[${index}].path must be a relative path of the diff.`);
    const line = item.line;
    const startLine = item.startLine;
    if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1 || line > 2147483647)
      throw new Error(`comments[${index}].line must be a positive line number.`);
    if (
      startLine !== undefined &&
      (typeof startLine !== "number" ||
        !Number.isSafeInteger(startLine) ||
        startLine < 1 ||
        startLine >= line)
    )
      throw new Error(`comments[${index}].startLine must be below line.`);
    const side = enumField(item, "side", ["new", "old"] as const) ?? "new";
    return {
      id: `c${index + 1}`,
      path,
      side,
      line,
      ...(startLine !== undefined ? { startLine: startLine as number } : {}),
      body: textField(item, "body", REVIEW_BODY, true)!,
    };
  });
}

function branchField(input: Record<string, unknown>, key: string): string | undefined {
  const value = textField(input, key, 300);
  if (value !== undefined && (!BRANCH.test(value) || value.startsWith("-") || value.includes("..")))
    throw new Error(`${key} must be a branch name.`);
  return value;
}

const item = (ref: PullRequestRef) => ({
  provider: "github",
  kind: "pr",
  number: ref.number,
  repo: ref.repo,
});

/** The agent's pull request writes. Each re-checks the session's authority before acting. */
export class PullRequestToolWrites {
  constructor(private readonly service: Service) {}

  async call(
    action: PullRequestWriteTool,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    check: () => Promise<void>,
    ports: PullRequestWritePorts | undefined,
  ): Promise<unknown> {
    const { projectId, sessionId } = principal;
    if (action === "pullRequests.create") return await this.create(input, principal, check, ports);
    const target = parsePullRequestTarget(input);
    const ref = await this.service.sessionTarget(projectId, sessionId, target);
    if (action === "pullRequests.link") {
      await check();
      const { link } = await this.service.linkSet(projectId, sessionId, ref, "agent");
      return {
        linkId: link.id,
        number: link.ref.number,
        repo: link.ref.repo,
        url: link.url,
        state: link.snapshot?.state ?? "unknown",
        watching: !!link.watch,
      };
    }
    if (action === "pullRequests.unlink") {
      await check();
      return await this.service.linkRemove(projectId, sessionId, ref);
    }
    if (action === "pullRequests.checks.rerun") {
      const wanted = textField(input, "check", 500);
      let checkIds: string[] | undefined;
      if (wanted !== undefined) {
        const detail = await this.service.detail(projectId, ref, true);
        const found = findCheck(detail.checkRuns, wanted);
        if (!found)
          throw new Error(
            `No check named ${truncateGraphemes(wanted, 100)}. Checks: ${checkNames(detail.checkRuns)}.`,
          );
        checkIds = [found.id];
      }
      await check();
      return await this.service.checksRerun(
        projectId,
        ref,
        checkIds ? { checkIds } : { failed: true },
      );
    }
    if (action === "pullRequests.update")
      return await this.update(projectId, sessionId, ref, input, check, ports);
    if (action === "pullRequests.respond") {
      const body = textField(input, "body", COMMENT_BODY);
      const threadId = textField(input, "reviewThreadId", 200);
      const resolved = booleanField(input, "resolved");
      if (threadId !== undefined && !THREAD_ID.test(threadId))
        throw new Error("reviewThreadId must be a thread id from pullRequests.read.");
      if (body === undefined && resolved === undefined)
        throw new Error("Pass body, resolved, or both.");
      if (body !== undefined && !body.trim()) throw new Error("body must not be empty.");
      if (resolved !== undefined && threadId === undefined)
        throw new Error("resolved needs reviewThreadId.");
      await check();
      const result: Record<string, unknown> = {};
      if (body !== undefined) {
        const { comment } = await this.service.comment(projectId, ref, body, threadId);
        result.comment = { id: comment.id, url: comment.url };
      }
      if (resolved !== undefined && threadId !== undefined) {
        await check();
        const thread = await this.service.resolveThread(projectId, ref, threadId, resolved);
        result.thread = { id: thread.threadId, isResolved: thread.isResolved };
      }
      return result;
    }
    if (action === "pullRequests.review")
      return await this.review(ref, input, principal, check, ports);
    if (action === "pullRequests.merge")
      return await this.merge(ref, input, principal, check, ports);
    if (action === "pullRequests.guide.write") {
      const expected =
        input.expectedHeadSha === undefined ? undefined : headShaField(input, "expectedHeadSha");
      await check();
      return await requireReviewGuides(this.service).write(projectId, ref, expected);
    }
    throw new Error("Unknown pull request action");
  }

  private async create(
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    check: () => Promise<void>,
    ports: PullRequestWritePorts | undefined,
  ) {
    const { projectId, sessionId } = principal;
    const title = textField(input, "title", TITLE, true)!;
    const body = textField(input, "body", PR_BODY, false) ?? "";
    const base = branchField(input, "base");
    const head = branchField(input, "head");
    if (base?.includes(":")) throw new Error("base must be a branch of the repository.");
    const draft = booleanField(input, "draft");
    const labels = stringListField(input, "labels", 20);
    if (!ports) throw new Error("Pull requests can be created only from a session on this Host.");
    const target = await this.service.createTarget(projectId, sessionId, {
      ...(base ? { base } : {}),
      ...(head ? { head } : {}),
    });
    // Only the checked-out branch is pushed; a named other head must already be on GitHub.
    const pushed = head === undefined || head === target.branch;
    if (pushed) {
      await check();
      await ports.push(target.checkout);
    }
    await check();
    const created = await this.service.create(projectId, sessionId, {
      repo: target.repo,
      title,
      body,
      base: target.base,
      head: target.head,
      ...(draft ? { draft } : {}),
      ...(labels ? { labels } : {}),
    });
    return {
      linkId: created.link.id,
      number: created.link.ref.number,
      repo: created.link.ref.repo,
      url: created.link.url,
      base: target.base,
      head: target.head,
      pushed,
      ...(created.labelError ? { labelError: created.labelError } : {}),
    };
  }

  private async update(
    projectId: string,
    sessionId: string,
    ref: PullRequestRef,
    input: Record<string, unknown>,
    check: () => Promise<void>,
    ports: PullRequestWritePorts | undefined,
  ) {
    const title = textField(input, "title", TITLE);
    if (title !== undefined && !title.trim()) throw new Error("title must not be empty.");
    const body = textField(input, "body", PR_BODY);
    const ready = booleanField(input, "ready");
    const state = enumField(input, "state", ["open", "closed"] as const);
    const lists = {
      addLabels: stringListField(input, "addLabels", 20),
      removeLabels: stringListField(input, "removeLabels", 20),
      requestReviewers: stringListField(input, "requestReviewers", 20),
      removeReviewers: stringListField(input, "removeReviewers", 20),
    };
    const steps: [string, () => Promise<unknown>][] = [];
    if (title !== undefined || body !== undefined)
      steps.push([
        "title/body",
        () =>
          this.service.edit(projectId, ref, {
            ...(title !== undefined ? { title } : {}),
            ...(body !== undefined ? { body } : {}),
          }),
      ]);
    let head: string | undefined;
    const stateAction = async (action: "ready" | "draft" | "close" | "reopen") => {
      head ??= (await this.service.detail(projectId, ref, true)).headSha;
      return await this.service.action(projectId, ref, action, {
        expectedHeadSha: head,
        sessionId,
      });
    };
    if (ready !== undefined)
      steps.push([ready ? "ready" : "draft", () => stateAction(ready ? "ready" : "draft")]);
    if (state)
      steps.push([
        state === "closed" ? "closed" : "reopened",
        () => stateAction(state === "closed" ? "close" : "reopen"),
      ]);
    const meta = (
      kind: "labels" | "reviewers",
      op: "add" | "remove",
      values: string[] | undefined,
      label: string,
    ) => {
      if (!values) return;
      steps.push([
        label,
        () =>
          kind === "labels"
            ? this.service.labels(projectId, {
                projectId,
                ref,
                op,
                values,
                confirm: PULL_REQUEST_CONFIRM.labels,
              })
            : this.service.reviewers(projectId, {
                projectId,
                ref,
                op,
                values,
                confirm: PULL_REQUEST_CONFIRM.reviewers,
              }),
      ]);
    };
    meta("labels", "add", lists.addLabels, "labels added");
    meta("labels", "remove", lists.removeLabels, "labels removed");
    meta("reviewers", "add", lists.requestReviewers, "reviewers requested");
    meta("reviewers", "remove", lists.removeReviewers, "reviewers removed");
    if (!steps.length) throw new Error("Pass at least one change.");
    // Closing ends the pull request like a merge: the owner allows it before any change applies.
    if (state === "closed")
      await this.ownerApproves(ports, { action: "pr-action", item: item(ref), prAction: "close" });
    const changed: string[] = [];
    for (const [label, run] of steps) {
      try {
        await check();
        await run();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(
          `${message} (already applied: ${changed.length ? changed.join(", ") : "nothing"})`,
        );
      }
      changed.push(label);
    }
    const detail = await this.service.detail(projectId, ref);
    return {
      number: detail.ref.number,
      url: detail.url,
      changed,
      title: detail.title,
      state: detail.state,
      isDraft: detail.isDraft,
      labels: detail.labels.map((label) => label.name),
      reviewers: detail.reviewers.map((reviewer) => ({
        login: reviewer.login,
        state: reviewer.state,
      })),
    };
  }

  private async review(
    ref: PullRequestRef,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    check: () => Promise<void>,
    ports: PullRequestWritePorts | undefined,
  ) {
    const verdict = enumField(input, "verdict", VERDICTS);
    if (!verdict) throw new Error(`verdict must be one of: ${VERDICTS.join(", ")}.`);
    const expectedHeadSha = headShaField(input);
    const body = textField(input, "body", REVIEW_BODY) ?? "";
    const comments = reviewComments(input.comments);
    if (
      body.length + comments.reduce((total, comment) => total + comment.body.length, 0) >
      REVIEW_TOTAL
    )
      throw new Error(`The review is longer than ${REVIEW_TOTAL} characters.`);
    if (verdict === "request-changes" && !body.trim())
      throw new Error("A request-changes review needs a body.");
    if (verdict === "comment" && !body.trim() && !comments.length)
      throw new Error("A comment review needs a body or line comments.");
    if (verdict === "approve")
      await this.ownerApproves(ports, {
        action: "review",
        item: item(ref),
        commitId: expectedHeadSha,
        event: "APPROVE",
        body,
        comments: comments.map((comment) => ({
          path: comment.path,
          line: comment.line,
          side: comment.side === "old" ? "LEFT" : "RIGHT",
          body: comment.body,
          ...(comment.startLine !== undefined ? { startLine: comment.startLine } : {}),
        })),
      });
    await check();
    const result = await this.service.submitReview(principal.projectId, ref, {
      expectedHeadSha,
      verdict: verdict satisfies ReviewVerdict,
      body,
      ...(comments.length ? { comments } : {}),
    });
    return { number: ref.number, verdict, headSha: expectedHeadSha, ...result };
  }

  private async merge(
    ref: PullRequestRef,
    input: Record<string, unknown>,
    principal: RuntimeLogPrincipal,
    check: () => Promise<void>,
    ports: PullRequestWritePorts | undefined,
  ) {
    const { projectId } = principal;
    const expectedHeadSha = headShaField(input);
    const wanted = enumField(input, "method", METHODS);
    const auto = booleanField(input, "auto") === true;
    if (ports?.delegated)
      throw new Error(
        "This session works for a parent session and cannot merge pull requests. Report the pull request URL to your parent instead.",
      );
    const detail: PullRequestDetail = await this.service.detail(projectId, ref, true);
    if (detail.state !== "open") throw new Error(`This pull request is already ${detail.state}.`);
    if (detail.headSha.toLowerCase() !== expectedHeadSha)
      throw pullRequestError(
        "HEAD_MOVED",
        `The head is now ${detail.headSha.slice(0, 7)}; read the pull request again first.`,
      );
    if (wanted && detail.mergeMethods.length && !detail.mergeMethods.includes(wanted))
      throw new Error(`This repository allows: ${detail.mergeMethods.join(", ")}.`);
    if (auto && !detail.autoMergeAllowed)
      throw new Error("This repository does not allow auto-merge.");
    const method: MergeMethod = wanted ?? detail.mergeMethods[0] ?? "merge";
    await this.ownerApproves(ports, {
      action: "pr-action",
      item: item(ref),
      prAction: method,
      expectedHeadOid: expectedHeadSha,
    });
    await check();
    // The service marks the end as this session's own, so only this session's watch stays
    // quiet; a refused write clears the mark.
    const after = await this.service.action(projectId, ref, auto ? "enable-auto-merge" : "merge", {
      expectedHeadSha,
      method,
      sessionId: principal.sessionId,
    });
    return {
      number: after.ref.number,
      url: after.url,
      state: after.state,
      method,
      ...(auto ? { autoMerge: after.autoMerge?.method ?? method } : {}),
      headSha: expectedHeadSha,
    };
  }

  /** Native owner approval, refused unless the owner (or Full access) says yes. */
  private async ownerApproves(
    ports: PullRequestWritePorts | undefined,
    operation: Record<string, unknown>,
  ): Promise<void> {
    if (!ports) throw new Error("This pull request write needs the owner's approval on this Host.");
    const result = (await ports.approve({ ...operation, cwd: ports.projectCwd })) as
      | { approved?: unknown }
      | undefined;
    if (result?.approved !== true) throw new Error("Owner declined this pull request operation.");
  }
}
