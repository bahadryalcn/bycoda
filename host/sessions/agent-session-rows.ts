/**
 * Session rows for agents: the assistant, Rooms and external MCP clients. An inbox key can name a
 * private server, repository or ticket, so only the owner's own clients get it.
 */
export function agentSessionRows<T extends { inboxAsk?: string }>(
  rows: readonly T[],
): Omit<T, "inboxAsk">[] {
  return rows.map(({ inboxAsk: _key, ...row }) => row);
}
