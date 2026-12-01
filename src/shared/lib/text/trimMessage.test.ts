import { expect, it } from "vitest";
import { messageAfterCommand, trimMessage } from "./trimMessage";

it.each([
  ["    /crew:docs Go \n", "    /crew:docs Go"],
  ["\n \r\n    @crews:docs", "    @crews:docs"],
  ["\r    /crew:docs Go\r", "    /crew:docs Go"],
  [" \r\r\n\r\t@crews:docs", "\t@crews:docs"],
  ["\t@crews:docs", "\t@crews:docs"],
  ["  \t@crews:docs", "  \t@crews:docs"],
  ["  /plan Look \n\n", "/plan Look"],
  ["\n\n Fix it\n    code", "Fix it\n    code"],
  ["     ", ""],
  ["\n \n", ""],
])("trims %j to %j", (text, trimmed) => {
  expect(trimMessage(text)).toBe(trimmed);
});

it.each([
  ["", ""],
  [" Fix it", "Fix it"],
  ["   Fix it", "Fix it"],
  ["\nFix it", "Fix it"],
  ["\r\n    @crews:docs", "    @crews:docs"],
  [" \n\n    @crews:docs", "    @crews:docs"],
  ["\r    @crews:docs", "    @crews:docs"],
  [" \r\r    @crews:docs", "    @crews:docs"],
  ["\n\t@crews:docs", "\t@crews:docs"],
  // The phone puts the command and one space before the message.
  ["     @crews:docs", "    @crews:docs"],
])("reads %j after a command as %j", (rest, message) => {
  expect(messageAfterCommand(rest)).toBe(message);
});
