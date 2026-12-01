import { expect, it } from "vitest";
import { agentSessionRows } from "./agent-session-rows";

it("keeps the inbox key from agents and leaves everything else", () => {
  const rows: { id: string; title: string; inboxAsk?: string }[] = [
    { id: "ask", title: "Filters", inboxAsk: "github:git.example.com:/shop/app/issues/1" },
    { id: "chat", title: "Checkout" },
  ];
  expect(agentSessionRows(rows)).toEqual([
    { id: "ask", title: "Filters" },
    { id: "chat", title: "Checkout" },
  ]);
  // The shared list keeps its key.
  expect(rows[0]).toHaveProperty("inboxAsk");
});
