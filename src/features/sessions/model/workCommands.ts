import { t } from "../../../shared/i18n/core";
import type { BuiltinSkill } from "../../skills";

export const EPIC_COMMAND: BuiltinSkill = {
  kind: "builtin",
  name: "epic",
  invocation: "epic",
  scope: "builtin",
  source: "bycoda",
  get description() {
    return t("Plan this request as an Epic.");
  },
};
export const CREW_COMMAND: BuiltinSkill = {
  kind: "builtin",
  name: "crew",
  invocation: "crew",
  scope: "builtin",
  source: "bycoda",
  get description() {
    return t("Start a crew on this request.");
  },
};
export const AUTOMATION_COMMAND: BuiltinSkill = {
  kind: "builtin",
  name: "automation",
  invocation: "automation",
  scope: "builtin",
  source: "bycoda",
  get description() {
    return t("Schedule this request as an automation.");
  },
};
export const WORK_COMMANDS = [EPIC_COMMAND, CREW_COMMAND, AUTOMATION_COMMAND];

/**
 * A leading `/crew:name request` or `/crew:"Name with spaces" request`. Without a usable name,
 * `crew` is undefined. `null` when the text does not start with the command. A first line with a
 * tab or four spaces before the command is Markdown code, so it is not a command.
 */
export function readCrewCommand(text: string): { crew?: string; request: string } | null {
  if (!/^(?:[^\S\n]*\n)* {0,3}\/crew(?=[:\s]|$)/i.test(text)) return null;
  const match = text.match(/^\s*\/crew:(?:"([^"\r\n]{1,200})"|([^\s"]{1,200}))(?=\s|$)\s*/i);
  if (!match) return { request: "" };
  return { crew: (match[1] ?? match[2]).trim(), request: text.slice(match[0].length).trim() };
}

/** App commands retain their transcript text; execution still uses current tool authority. */
export function consumeWorkCommand(text: string): {
  name: "epic" | "crew" | "automation";
  request: string;
  prompt: string;
  /** The crew `/crew` names. */
  crew?: string;
} | null {
  const crew = readCrewCommand(text);
  if (crew)
    return {
      name: "crew",
      ...crew,
      // The Host starts the crew itself (`host/sessions/owner-crews.ts`) and states the result.
      prompt: `The owner used /crew. bycoda handles the command itself, and its result is stated below. Do not do this work yourself, and do not start or message a crew. Tell the owner the result in one or two sentences. If no result is stated, say that no crew was started.\n\nOwner message:\n${text.trim().slice(1)}`,
    };
  const match = text.match(/^\s*\/(epic|automation)(?=\s|$)\s*/i);
  if (!match) return null;
  const name = match[1].toLowerCase() as "epic" | "automation";
  const request = text.slice(match[0].length).trim();
  if (!request) return { name, request, prompt: "" };
  // The composer opens a typed proposal; this command never delegates creation to a prompt.
  if (name === "automation") return { name, request, prompt: "" };
  const instruction =
    "Create one bycoda Epic with epics.create for the request below. This is a planned parent with board tasks, not a provider-native /goal. Use the current project's saved execution settings and the existing plan approval flow. Do not implement the request in this turn.";
  return {
    name,
    request,
    prompt: `${instruction}\n\nUse existing Conversation Tools and preserve their permission, revision and request identity checks. If the required tool is unavailable, report that no work was created.\n\nOwner request:\n${request}`,
  };
}
