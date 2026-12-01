import { randomUUID } from "node:crypto";
import type { HostSession } from "../../src/features/connections/model/protocol";
import {
  ORIGIN_PLACE_NOTES,
  type OriginPlace,
} from "../../src/features/sessions/model/originPlace";
import type { Block, Session } from "../../src/features/sessions/model/session";
import type { HostStore } from "../store";
import { RequestAuthorizationError } from "../store-db";
import { workspacePathKey } from "../workspaces/workspace-paths";
import { isProjectlessScope } from "./projectless-scope";

type Origin = NonNullable<Block["branchOrigin"]>;

/** Plain-text fallback for surfaces that do not draw the origin row. */
export const originText = (text: string, place: OriginPlace | undefined) =>
  place ? `${text}. ${ORIGIN_PLACE_NOTES[place]}` : text;

/** A copied origin row keeps its link. Its place was about the chat it was copied from. */
export function withoutPlace(block: Block): Block {
  if (!block.branchOrigin?.place) return block;
  const { place, ...branchOrigin } = block.branchOrigin;
  const note = originText("", place);
  return {
    ...block,
    branchOrigin,
    text: block.text.endsWith(note) ? block.text.slice(0, -note.length) : block.text,
  };
}

/**
 * Where a handoff or second opinion works, when that is not its source's folder. Its place comes
 * from the project's setting, or each has its own folder when there is no project, so the first
 * message says so. Nothing is said about an unknown source or one in another project, or when the
 * place cannot be worked out: the note must never stop the message.
 */
export async function originPlace(
  store: Pick<HostStore, "sessionAuthority" | "session" | "project">,
  target: HostSession,
  source: { sessionId: string } | undefined,
): Promise<OriginPlace | undefined> {
  if (!source || target.session.blocks.some((block) => !block.draft)) return undefined;
  try {
    if ((await store.sessionAuthority(source.sessionId))?.projectId !== target.projectId)
      return undefined;
    const folder = ({ session }: HostSession) =>
      workspacePathKey(session.worktreeCwd ?? session.cwd);
    const here = folder(target);
    if (here === folder(await store.session(source.sessionId))) return undefined;
    // The reserved project has no folder to look up.
    if (isProjectlessScope(target.projectId)) return "otherFolder";
    return here === workspacePathKey((await store.project(target.projectId)).cwd)
      ? "projectFolder"
      : "otherFolder";
  } catch (error) {
    // This runs in the message's transaction. A database error, which always has `errcode`, may
    // have ended that transaction, so nothing more may be written. Lost access is no note problem.
    if (
      error instanceof RequestAuthorizationError ||
      (error instanceof Error && "errcode" in error)
    )
      throw error;
    // For example, the source moved to another Host or its stored chat cannot be read.
    console.warn("Where a new conversation works could not be compared with its source", error);
    return undefined;
  }
}

/** Starts a new conversation with a row that links back to the reply it was made from. */
export function withOriginRow(
  session: Session,
  source: Omit<Origin, "kind" | "place"> | undefined,
  kind: NonNullable<Origin["kind"]>,
  place?: OriginPlace,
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
        text: originText(`${label} ${source.title}`, place),
        branchOrigin: { ...source, kind, ...(place ? { place } : {}) },
      },
    ],
  };
}
