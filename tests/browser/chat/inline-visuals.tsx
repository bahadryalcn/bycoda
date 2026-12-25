import { createRoot } from "react-dom/client";
import { useState } from "react";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { InlineVisual } from "../../../src/features/sessions/ui/InlineVisual";
import { McpAppSubmitContext } from "../../../src/features/sessions/ui/McpAppCard";
import { InlineVisualHost } from "../../../src/features/sessions/hooks/useInlineVisualSource";
import { TranscriptSessionId } from "../../../src/features/sessions/ui/TranscriptSessionId";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { languageReady } from "../../../src/shared/i18n";
import "../../../src/styles/index.css";

const params = new URLSearchParams(location.search);
localStorage.setItem("bycoda.language", "en");
mockWindows("inline-visual-fixture");
const controls = {
  fail: params.has("error"),
  calls: [] as string[],
  sent: [] as string[],
  // Host requests the MCP app card made, and whether the fixture Host remembers the approval.
  requests: [] as { method: string; params: Record<string, unknown> }[],
  approved: params.has("full-access"),
};
Object.assign(window, { inlineVisualFixture: controls });
mockIPC(
  async (command, args) => {
    if (command === "remote_request") {
      const { method, params: input } = args as {
        method: string;
        params: Record<string, unknown>;
      };
      controls.requests.push({ method, params: input });
      if (method === "sessions.inlineVisual") return storedApp;
      if (method === "sessions.mcpApp.modelContext") return { stored: true };
      if (method === "sessions.mcpApp.callTool") {
        if (!controls.approved && input.confirmed !== true)
          return {
            status: "confirm",
            server: "Clerk",
            tool: input.name,
            argumentsPreview: JSON.stringify(input.arguments ?? {}, null, 2),
          };
        controls.approved = true;
        return {
          status: "ok",
          result: {
            untrusted: true,
            source: "mcp-server",
            data: { content: [], structuredContent: { status: "Suspended" } },
          },
        };
      }
      throw new Error("Fixture Host has no such method.");
    }
    if (command === "create_html_preview") {
      controls.calls.push(command);
      if (controls.fail) throw new Error("Preview unavailable. Reload to try again.");
      const preview = args as { path: string; content: string };
      const response = await fetch("/__inline-preview", {
        method: "POST",
        body: preview.content,
        headers: { "x-fixture-mcp-app": preview.path.startsWith("mcp-app://") ? "1" : "0" },
      });
      if (!response.ok) throw new Error("Fixture preview transport failed.");
      return response.text();
    }
    if (command === "inline_visual_read")
      return JSON.stringify(params.has("mcp-app") ? storedApp : storedVisual);
    if (command === "close_html_preview") {
      controls.calls.push(command);
      await fetch(`/__inline-preview/${(args as { token: string }).token}`, { method: "DELETE" });
    }
    return null;
  },
  { shouldMockEvents: true },
);
const internals = (
  window as unknown as {
    __TAURI_INTERNALS__: { convertFileSrc: (path: string, protocol?: string) => string };
  }
).__TAURI_INTERNALS__;
internals.convertFileSrc = (token, protocol) => {
  if (protocol !== "html-preview") throw new Error("Fixture has no file authority.");
  return `${location.origin}/__inline-preview/${encodeURIComponent(token)}`;
};
// A stored page written the way agents are told to: theme variables, no own background.
const storedVisual = {
  version: 1,
  title: "Agent crew",
  height: 260,
  html: `<!doctype html><html><style>.crew{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.card{background:var(--card);border:1px solid var(--border);border-radius:var(--radius);padding:16px}.card b{display:block;margin-bottom:4px}.card span{color:var(--muted-foreground);font-size:12px}.bar{height:8px;border-radius:4px;background:var(--muted);margin-top:12px;overflow:hidden}.bar i{display:block;height:100%}</style><div class="crew"><div class="card"><b>Main agent</b><span>Plans and edits</span><div class="bar"><i style="width:80%;background:var(--chart-1)"></i></div></div><div class="card"><b>Advisor</b><span>Reviews choices</span><div class="bar"><i style="width:55%;background:var(--chart-2)"></i></div></div><div class="card"><b>Subagents</b><span>Search in parallel</span><div class="bar"><i style="width:35%;background:var(--chart-3)"></i></div></div></div></html>`,
};
const storedApp = {
  title: "Clerk · list_users",
  height: 240,
  app: {
    server: "Clerk",
    sessionId: "fixture-session",
    input: { application: "app_fixture" },
    result: { content: [], structuredContent: { name: "Example Review", id: "user_fixture" } },
  },
  html: `<!doctype html><style>
    table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:8px 12px;border-bottom:1px solid var(--border)}
    th{color:var(--muted-foreground);font-weight:500}button{font:inherit;background:none;border:0;color:inherit;padding:0;text-align:left;cursor:pointer}
    button strong,button small{display:block}button small,#status,#mode{color:var(--muted-foreground)}#status,#mode{font-size:12px}
    .bar{display:flex;align-items:center;gap:8px;margin:8px 12px}.bar button{border:1px solid var(--border);border-radius:6px;padding:3px 8px}#status{margin-inline-start:auto}
  </style><table><thead><tr><th>User</th><th>Last sign-in</th><th>Created</th></tr></thead>
  <tbody><tr><td><button id="user" disabled><strong></strong><small>review@example.test</small></button></td><td>Never</td><td>Dec 3, 2026</td></tr></tbody></table>
  <div class="bar"><button id="suspend" disabled>Suspend</button><button id="larger">View larger</button><button id="share">Share selection</button><span id="mode"></span><span id="status" role="status"></span></div><script>
    const button = document.querySelector('#user');
    const status = document.querySelector('#status');
    const mode = document.querySelector('#mode');
    const post = (message) => parent.postMessage({jsonrpc:'2.0', ...message}, '*');
    const done = {};
    let id = 1;
    const ask = (method, params, then) => { done[++id] = then; post({id, method, params}); };
    addEventListener('message', ({data}) => {
      if (data.id === 1 && data.result) { mode.textContent = data.result.hostContext.displayMode; post({method:'ui/notifications/initialized'}); }
      if (data.method === 'ui/notifications/host-context-changed' && data.params.displayMode) mode.textContent = data.params.displayMode;
      if (data.method === 'ui/notifications/tool-input') button.dataset.application = data.params.arguments.application;
      if (data.method === 'ui/notifications/tool-result') {
        const user = data.params.structuredContent;
        button.querySelector('strong').textContent = user.name;
        button.disabled = false;
        document.querySelector('#suspend').disabled = false;
        post({method:'ui/notifications/size-changed', params:{height:document.documentElement.getBoundingClientRect().height}});
        button.onclick = () => ask('ui/message', {role:'user', content:[{type:'text',text:'Show me the user card for '+user.id+' (application '+button.dataset.application+').'}]}, (r) => status.textContent = r.error ? 'Declined' : 'Accepted');
      }
      if (data.id > 1 && done[data.id]) { done[data.id](data); delete done[data.id]; }
    });
    document.querySelector('#suspend').onclick = () => ask('tools/call', {name:'suspend_user', arguments:{id:'user_fixture'}}, (r) => status.textContent = r.error ? 'Declined' : r.result.structuredContent.status);
    document.querySelector('#larger').onclick = () => ask('ui/request-display-mode', {mode: mode.textContent === 'fullscreen' ? 'inline' : 'fullscreen'}, (r) => mode.textContent = r.result.mode);
    document.querySelector('#share').onclick = () => ask('ui/update-model-context', {content:[{type:'text', text:'Selected user_fixture'}]}, (r) => status.textContent = r.error ? 'Not shared' : 'Shared');
    post({id, method:'ui/initialize', params:{protocolVersion:'2026-01-26'}});
  </script>`,
};
applyThemePreference(params.get("theme") === "light" ? "light" : "dark");
await languageReady;

