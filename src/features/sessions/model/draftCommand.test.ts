import { expect, it } from "vitest";
import { consumeDraftCommand } from "./draftCommand";
import { consumeOrchestratorCommand } from "./orchestratorCommand";
import { consumePlanCommand } from "./plan";

it.each([
  ["draft", consumeDraftCommand],
  ["plan", consumePlanCommand],
  ["orchestrator", consumeOrchestratorCommand],
])("keeps indented code after /%s as code", (name, consume) => {
  expect(consume(`/${name}\n    /crew:docs Go`).text).toBe("    /crew:docs Go");
  expect(consume(`/${name} \n\n\t@crews:docs`).text).toBe("\t@crews:docs");
  expect(consume(`  /${name.toUpperCase()}  \n Later`).text).toBe("Later");
  expect(consume(`/${name}`).text).toBe("");
});
