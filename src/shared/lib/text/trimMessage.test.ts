import { expect, it } from "vitest";
import { trimMessage } from "./trimMessage";

it.each([
  ["    /crew:docs Go \n", "    /crew:docs Go"],
  ["\n \r\n    @crews:docs", "    @crews:docs"],
  ["\t@crews:docs", "\t@crews:docs"],
  ["  \t@crews:docs", "  \t@crews:docs"],
  ["  /plan Look \n\n", "/plan Look"],
  ["\n\n Fix it\n    code", "Fix it\n    code"],
  ["     ", ""],
  ["\n \n", ""],
])("trims %j to %j", (text, trimmed) => {
  expect(trimMessage(text)).toBe(trimmed);
});