const html = `<!doctype html><html lang="en"><meta charset="utf-8"><style>
:root{--bg:light-dark(#fafaf9,#181818);--text:light-dark(#242422,#e9e9e6);--muted:light-dark(#73736b,#a5a59a);--line:light-dark(#dfdfd8,#383833);--accent:light-dark(#376855,#a9d4ba)}*{box-sizing:border-box}body{margin:0;padding:26px 28px;background:var(--bg);color:var(--text);font:14px/1.55 system-ui}header{display:flex;justify-content:space-between;gap:12px;align-items:start}small{font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}h1{font-size:22px;letter-spacing:-.04em;line-height:1.2;margin:7px 0 9px}p{margin:0;color:var(--muted)}.flow{display:grid;grid-template-columns:1fr 28px 1fr 28px 1fr;align-items:center;margin:27px 0 21px}.step{border-top:2px solid var(--line);padding-top:12px}.step b{display:block;font-size:14px;margin-bottom:3px}.step span{font-size:12px;color:var(--muted)}.arrow{text-align:center;color:var(--muted)}footer{border-top:1px solid var(--line);padding-top:15px;display:flex;gap:16px;justify-content:space-between;align-items:center}button{font:inherit;white-space:nowrap;border:1px solid var(--line);border-radius:7px;background:transparent;color:var(--text);padding:7px 11px;cursor:pointer}button:hover{border-color:var(--accent)}#count{color:var(--accent);font-weight:600}footer p{font-size:12px}@media(max-width:460px){body{padding:20px}.flow{grid-template-columns:1fr;gap:12px;margin:21px 0}.arrow{display:none}.step{padding-top:8px}footer{align-items:start;flex-direction:column;gap:12px}}
</style><header><div><small>Working with references</small><h1>Keep context attached.</h1><p>A selection becomes a reference you can continue from.</p></div></header><div class="flow"><div class="step"><b>01 · Select</b><span>Choose a useful part of the answer.</span></div><div class="arrow">→</div><div class="step"><b>02 · Comment</b><span>Add what you want to change.</span></div><div class="arrow">→</div><div class="step"><b>03 · Continue</b><span>Send both with the next message.</span></div></div><footer><p>Try the interaction. <span id="count">0 references</span></p><button onclick="const n=Number(this.dataset.n||0)+1;this.dataset.n=n;document.getElementById('count').textContent=n+' reference'+(n===1?'':'s')">Add a reference ↗</button></footer></html>`;

