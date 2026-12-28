import { SkillMachinesPanel } from "../../../src/features/skills/ui/SkillMachinesPanel";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { QueryProvider } from "../../../src/app/QueryProvider";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { SkillsPage } from "../../../src/features/skills/ui/SkillsPage";
import { applyThemePreference } from "../../../src/features/settings/model/appearance";
import { setLanguagePreference } from "../../../src/shared/i18n";
import { HARNESSES } from "../../../src/shared/model/harnessIdentity";
import { initAppearancePreferences } from "../../../src/features/settings/model/appearancePreferences";
import "../../../src/styles/index.css";

const params = new URLSearchParams(location.search);
const attempts = new Map<string, Record<string, unknown>>();
const document =
  "---\nname: project-guide\ndescription: Project conventions.\n---\n\n# Project guide\n\nPreserve existing drafts and source ownership.\n";
const calls: Record<string, unknown>[] = [];
Object.assign(window, { skillCatalogFixtureCalls: calls });
if (params.has("startCost")) Object.assign(window, { isTauri: true });
mockWindows("main");
mockIPC((command, args = {}) => {
  if (command === "local_host_connect")
    return {
      id: "fixture-local",
      name: "This computer",
      localHost: true,
      environmentId: "fixture-local",
      endpoint: "http://127.0.0.1:1",
    };
  if (command === "remote_request") {
    const request = args as Record<string, unknown>;
    const payload = (request.params ?? {}) as Record<string, unknown>;
    const input = (payload.args ?? {}) as Record<string, unknown>;
    calls.push({ ...payload });
    if (payload.command === "list_skill_reach")
      return {
        agents: ["claude", "codex", "cursor", "grok"],
        skills: {
          "project-guide": [
            params.get("reach") === "missing" ? "missing" : "listed",
            "listed",
            "search",
            "unsupported",
          ],
          bykit: ["off", "off", "off", "off"],
        },
      };
    if (payload.command === "list_skill_start_costs")
      return HARNESSES.map((provider, index) => ({
        provider,
        certainty: index === 0 ? "observed" : index === 5 ? "controlled" : "unknown",
        truncated: index === 0,
        descriptionCharacters: 1296,
        descriptionBytes: 1296,
        skills: [
          { name: "project-guide", descriptionCharacters: 96 },
          { name: "testing-workflow", descriptionCharacters: 864 },
          { name: "release-checklist", descriptionCharacters: 336 },
        ],
      }));
    if (payload.command === "skill_catalog_install") {
      const result = {
        requestId: input.requestId,
        skillId: input.skillId,
        status:
          params.get("result") === "unknown"
            ? "unknown"
            : params.get("result") === "failed"
              ? "failed"
              : "installed",
        ...(params.get("result") === "failed"
          ? { error: "Could not download skill source (HTTP 503)." }
          : {}),
        path: `/fixture/.agents/skills/${input.skillId}/SKILL.md`,
      };
      attempts.set(String(input.requestId), result);
      return result;
    }
    if (payload.command === "skill_catalog_install_status")
      return { ...attempts.get(String(input.requestId)), status: "installed" };
    return [];
  }
  if (command === "list_skills" && params.has("groups"))
    // Enough skills, with long names and descriptions, to exercise the group membership editor.
    return [
      ["frontend-design", "Distinctive, production-grade frontend interfaces."],
      ["impeccable", "Design, critique, audit and polish a frontend interface."],
      ["minimalist-ui", "Clean editorial interfaces with a warm monochrome palette."],
      ["web-design-guidelines", "Review UI code for Web Interface Guidelines compliance."],
      ["systematic-debugging", "Find the root cause before proposing a fix."],
      ["tdd", "Write the failing test first, then the smallest change that passes."],
      ["unslop", "Cut AI tells from any writing."],
      ["redesign-existing-projects-with-a-very-long-skill-name", "Upgrade existing apps."],
    ].map(([name, description]) => ({
      name,
      description,
      scope: "user",
      source: "agents",
      path: `/fixture/.agents/skills/${name}/SKILL.md`,
    }));
  if (command === "list_skills")
    return [
      {
        name: "project-guide",
        description: "Project conventions",
        scope: "project",
        source: "agents",
        path: "/fixture/.agents/skills/project-guide/SKILL.md",
      },
      ...(params.has("reach")
        ? [
            {
              name: "bykit",
              description: "Use for bykit CLI commands, flags, edits and OS tips.",
              scope: "builtin",
              source: "bycoda",
              path: "/fixture/.bycoda-host/skills/bykit/SKILL.md",
            },
          ]
        : []),
    ];
  if (command === "skill_policy_get") return { disabledNames: [], disabledPaths: [] };
  if (command === "read_text_file") return document;
  if (command === "remote_machines") return [];
  if (command.startsWith("plugin:event|")) return null;
  return null;
});
applyThemePreference(params.get("theme") === "light" ? "light" : "dark");
initAppearancePreferences();
function MachinePanelFixture() {
  const [off, setOff] = useState(false);
  const skill = {
    name: "project-guide",
    description: "Project conventions",
    scope: "project" as const,
    source: "agents" as const,
    path: "/fixture/.agents/skills/project-guide/SKILL.md",
  };
  return (
    <div style={{ padding: 16, width: "100%" }}>
      <SkillMachinesPanel
        shown={{ skill, machine: null }}
        lists={[
          { machine: null, skills: [skill], error: null, policyKnown: true },
          {
            machine: { environmentId: "fixture-other", name: "Other computer", cwd: "/other" },
            skills: [],
            error: null,
            policyKnown: true,
          },
        ]}
        isOff={() => off}
        policyTarget={null}
        busy={false}
        transferBlocked={null}
        onToggle={(_, enabled) => setOff(!enabled)}
        onView={() => {}}
        onCopy={() => {}}
      />
    </div>
  );
}
void setLanguagePreference(params.get("lang") === "tr" ? "tr" : "en").then(() => {
  createRoot(window.document.getElementById("root")!).render(
    <QueryProvider>
      <main style={{ display: "flex", height: "100dvh" }}>
        {params.has("machinePanel") ? <MachinePanelFixture /> : <SkillsPage cwd="/fixture" />}
      </main>
    </QueryProvider>,
  );
});
