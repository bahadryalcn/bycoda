import { t } from "../../../shared/i18n";
import { decodeConnectScheme, type ConnectSchemePayload } from "./connectScheme";
import { hostOf, parseSshEntry, type SshAddPlan } from "./machineCandidates";
import { parseMachineDraft } from "./machineEdit";
import type { AddProblem } from "./pairingProblem";

/** What the one Add device field holds. */
export type AddEntry =
  | { kind: "link"; payload: ConnectSchemePayload }
  | { kind: "ssh"; plan: SshAddPlan }
  | { kind: "url"; url: string }
  | { kind: "problem"; problem: AddProblem };

/**
 * Reads a connect link, an SSH address or a Host URL. `known` is the found or attempted computer the
 * field was filled from; its name, second address and identity stay while the address names its host.
 */
export function readAddEntry(text: string, known?: SshAddPlan): AddEntry {
  const entry = text.trim();
  if (entry.includes('"bycoda.mobile-pairing"'))
    return {
      kind: "problem",
      problem: {
        title: t("This is a phone pairing code. Use it in the Bycoda mobile app."),
      },
    };
  if (/^https?:\/\//i.test(entry)) return { kind: "url", url: entry };
  if (entry.includes("://")) {
    const link = decodeConnectScheme(entry);
    if (link.ok) return { kind: "link", payload: link.payload };
    return {
      kind: "problem",
      problem: {
        title: t("This link is not complete. Copy it again on the other computer."),
        details: link.error,
      },
    };
  }
  const { target, port } = parseSshEntry(entry);
  const checked = parseMachineDraft({ name: "", target, port: port ? String(port) : "" });
  if (!checked.ok)
    return {
      kind: "problem",
      problem: { title: t("Enter a connect link or an address such as user@my-mac-mini.") },
    };
  const same = known && hostOf(known.target) === hostOf(target) ? known : undefined;
  return {
    kind: "ssh",
    plan: { ...same, name: same?.name ?? "", target, port, alternate: same?.alternate ?? null },
  };
}

/** The plan with the user name the owner gave, or why it cannot be one. */
export function planWithUser(plan: SshAddPlan, user: string): SshAddPlan | undefined {
  const name = user.trim();
  const target = `${name}@${plan.target}`;
  if (!name || !parseMachineDraft({ name: "", target, port: "" }).ok) return undefined;
  return {
    ...plan,
    target,
    alternate:
      plan.alternate && !plan.alternate.includes("@")
        ? `${name}@${plan.alternate}`
        : plan.alternate,
  };
}
