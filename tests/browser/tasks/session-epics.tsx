import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import type { RemoteMachine } from "../../../src/features/connections/model/protocol";
import { SessionEpics } from "../../../src/features/tasks/ui/SessionEpics";
import { languageReady } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";

// Invented data in the query cache. No Host is reached.
const machine: RemoteMachine = {
  id: "machine-local",
  name: "This computer",
  endpoint: "http://127.0.0.1:3774",
  environmentId: "env-local",
  localHost: true,
};
const query = new URLSearchParams(location.search);
document.documentElement.classList.toggle("theme-light", query.get("theme") === "light");
const statuses = (query.get("statuses") ?? "running,awaiting-approval").split(",");
const client = new QueryClient({
  defaultOptions: { queries: { staleTime: Infinity, retry: false } },
});
client.setQueryData(
  ["session-epics", machine.id, machine.environmentId],
  statuses.filter(Boolean).map((status, index) => ({
    id: `epic-${index}`,
    title: index ? "Update the shop catalog" : "Rebuild the shop checkout with a shorter form",
    status,
    createdAt: 10 - index,
    machineId: machine.id,
    machineName: machine.name,
    projectIds: ["shop"],
    projects: [],
    origin: { kind: "session", sessionId: "chat", messageId: `m${index}` },
  })),
);

await languageReady;
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={client}>
    <main className="bg-background p-3 text-foreground" data-testid="strip">
      <SessionEpics machine={machine} sessionId="chat" />
    </main>
  </QueryClientProvider>,
);