const recordSend = (text: string) => {
  controls.sent.push(text);
};

function FixtureAppCard() {
  const [sessionId, setSessionId] = useState("fixture-session");
  return (
    <TranscriptSessionId.Provider value={sessionId}>
      <McpAppSubmitContext.Provider value={params.has("read-only") ? undefined : recordSend}>
        {/* A remote conversation: the card reaches its Host through the native request bridge. */}
        <InlineVisualHost.Provider
          value={{ machineId: "fixture-machine", environmentId: "fixture-environment", sessionId }}
        >
          <InlineVisual
            snapshot={{
              version: 2,
              id: "a".repeat(64),
              title: storedApp.title,
              height: storedApp.height,
            }}
          />
        </InlineVisualHost.Provider>
        {params.has("switcher") && (
          <button
            type="button"
            data-fixture-switch
            onClick={() =>
              setSessionId((id) => (id === "fixture-session" ? "other-session" : "fixture-session"))
            }
          >
            Switch conversation
          </button>
        )}
      </McpAppSubmitContext.Provider>
    </TranscriptSessionId.Provider>
  );
}

createRoot(document.getElementById("root")!).render(
  <main className="chat-pane-background min-h-dvh text-content" data-session-drop="fixture-session">
    <div className="mx-auto flex min-h-dvh w-full max-w-4xl flex-col px-6 py-6 sm:px-10">
      <header className="mb-9 flex items-center justify-between gap-3 text-ui-caption text-(--ui-text-muted)">
        <span>
          bycoda <span className="mx-2">/</span> Chat experience
        </span>
        <span>Local fixture</span>
      </header>
      <div className="mb-7 ml-auto max-w-xl rounded-xl bg-(--ui-surface-raised) px-4 py-3 text-ui-body">
        {params.has("mcp-app")
          ? "Show the review account."
          : "Show me how selected text and comments stay together in the next message."}
      </div>
      <article className="min-w-0 flex-1">
        <p className="mb-3 text-ui-caption text-(--ui-text-muted)">bycoda</p>
        <p className="mb-4 text-ui-body leading-relaxed">
          {params.has("mcp-app")
            ? "I found the review account in Clerk."
            : "The reference keeps the original selection and your comment together. Here’s the flow:"}
        </p>
        {params.has("mcp-app") ? (
          <FixtureAppCard />
        ) : params.has("stored") ? (
          <InlineVisual
            snapshot={{ version: 2, id: "c".repeat(64), title: "Agent crew", height: 260 }}
          />
        ) : (
          <InlineVisual
            snapshot={{ version: 1, title: "From selection to reference", html, height: 340 }}
          />
        )}
        {!params.has("mcp-app") && (
          <p className="mt-4 max-w-2xl text-ui-body leading-relaxed">
            You can edit the comment before sending. Opening the reference brings you back to the
            original answer.
          </p>
        )}
      </article>
      <label className="mt-8 block rounded-xl border border-(--ui-pane-border) bg-(--ui-surface) p-3">
        <span className="sr-only">Message</span>
        <textarea
          aria-label="Message"
          defaultValue="Keep my existing draft."
          className="min-h-16 w-full resize-none bg-transparent text-ui-body outline-none"
        />
        <span className="text-ui-caption text-(--ui-text-muted)">
          GPT-6.1-Sol <span className="mx-2">·</span> upstream
        </span>
      </label>
    </div>
  </main>,
);
