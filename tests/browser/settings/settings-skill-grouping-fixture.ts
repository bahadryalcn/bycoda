import { SKILL_GROUPS_KEY } from "../../../src/features/skills";
import { saveLastModelChoice, setHarnessModels } from "../../../src/features/sessions/model/models";
import { registerBuiltinHarnesses } from "../../../src/integrations/harness/core/register";
import { parseCodexModelList } from "../../../src/integrations/harness/providers/codex/codexCatalog";
import { configureHostCommand } from "../../../src/platform/tauri/hostCommand";

/**
 * "Group with AI" with one saved group and a canned model answer (`?skillGrouping=1`). No provider
 * runs: the fixture stands in for the Host's text operation.
 */
const skills: [name: string, description: string][] = [
  ["frontend-design", "Build distinctive, production-grade interfaces."],
  ["web-design-guidelines", "Review interface code against design guidelines."],
  ["break-ui", "Try to break an interface with unusual content and sizes."],
  ["review-animations", "Find motion that feels slow, heavy or out of place."],
  ["react-best-practices", "Write fast React components and data fetching."],
  ["tanstack-query", "Manage server state in React."],
  ["tailwind-design-system", "Build a component library with design tokens."],
  ["webapp-testing", "Test a local web app in a real browser."],
  ["playwright-recording", "Record a browser session as a video."],
  ["ui-demo", "Record a polished walkthrough of a feature."],
  ["launch-video", "Make a short product launch video in code."],
  ["ffmpeg", "Cut, join and convert video files."],
  ["humanizer", "Rewrite text so it reads like its author."],
  ["technical-video-script", "Write a script for a technical video."],
  ["find-skills", "Discover and install agent skills."],
];
const saved = [
  {
    id: "fixture-interface",
    name: "Interface design",
    skillNames: ["frontend-design", "web-design-guidelines"],
    source: "manual",
    updatedAt: 1,
  },
];
const answer = {
  groups: [
    { name: "Interface design", skillNames: ["break-ui", "review-animations"] },
    {
      name: "React development",
      skillNames: ["react-best-practices", "tanstack-query", "tailwind-design-system"],
    },
    {
      name: "Product videos",
      skillNames: ["launch-video", "technical-video-script", "ffmpeg", "playwright-recording"],
    },
    { name: "Feature demos", skillNames: ["ui-demo", "webapp-testing"] },
  ],
};

export const groupingFixtureSkills = skills;

export function installSkillGroupingFixture(): void {
  localStorage.setItem(SKILL_GROUPS_KEY, JSON.stringify(saved));
  registerBuiltinHarnesses();
  setHarnessModels("codex", parseCodexModelList([{ model: "gpt-6.2-terra" }]));
  saveLastModelChoice("codex", "codex:gpt-6.2-terra");
  configureHostCommand(async <T>(command: string): Promise<T> => {
    if (command === "provider.start") return { id: "fixture-grouping" } as T;
    if (command === "provider.poll")
      return {
        state: "done",
        progress: [],
        next: 0,
        result: `\`\`\`json\n${JSON.stringify(answer)}\n\`\`\``,
      } as T;
    if (command === "provider.cancel") return undefined as T;
    throw new Error(`Unexpected Host command in the grouping fixture: ${command}`);
  });
}
