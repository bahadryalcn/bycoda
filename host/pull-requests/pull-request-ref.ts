import type { PullRequestRef } from "../../src/shared/model/host-contracts/pull-requests";

export type { PullRequestRef };

export const GITHUB_HOST = "github.com";

const SEGMENT = "[A-Za-z0-9_.-]{1,100}";
const REPO = new RegExp(`^(${SEGMENT})/(${SEGMENT})$`);
const PR_URL = new RegExp(
  `^https://github\\.com/(${SEGMENT})/(${SEGMENT})/pull/([1-9][0-9]{0,8})(?:[/?#].*)?$`,
);
const KEY = new RegExp(`^github\\.com/(${SEGMENT}/${SEGMENT})#([1-9][0-9]{0,8})$`);

/** `.` and `..` match the character class but would change a request path. */
const isPlainSegment = (segment: string) => segment !== "." && segment !== "..";

/** Whether `repo` is an `owner/name` the Host may put into a GitHub request path. */
export function isRepositoryName(repo: string): boolean {
  const match = REPO.exec(repo);
  return !!match && isPlainSegment(match[1]) && isPlainSegment(match[2]);
}

/** Whether a ref from a client names a github.com pull request the Host may request. */
export function isPullRequestRef(ref: PullRequestRef): boolean {
  return (
    ref.host === GITHUB_HOST &&
    isRepositoryName(ref.repo) &&
    Number.isSafeInteger(ref.number) &&
    ref.number >= 1 &&
    ref.number <= 999_999_999
  );
}

/** Cache, stream and link key: `github.com/owner/repo#N`. */
export function pullRequestKey(ref: PullRequestRef): string {
  return `${ref.host}/${ref.repo}#${ref.number}`;
}

export function parsePullRequestKey(key: string): PullRequestRef | undefined {
  const match = KEY.exec(key);
  if (!match) return undefined;
  const ref: PullRequestRef = { host: GITHUB_HOST, repo: match[1], number: Number(match[2]) };
  return isPullRequestRef(ref) ? ref : undefined;
}

/** The canonical web address of a pull request. */
export function pullRequestUrl(ref: PullRequestRef): string {
  return `https://github.com/${ref.repo}/pull/${ref.number}`;
}

/** GitHub treats owner and repository names case-insensitively. */
export function samePullRequest(a: PullRequestRef, b: PullRequestRef): boolean {
  return (
    a.host === b.host && a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase()
  );
}

/** Accepts only a github.com pull request link and returns its ref and canonical form. */
export function parsePullRequestUrl(
  raw: string,
): { ref: PullRequestRef; url: string; number: number } | undefined {
  const match = PR_URL.exec(raw.trim());
  if (!match || !isPlainSegment(match[1]) || !isPlainSegment(match[2])) return undefined;
  const ref: PullRequestRef = {
    host: GITHUB_HOST,
    repo: `${match[1]}/${match[2]}`,
    number: Number(match[3]),
  };
  return { ref, url: pullRequestUrl(ref), number: ref.number };
}
