import type { Block, Session } from "./session";
import { getSessions, selectSessionById } from "./sessionsStore";

/**
 * Read only from event handlers: local sessions follow the store; remote panes follow their
 * committed Host projection, with the live streamed text layered on when a transcript is given.
 */
export function currentSessionAccessor(
  renderedSession: { readonly current: Session },
  renderedRemote: { readonly current: boolean },
  renderedTranscript?: {
    readonly current: { getSnapshot: () => (blocks: Block[]) => Block[] } | undefined;
  },
): { readonly current: Session } {
  return {
    get current() {
      const rendered = renderedSession.current;
      const session = renderedRemote.current
        ? rendered
        : (selectSessionById(getSessions(), rendered.id) ?? rendered);
      const project = renderedTranscript?.current?.getSnapshot();
      const blocks = project ? project(session.blocks) : session.blocks;
      return blocks === session.blocks ? session : { ...session, blocks };
    },
  };
}
