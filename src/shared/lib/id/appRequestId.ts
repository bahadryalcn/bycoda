/**
 * The Host command id of a message or draft that a Room or an agent asks for. The same request to
 * the same conversation always has the same id, in every window and after a restart, so the Host
 * takes it once. The Host also uses it as the id of the message.
 *
 * It is not a UUIDv7 on purpose: the Host keeps the receipt of an id without an issue time forever.
 */
export async function appRequestCommandId(sessionId: string, requestId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify([sessionId, requestId])),
  );
  return `request-${Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/** Whether a command or message id is from the request of a Room or an agent. */
export const isAppRequestId = (id: string | undefined): boolean =>
  !!id && /^request-[0-9a-f]{64}$/.test(id);
