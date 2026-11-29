import { parseHostEpic as parseLegacy } from "../../src/features/tasks/model/hostEpics";
import { routingInput } from "../tasks/model-routing";
export function parseHostEpic(raw: unknown) {
  return routingInput(parseLegacy, raw);
}
