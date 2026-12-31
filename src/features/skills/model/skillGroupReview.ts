import type { SkillGroupProposal } from "./skillGroups";

/** One suggested group while the owner decides: the suggestion, its edited name and what to leave out. */
export type ProposalReview = {
  proposal: SkillGroupProposal;
  name: string;
  included: boolean;
  /** Skills of the suggestion that the owner took out. */
  skipped: readonly string[];
};

export function reviewProposals(proposals: readonly SkillGroupProposal[]): ProposalReview[] {
  return proposals.map((proposal) => ({
    proposal,
    name: proposal.name,
    included: true,
    skipped: [],
  }));
}

/** What saving writes: chosen groups with their remaining skills. A blank name stays blank. */
export function acceptedProposals(review: readonly ProposalReview[]): SkillGroupProposal[] {
  return review
    .filter((group) => group.included)
    .map(({ proposal, name, skipped }) => ({
      ...proposal,
      name: name.trim(),
      skillNames: proposal.skillNames.filter((skill) => !skipped.includes(skill)),
    }))
    .filter((group) => group.skillNames.length > 0);
}

/** Skills that were up for grouping and end in no group. */
export function skillsLeftUngrouped(
  skills: readonly { name: string }[],
  review: readonly ProposalReview[],
): string[] {
  const placed = new Set(acceptedProposals(review).flatMap((group) => group.skillNames));
  return skills.map((skill) => skill.name).filter((name) => !placed.has(name));
}
