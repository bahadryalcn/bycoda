import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const read = (...parts: string[]) => readFileSync(join(...parts), "utf8");
const source = read("src", "features", "settings", "ui", "TerminalSettings.tsx");

// Default shell by machine keeps one help channel: the ⓘ popover. The visible subline and the
// popover used to repeat the same rule, so the subline is gone and the popover says it once.
it("keeps Default shell by machine help in one info popover, not a visible subline", () => {
  expect(source).not.toMatch(/descriptionVisible/);
  expect(source).not.toMatch(/description=\{t\("Each machine uses its own shell/);
  expect(source).toMatch(/info=\{\s*<InfoPopover[^>]*label=\{t\("How it works"\)\}/);
});

it("states the open-terminal rule once in the shell popover", () => {
  expect(source.match(/A terminal already open keeps the shell it started with\./g)).toHaveLength(
    1,
  );
  expect(source).not.toMatch(/Applies to new commands on this host/);
  expect(source).not.toMatch(/in this computer's synced sessions/);
});

// OS guidance and the remote `!commands` difference are the facts the popover must keep.
it("keeps OS shell guidance and the remote !commands behavior in the popover", () => {
  expect(source).toMatch(/Automatic follows the system: PowerShell on Windows/);
  expect(source).toMatch(/`!commands` in this server's sessions run on the remote server/);
});

// The Code blocks toggle label already says what it does; its row carries no second sentence.
it("does not repeat the Code blocks toggle label as a row description", () => {
  expect(source).not.toMatch(/description=\{t\(\s*"When a code block you run/);
});

// Error and discovery feedback is not help copy and must survive the consolidation,
// while transient saving/saved status is rendered inline via saveState with zero layout shift.
it("keeps save, discovery and inline saveState feedback on the shell rows", () => {
  expect(source).toMatch(/Could not save the terminal profile\. Select it again to retry\./);
  expect(source).toMatch(/Could not discover shells\. Use Look again to retry\./);
  expect(source).toMatch(/saveState=\{saving \? "saving" : undefined\}/);
  expect(source).toMatch(/saveState=\{saving \? "saving" : saved \? "saved" : undefined\}/);
  expect(source).not.toMatch(/persistence=\{\{ mode: "automatic" \}\}/);
  expect(source).not.toMatch(/Add a machine under Machines to configure its default shell here\./);
});
