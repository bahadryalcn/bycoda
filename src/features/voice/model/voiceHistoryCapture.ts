import type { AssistantResponse } from "../../../shared/model/host-contracts/assistant";
import { pathKey } from "../../../shared/lib/paths";
import type { VoiceHistoryBinding } from "./voiceHistory";
import {
  captureVoiceHistoryScope,
  projectVoiceHistory,
  voiceAnswerVisible,
  voiceHistoryMessageVisible,
  type VoiceHistoryScope,
} from "./voiceHistoryPrivacy";

/**
 * The conversation of one turn, limited to the projects that were in view when its speech began.
 * It refuses every request once one of them is hidden or locked, also during a request.
 */
export function scopedVoiceHistory(
  captured: VoiceHistoryBinding,
  global: boolean,
  paths: readonly string[],
  /** The projects that are visible and not locked now; undefined while no list is known. */
  visibleNow: () => readonly string[] | undefined,
  locked: (path: string) => boolean,
  /** Whether this computer hides or locks a project; it cannot say so for another computer. */
  concealed: () => boolean,
): VoiceHistoryBinding {
  const frozenPaths = Object.freeze([...new Set(paths)]);
  const visible = () => (visibleNow() ?? frozenPaths).filter((path) => !locked(path));
  const allowed = () =>
    frozenPaths.every((path) => visible().some((current) => pathKey(current) === pathKey(path)));
  const assert = () => {
    if (!allowed()) throw new Error("The project is hidden, locked or no longer available.");
  };
  let capturedScope: Promise<VoiceHistoryScope> | undefined;
  const scope = () =>
    (capturedScope ??= captured
      .request({ op: "projects.list" })
      .then((result) =>
        captureVoiceHistoryScope(
          frozenPaths,
          result.projects ?? [],
          visible,
          captured.remote ? undefined : concealed,
        ),
      )
      .catch((error) => {
        capturedScope = undefined;
        throw error;
      }));
  const withheld = new WeakSet<AssistantResponse>();
  const request: VoiceHistoryBinding["request"] = async (input) => {
    assert();
    const result = await captured.request(input);
    assert();
    if (!result.messages) return result;
    const bound = await scope();
    assert();
    const shown = ["threads.send", "threads.sendStatus"].includes(input.op)
      ? voiceAnswerVisible
      : voiceHistoryMessageVisible;
    const messages = result.messages.filter((message) => shown(message, bound));
    const response = { ...result, messages };
    if (
      messages.filter(({ role }) => role === "assistant").length <
      result.messages.filter(({ role }) => role === "assistant").length
    )
      withheld.add(response);
    return response;
  };
  return {
    ...captured,
    request,
    withheld: (response) => withheld.has(response),
    scope,
    current: allowed,
    global,
    open: async () => {
      assert();
      const bound = await scope();
      assert();
      const result = await captured.open();
      assert();
      return { ...projectVoiceHistory(result, global, bound), request, scope: bound };
    },
  };
}
