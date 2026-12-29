// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SkillPolicy } from "../../../integrations/harness/core/skillPolicy";
import { SkillReachDetails, skillReachWarning, useSkillReach } from "./SkillReach";

const { localHostRequest } = vi.hoisted(() => ({ localHostRequest: vi.fn() }));
vi.mock("../../connections/public/localHost", () => ({ localHostRequest }));
vi.mock("../../connections/public/remoteCommands", () => ({ runMachineCommand: vi.fn() }));

let container: HTMLDivElement;
let root: Root;
const on: SkillPolicy = { disabledNames: [], disabledPaths: [] };

function Screen({ policy }: { policy: SkillPolicy }) {
  const reach = useSkillReach("/repo", undefined, policy);
  return createElement(
    "div",
    null,
    createElement("p", null, skillReachWarning(reach, "design")),
    createElement(SkillReachDetails, { reach, name: "design" }),
  );
}
async function show(policy: SkillPolicy) {
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Screen, { policy })));
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  client = new QueryClient();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("warns when a skill is on and an agent did not get it, and reads again after a switch", async () => {
  localHostRequest.mockResolvedValue({
    agents: ["claude", "codex", "cursor"],
    skills: { design: ["missing", "listed", "search"] },
  });
  await show(on);
  expect(localHostRequest).toHaveBeenCalledWith(
    "workspace.run",
    { command: "list_skill_reach", args: { cwd: "/repo" } },
    true,
  );
  expect(container.querySelector("p")?.textContent).toContain("Claude Code");
  const rows = Array.from(container.querySelectorAll("dt"), (term) => [
    term.textContent,
    term.nextElementSibling?.textContent,
  ]);
  expect(rows).toEqual([
    ["Listed at start", "Codex"],
    ["Found by name through Bycoda", "Cursor"],
    ["Did not arrive", "Claude Code"],
  ]);

  localHostRequest.mockResolvedValue({
    agents: ["claude", "codex", "cursor"],
    skills: { design: ["listed", "listed", "search"] },
  });
  await show({ disabledNames: ["other"], disabledPaths: [] });
  expect(container.querySelector("p")?.textContent).toBe("");
});

it("says nothing instead of guessing when the machine cannot tell", async () => {
  localHostRequest.mockRejectedValue(new Error("Unsupported workspace command"));
  await show(on);
  expect(container.textContent).toBe("");
  localHostRequest.mockResolvedValue({ agents: ["claude"], skills: { design: ["sent"] } });
  await show({ disabledNames: ["other"], disabledPaths: [] });
  expect(container.textContent).toBe("");
});

it("qualifies default-account visibility only for personal Grok .grok and personal Antigravity listings", async () => {
  const reach = {
    agents: ["grok", "antigravity"] as const,
    skills: {
      personalGrok: ["listed", "search"] as const,
      personalAgy: ["listed", "listed"] as const,
      personalClaude: ["listed", "search"] as const,
      projectShared: ["listed", "listed"] as const,
    },
  };
  const renderDetails = async (props: { name: string; scope?: string; source?: string }) => {
    await act(async () => {
      root.render(
        createElement(SkillReachDetails, {
          reach: {
            agents: [...reach.agents],
            skills: Object.fromEntries(
              Object.entries(reach.skills).map(([key, values]) => [key, [...values]]),
            ),
          },
          ...props,
        }),
      );
    });
    return container.textContent ?? "";
  };

  expect(await renderDetails({ name: "personalGrok", scope: "user", source: "grok" })).toContain(
    "Personal-folder visibility assumes the default account.",
  );
  expect(await renderDetails({ name: "personalAgy", scope: "user", source: "agents" })).toContain(
    "Personal-folder visibility assumes the default account.",
  );
  expect(
    await renderDetails({ name: "personalClaude", scope: "user", source: "claude" }),
  ).not.toContain("Personal-folder visibility assumes the default account.");
  expect(
    await renderDetails({ name: "projectShared", scope: "project", source: "grok" }),
  ).not.toContain("Personal-folder visibility assumes the default account.");
});
