import { parseHostEpic as parseLegacy } from "../../src/features/tasks/model/hostEpics";
import { routingInput } from "../tasks/model-routing";

/** The epic's fields are not valid, so nothing was written. */
export class EpicInputError extends Error {}

export function parseHostEpic(raw: unknown) {
  try {
    return routingInput(parseLegacy, raw);
  } catch (cause) {
    throw new EpicInputError(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}
