import { useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { AgentTranscript } from "../../../src/features/sessions/ui/AgentTranscript";
import { Composer } from "../../../src/features/sessions/ui/Composer";
import { ComposerCitations } from "../../../src/features/sessions/ui/ComposerCitations";
import {
  extractChatCitations,
  withChatCitations,
  type TerminalCitation,
} from "../../../src/features/sessions/model/chatCitation";
import { consumeQuoteRequest } from "../../../src/features/sessions/model/quoteDraft";
import type { Block } from "../../../src/features/sessions/model/session";
import { TextareaField } from "../../../src/shared/ui/TextareaField";

let terminalId = "";
const launches: unknown[] = [];
mockWindows("main");
mockIPC(
  (command, args) => {
    if (command === "terminal_profiles")
      return {
        profiles: [{ id: "pwsh", name: "PowerShell", path: "pwsh", kind: "pwsh" }],
        defaultId: "pwsh",
      };
    if (command === "pty_spawn" || command === "pty_spawn_command") {
      terminalId = (args as { id: string }).id;
      launches.push(args);
    }
    if (command === "pty_status") return { foreground: false, command: null };
    if (command === "pty_stop_command")
      return emit("pty-data", { id: terminalId, data: btoa("Stopped fixture output\r\n") })
        .then(() => emit("pty-exit", { id: terminalId, code: 1, outputComplete: true }))
        .then(() => null);
    return null;
  },
  { shouldMockEvents: true },
);
Object.assign(window, {
  codeTerminalLaunches: launches,
  finishCodeTerminal: async () => {
    await emit("pty-data", {
      id: terminalId,
      data: btoa("PowerShell fixture output\r\n"),
    });
    await emit("pty-exit", { id: terminalId, code: 7, outputComplete: true });
  },
});

const sentResult: TerminalCitation = {
  version: 1,
  id: "sent-result",
  text: "✓ src/cart.test.ts (4)\n✗ src/price.test.ts (1)\n  Expected 2, received 3",
  comment: "",
  terminal: {
    command: "pnpm test --run src/cart.test.ts src/price.test.ts",
    cwd: "C:/fixture/project",
    shell: "PowerShell",
    exitCode: 1,
    truncated: false,
  },
};

const resultWith = (
  id: string,
  text: string,
  terminal: Partial<TerminalCitation["terminal"]>,
): TerminalCitation => ({
  ...sentResult,
  id,
  text,
  terminal: { ...sentResult.terminal, ...terminal },
});
const stateBlocks: Block[] = [
  resultWith("passed", "All checks passed.", {
    command: "pnpm lint",
    exitCode: 0,
    truncated: true,
  }),
  resultWith("stopped", "Watching for changes", { command: "pnpm watch", exitCode: 130 }),
  resultWith("unknown", "", { command: "pnpm build", exitCode: null, cwd: "", shell: "" }),
].map((result) => ({
  id: result.id,
  role: "user",
  text: withChatCitations("Look at [quote1] please.", [result]),
}));

/** Sent results in every end state, and a failed one in the real composer's draft. */
function TerminalResultStates() {
  const [blocks, setBlocks] = useState(stateBlocks);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <AgentTranscript
          sessionId="result-states"
          cwd="C:/fixture/project"
          harness="codex"
          blocks={blocks}
        />
      </div>
      <Composer
        cwd="C:/fixture/project"
        executionCwd="C:/fixture/project"
        sessionId="result-states"
        focused={false}
        harness="codex"
        model=""
        runtimeMode="supervised"
        hideTopBar
        hideProjectPicker
        inputAriaLabel="Message"
        initialDraft={withChatCitations("Why does [quote1] fail?", [sentResult])}
        onFocus={() => {}}
        onCwdChange={() => {}}
        onModelChange={() => {}}
        onRuntimeModeChange={() => {}}
        onSubmit={(text) => {
          setBlocks((current) => [...current, { id: "from-draft", role: "user", text }]);
          return true;
        }}
      />
    </div>
  );
}

/** Deterministic IPC fixture; never launches a real process. `code-terminal=states` shows results. */
export function CodeTerminalFixture() {
  return new URLSearchParams(location.search).get("code-terminal") === "states" ? (
    <TerminalResultStates />
  ) : (
    <CodeRunFixture />
  );
}

function CodeRunFixture() {
  const [draft, setDraft] = useState("Keep my existing draft.");
  const { text, citations } = extractChatCitations(draft);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <AgentTranscript
          sessionId="code-fixture"
          cwd="C:/fixture/project"
          harness="codex"
          codeExecution={{
            sessionId: "code-fixture",
            projectCwd: "C:/fixture/project",
            native: true,
          }}
          onAddToChat={(added) =>
            setDraft((current) => consumeQuoteRequest(current, null, { id: 1, text: added }).draft)
          }
          blocks={[
            {
              id: "sent-inline",
              role: "user",
              text: withChatCitations("Why does [quote1] fail?", [sentResult]),
            },
            { id: "sent-reply", role: "assistant", text: "The price test expects 2." },
            {
              id: "sent-block",
              role: "user",
              text: withChatCitations("It still fails.", [sentResult]),
            },
            { id: "request", role: "user", text: "Run the command and keep the result." },
            {
              id: "reply",
              role: "assistant",
              text: "```powershell\nWrite-Output 'PowerShell fixture output'\nexit 7\n```\n\n```python\nprint('not a shell command')\n```",
            },
          ]}
        />
      </div>
      <div className="p-3">
        <ComposerCitations
          citations={citations}
          onChange={(next) => setDraft(withChatCitations(text, next))}
        />
        <TextareaField
          label="Chat draft"
          value={text}
          onChange={(event) => setDraft(withChatCitations(event.target.value, citations))}
        />
      </div>
    </div>
  );
}
