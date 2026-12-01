import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { OptimisticTurn } from "../../../src/features/connections/model/remoteSessionTypes";
import type { UnsentMessage } from "../../../src/features/connections/model/unsentMessages";
import { UnsentMessages } from "../../../src/features/connections/ui/UnsentMessages";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { languageReady } from "../../../src/shared/i18n";
import { ToastRegion } from "../../../src/shared/ui/ToastRegion";
import "../../../src/styles/index.css";

// Invented messages. Nothing reaches a Host.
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
const refused: UnsentMessage[] = [
  {
    ...message(
      "one",
      "Check the shop totals, then compare them with last month and list every order that differs",
      "This session is already running",
    ),
    saveError: "This computer's Host is unavailable.",
  },
  message(
    "two",
    "Add a test for the shop cart",
    "The shared queue changed. Refresh it before sending.",
  ),
  {
    ...message("three", "List the open shop orders", "This session is already running"),
    returning: true,
  },
];

function Fixture() {
  const [messages, setMessages] = useState(refused);
  const remove = (id: string) =>
    setMessages((list) => list.filter((item) => item.turn.commandId !== id));
  const unlock = (id: string) =>
    setMessages((list) =>
      list.map((item) => (item.turn.commandId === id ? { ...item, returning: undefined } : item)),
    );
  return (
    <>
      <ToastRegion />
      <UnsentMessages
        messages={messages}
        hostLabel="Studio PC"
        disabled={params.get("offline") === "1"}
        onRetry={remove}
        onRemove={remove}
        onUnlock={unlock}
      />
    </>
  );
}

void languageReady.then(() => createRoot(document.getElementById("root")!).render(<Fixture />));
