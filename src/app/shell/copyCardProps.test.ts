import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../features/sessions/data/sessionStore";
import { createCopyCardProps } from "./copyCardProps";

const session = (id: string) => ({ id }) as SessionSummary;

describe("createCopyCardProps", () => {
  it("keeps a session's handlers across renders and calls the latest actions", () => {
    const cards = createCopyCardProps<undefined, undefined>();
    const row = session("a");
    const actions = () => ({
      contextMenu: vi.fn(),
      archive: vi.fn(),
      delete: vi.fn(),
      select: vi.fn(),
    });
    cards.setActions(actions());
    const first = cards.handlers(row);
    const latest = actions();
    cards.setActions(latest);

    expect(cards.handlers(row)).toBe(first);
    expect(cards.handlers(session("a"))).not.toBe(first);
    first.onArchive("a", true);
    first.onDelete();
    expect(latest.archive).toHaveBeenCalledWith(row, true);
    expect(latest.delete).toHaveBeenCalledWith(row);
  });

  it("keeps the machine tag until its label changes", () => {
    const cards = createCopyCardProps();
    const row = session("a");
    const first = cards.machine(row, { label: "Mac", local: false });

    expect(cards.machine(row, { label: "Mac", local: false })).toBe(first);
    expect(cards.machine(row, { label: "Studio", local: false })).not.toBe(first);
  });
});
