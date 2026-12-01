import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { OptimisticTurn } from "../../../src/features/connections/model/remoteSessionTypes";
import {
  dropUnsent,
  type UnsentMessage,
} from "../../../src/features/connections/model/unsentMessages";
import { UnsentMessages } from "../../../src/features/connections/ui/UnsentMessages";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { languageReady } from "../../../src/shared/i18n";
import { ToastRegion } from "../../../src/shared/ui/ToastRegion";
import "../../../src/styles/index.css";

// Two invented messages the Host refused. Nothing reaches a Host.
localStorage.setItem("bycoda.language", "en");
const params = new URLSearchParams(location.search);
applyThemePreference(params.get("theme") === "light" ? "light" : "dark");

const message = (commandId: string, text: string, reason: string): UnsentMessage => ({
  reason,
  turn: {
    commandId,
    text,
    attachments: [],
    intent: "default",
    startedAt: 1,
    turnModel: { harness: "codex", id: "codex:test", name: "Test" } as OptimisticTurn["turnModel"],
    refused: true,
  },
});
const refused = [
  message(
    "one",
    "Check the shop totals, then compare them with last month and list every order that differs",
    "This session is already running",
  ),
  message(
    "two",
    "Add a test for the shop cart",
    "The shared queue changed. Refresh it before sending.",
  ),
];

function Fixture() {
  const [messages, setMessages] = useState(refused);
  const remove = (id: string) => setMessages((list) => dropUnsent(list, id));
  return (
    <>
      <ToastRegion />
      <UnsentMessages
        messages={messages}
        hostLabel="Studio PC"
        disabled={params.get("offline") === "1"}
        onRetry={remove}
        onRemove={remove}
      />
    </>
  );
}

void languageReady.then(() => createRoot(document.getElementById("root")!).render(<Fixture />));
