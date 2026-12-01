import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { SessionOperatorControl } from "../../../src/features/connections/ui/SessionOperatorControl";
import { languageReady } from "../../../src/shared/i18n";
import { Button } from "../../../src/shared/ui/Button";
import "../../../src/styles/index.css";

// A fake Host in this page. `?off` starts without Operator, `?endFails` refuses Turn off, and
// `?readFails` refuses every read.
const query = new URLSearchParams(location.search);
document.documentElement.classList.toggle("theme-light", query.get("theme") === "light");
let granted: string | null = query.has("off") ? null : "run-1";
const requests = {
  get: async () => {
    if (query.has("readFails")) throw new Error("No answer");
    return { runId: granted };
  },
  end: async (runId: string) => {
    if (query.has("endFails")) throw new Error("No answer");
    const ended = granted === runId;
    if (ended) granted = null;
    document.body.dataset.ended = runId;
    return { ended };
  },
};

function Fixture() {
  const [run, setRun] = useState<string | undefined>("run-1");
  return (
    <main className="flex flex-col gap-2 bg-background p-3 text-foreground">
      <div data-testid="control">
        <SessionOperatorControl scope="host/chat" runId={run} requests={requests} />
      </div>
      <Button size="sm" onClick={() => setRun("run-2")}>
        Next run
      </Button>
      <Button size="sm" onClick={() => setRun(undefined)}>
        Finish run
      </Button>
      {/* Another window, the phone or a queued message. */}
      <Button size="sm" onClick={() => (granted = run ?? null)}>
        Start elsewhere
      </Button>
    </main>
  );
}

await languageReady;
createRoot(document.getElementById("root")!).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Fixture />
  </QueryClientProvider>,
);
