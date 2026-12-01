/** This computer's Host for a fixture that only needs its saved composer drafts (there are none). */
export const fixtureLocalHost = {
  id: "fixture-local-host",
  name: "This computer (local sync)",
  localHost: true,
  environmentId: "fixture-local-host",
  endpoint: "http://127.0.0.1:1",
};

/** The answer to a native command that concerns this computer's Host, or `undefined`. */
export function answerLocalHost(command: string, args?: object): unknown {
  if (command === "local_host_connect") return fixtureLocalHost;
  if (command === "remote_machines") return [fixtureLocalHost];
  if (command !== "remote_request") return undefined;
  const { method } = args as { method?: string };
  if (method === "composerDrafts.list") return { drafts: [], revision: 0 };
  return null;
}
