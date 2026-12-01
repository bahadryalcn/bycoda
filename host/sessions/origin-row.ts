import { randomUUID } from "node:crypto";
import type { Block, Session } from "../../src/features/sessions/model/session";

type Origin = NonNullable<Block["branchOrigin"]>;

/** Starts a new conversation with a row that links back to the reply it was made from. */
export function withOriginRow(
  session: Session,
  source: Omit<Origin, "kind"> | undefined,
  kind: NonNullable<Origin["kind"]>,
): Session {
  if (!source || session.blocks.some((block) => !block.draft)) return session;
  const label = kind === "handoff" ? "Handed off from" : "Second opinion on";
  return {
    ...session,
    blocks: [
      ...session.blocks,
      {
        id: randomUUID(),
        role: "system",
        // Plain-text fallback for surfaces that do not draw the origin row.
        text: `${label} ${source.title}`,
        branchOrigin: { ...source, kind },
      },
    ],
  };
}
