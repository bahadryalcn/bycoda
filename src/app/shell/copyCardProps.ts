import type { SessionSummary } from "../../features/sessions/data/sessionStore";

/** What a row owned by another copy of the project does, with the session it belongs to. */
export type CopyCardActions<ContextEvent, SelectEvent> = {
  contextMenu: (session: SessionSummary, event: ContextEvent) => void;
  archive: (session: SessionSummary, archived: boolean) => void;
  delete: (session: SessionSummary) => void;
  select: (session: SessionSummary, id: string, event: SelectEvent) => void;
};

type CopyMachine = { label: string; local: boolean };

/**
 * Keeps the props of another copy's session card identical between sidebar renders, so the
 * memoized card skips them. Ids can repeat across computers, so handlers are bound to the
 * session object; they reach the actions of the latest `setActions`.
 */
export function createCopyCardProps<ContextEvent, SelectEvent>() {
  let actions: CopyCardActions<ContextEvent, SelectEvent>;
  const handlers = new WeakMap<SessionSummary, ReturnType<typeof bind>>();
  const machines = new WeakMap<SessionSummary, CopyMachine>();
  const bind = (session: SessionSummary) => ({
    onContextMenu: (_id: string, event: ContextEvent) => actions.contextMenu(session, event),
    onArchive: (_id: string, archived: boolean) => actions.archive(session, archived),
    onDelete: () => actions.delete(session),
    onSelect: (id: string, event: SelectEvent) => actions.select(session, id, event),
  });
  return {
    setActions(next: CopyCardActions<ContextEvent, SelectEvent>) {
      actions = next;
    },
    handlers(session: SessionSummary) {
      let known = handlers.get(session);
      if (!known) handlers.set(session, (known = bind(session)));
      return known;
    },
    machine(session: SessionSummary, next: CopyMachine): CopyMachine {
      const known = machines.get(session);
      if (known?.label === next.label && known.local === next.local) return known;
      machines.set(session, next);
      return next;
    },
  };
}
