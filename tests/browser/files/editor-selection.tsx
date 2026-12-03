import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FilePane } from "../../../src/features/files/ui/FilePane";
import { newEditorPane, newPlanTab } from "../../../src/features/workspace/model/layout";
import { EditorView } from "@codemirror/view";
import { CodeMirrorEditor } from "../../../src/features/files/ui/CodeMirrorEditor";
import {
  ADD_TO_CHAT_EVENT,
  appendComposerInsert,
  type AddToChatRequest,
} from "../../../src/features/sessions/model/quoteDraft";
import "../../../src/styles/index.css";

localStorage.setItem("bycoda.autosave", "0");
const searchFixture = new URLSearchParams(location.search);
const searchMode = searchFixture.get("search");
const readability = searchFixture.get("readability");
const readabilityDoc =
  readability === "css"
    ? ':root {\n  --brand: #aabbcc;\n  --space: 8px;\n}\na {\n  color: var(--br);\n  background: rgb(12, 34, 56);\n  border-color: red;\n  animation-name: red-spinner;\n  font-family: "red apple";\n}\n'
    : readability === "log"
      ? "[12:00] ERROR connection failed\nINFO ready\nWARN retry\nSUCCESS connected\n"
      : readability === "html"
        ? '<div data-example="--fake: red;">--outside: red;</div>\n<style>\n:root { --real: blue; }\na { color: var(--re); }\n</style>'
        : readability === "large"
          ? Array.from(
              { length: 300 },
              (_, i) =>
                `function block${i}() {\n  // TODO: block${i}\n  return [{ value: (${i}) }];\n}\n`,
            ).join("\n")
          : readability === "deep"
            ? Array.from(
                { length: 1010 },
                (_, i) =>
                  `${" ".repeat((i % 13) * 4)}call${i}(${"argument, ".repeat(6 + (i % 7))}); // TODO: ${i}`,
              ).join("\n")
            : 'function render() {\n  // ! Keep the error visible\n  // TODO: add a loading state\n  const text = "[not a bracket]";\n  return (\n    <section>\n      <span>{text}</span>\n    </section>\n  );\n}\n';
if (searchMode)
  localStorage.setItem("bycoda.diffLayout", searchMode === "split" ? "split" : "inline");
const searchDoc = Array.from({ length: 300 }, (_, index) => `const value${index} = ${index};`).join(
  "\n",
);

// Read the real document: focusing can change which lines CodeMirror renders.
Object.assign(window, {
  __editorDocument(index: number): string {
    const element = document.querySelectorAll<HTMLElement>(".cm-editor")[index];
    const view = element && EditorView.findFromDOM(element);
    if (!view) throw new Error("Fixture editor is not mounted");
    return view.state.doc.toString();
  },
});

function Fixture() {
  const [draft, setDraft] = useState("Explain this code");
  useEffect(() => {
    const add = (event: Event) => {
      const { text } = (event as CustomEvent<AddToChatRequest>).detail;
      setDraft((value) => appendComposerInsert(value, text));
    };
    window.addEventListener(ADD_TO_CHAT_EVENT, add);
    return () => window.removeEventListener(ADD_TO_CHAT_EVENT, add);
  }, []);
  return (
    <main className="grid h-dvh grid-rows-[1fr_auto] gap-4 bg-background-base p-6 text-content">
      <section className="relative flex min-h-0 overflow-hidden rounded-xl border border-content/10">
        <CodeMirrorEditor
          path={
            readability === "css"
              ? "/fixture/src/theme.css"
              : readability === "log"
                ? "/fixture/server.log"
                : readability === "html"
                  ? "/fixture/src/index.html"
                  : readability
                    ? "/fixture/src/value.tsx"
                    : "/fixture/src/value.ts"
          }
          cwd="/fixture"
          commentPath="src/value.ts"
          value={
            readability
              ? readabilityDoc
              : searchMode
                ? searchDoc
                : "const first = 1;\nconst second = 2;\nconsole.log(first + second);\n"
          }
          showDiff={searchMode === "split" || searchMode === "inline"}
          gitOriginal={
            searchMode
              ? readability === "deep"
                ? // Fewer lines before: the panes' own line numbers would need 3 and 4 digits.
                  readabilityDoc.split("\n").slice(25).join("\n")
                : readability
                  ? readabilityDoc.replace("loading state", "pending state")
                  : searchDoc.replaceAll(" = ", " = 1 + ")
              : null
          }
          active
          onSave={() => {}}
          onDirtyChange={() => {}}
          onErrorCountChange={() => {}}
          canAutosave={() => false}
        />
      </section>
      <textarea
        aria-label="Chat draft"
        className="h-28 rounded-xl border border-content/10 p-3"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </main>
  );
}

function PlanFixture() {
  const [text, setText] = useState(
    Array.from({ length: 100 }, (_, index) => `Draft line ${index}`).join("\n"),
  );
  const [pane] = useState(() =>
    newEditorPane(newPlanTab("fixture-session", "fixture-plan", "Plan", "/fixture")),
  );
  const session = {
    id: "fixture-session",
    cwd: "/fixture",
    busy: false,
    blocks: [{ id: "fixture-plan", role: "plan", text }],
  } as never;
  const noop = () => {};
  return (
    <main style={{ height: "600px", width: "100%" }}>
      <FilePane
        pane={pane}
        focused
        visible
        showTabs={false}
        dirtyFileIds={new Set()}
        fileErrorCounts={new Map()}
        sessions={[session]}
        onFocus={noop}
        onSelectFile={noop}
        onCloseFile={noop}
        onCloseOtherFiles={noop}
        onDirtyChange={noop}
        onErrorCountChange={noop}
        onReorderFiles={noop}
        onOpenFile={noop}
        onUpdatePlan={(_session, _block, value) => setText(value)}
        onBuildPlan={noop}
      />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(
  searchFixture.has("plan") ? <PlanFixture /> : <Fixture />,
);
