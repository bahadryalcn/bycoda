import { useFormat, useT } from "../../../shared/i18n";
import { DEFAULT_PROVIDER_ACCOUNT_ID } from "../../providers/public/providerAccounts";
import type { DockAgent } from "../model/activityDock";
import { modelNameBesideIcon } from "../model/modelDisplayName";
import type { HarnessId } from "../model/session";
import { useSession } from "../model/sessionsStore";
import { delegationParentOf } from "../model/delegatedAgents";
import { AdvisorBadge, SubagentRowContent } from "./SubagentRowContent";
import { useSubagentRunIdentity } from "./useSubagentRunIdentity";

/** The provider and identity beside the dock's shared status column. */
export function DockAgentCard({
  agent,
  provider,
  advisorModel,
}: {
  agent: DockAgent;
  provider?: HarnessId;
  /** A built-in advisor row is named for the session's advisor model. */
  advisorModel?: string;
}) {
  const t = useT();
  const { formatElapsed } = useFormat();
  const child = useSession(agent.sessionId);
  const { account, effort } = useSubagentRunIdentity(
    child ?? { harness: provider, providerAccountId: agent.providerAccountId },
    child?.model,
  );
  const builtInAdvisor = agent.kind === "advisor";
  const advisor = builtInAdvisor || (!!child && delegationParentOf(child)?.kind === "advisor");
  const elapsed =
    agent.status !== "running" && agent.startedAt !== undefined && agent.endedAt !== undefined
      ? (formatElapsed(Math.max(0, agent.endedAt - agent.startedAt)) ?? undefined)
      : undefined;
  return (
    <SubagentRowContent
      layout="dock"
      harness={provider}
      account={account}
      name={builtInAdvisor ? (advisorModel ?? agent.name) : agent.name}
      active={false}
      failed={false}
      handle={agent.crewMember?.handle}
      badge={advisor ? <AdvisorBadge /> : undefined}
      details={[
        agent.round && agent.round > 1 ? t("Round {p0}", { p0: agent.round }) : undefined,
        builtInAdvisor && agent.status === "done" && agent.advice ? t("Consulted") : undefined,
        agent.model ? modelNameBesideIcon(agent.model) : advisor ? undefined : t("Subagent"),
        // Show an account label only when multiple accounts exist or a remote Host names a non-default one.
        account
          ? account.accountLabel
          : agent.providerAccountId && agent.providerAccountId !== DEFAULT_PROVIDER_ACCOUNT_ID
            ? agent.providerAccountId
            : undefined,
        effort,
        elapsed,
        agent.nested ? t("Subagents: {p0}", { p0: agent.nested }) : undefined,
      ]}
    />
  );
}
