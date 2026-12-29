// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { SavedCrewAgent, CrewDefinition } from "../model/crew";
import type { ProjectCrews, useProjectCrews } from "../model/crewClient";
import type { MembershipFilter } from "./CrewLibrarySearch";
import { CrewLibrary } from "./CrewLibrary";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const assignedAgent: SavedCrewAgent = {
  id: "agent-assigned",
  name: "Alice",
  role: "specialist",
  instructions: "Writes tests",
  selection: "fixed",
  candidates: [
    { id: "cand-1", harness: "codex", model: "gpt-5", modelSettings: {}, capabilities: {} },
  ],
  updatedAt: 1,
};

const unassignedAgent: SavedCrewAgent = {
  id: "agent-unassigned",
  name: "Bob",
  role: "reviewer",
  instructions: "Reviews code",
  selection: "fixed",
  candidates: [
    { id: "cand-2", harness: "codex", model: "gpt-5", modelSettings: {}, capabilities: {} },
  ],
  updatedAt: 2,
};

const definition: CrewDefinition = {
  id: "crew-1",
  name: "Core team",
  agents: [
    {
      id: "member-1",
      source: { id: assignedAgent.id, updatedAt: assignedAgent.updatedAt },
      name: assignedAgent.name,
      role: assignedAgent.role,
      instructions: assignedAgent.instructions,
      selection: "fixed",
      candidates: assignedAgent.candidates,
    },
  ],
  policy: {
    maxParallel: 2,
    maxAssignments: 6,
    maxRunMinutes: 30,
    allowSubagents: true,
    runtimeMode: "supervised",
  },
  updatedAt: 1,
};

const data: ProjectCrews = {
  machine: {
    id: "m1",
    name: "Local",
    endpoint: "http://127.0.0.1:3774",
    environmentId: "env-1",
    localHost: true,
  },
  project: { id: "p1", cwd: "/repo", name: "repo" },
  definitions: [definition],
  runs: [],
  agents: [assignedAgent, unassignedAgent],
  catalog: { models: {}, errors: {} },
  modelPoolsSupported: false,
  taskExecutionSupported: true,
};

function Harness() {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [membership, setMembership] = useState<MembershipFilter>("all");
  return createElement(CrewLibrary, {
    cwd: "/repo",
    state: {
      data,
      call: vi.fn(),
      refetch: vi.fn(),
    } as unknown as ReturnType<typeof useProjectCrews>,
    data,
    filters: { query, setQuery, group, setGroup, membership, setMembership },
    newMemberOpen: false,
    onNewMember: vi.fn(),
    onNewMemberClose: vi.fn(),
  });
}

const membershipControls = () => container.querySelectorAll('[aria-label="Team membership"]');

const pickMembership = async (label: string) => {
  const radio = [...container.querySelectorAll('[role="radio"]')].find(
    (entry) => entry.textContent === label,
  ) as HTMLElement | undefined;
  if (radio) {
    await act(async () => {
      radio.click();
    });
    return;
  }
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Team membership"]');
  expect(select).toBeTruthy();
  const option = [...select!.options].find((entry) => entry.textContent === label);
  expect(option).toBeTruthy();
  await act(async () => {
    select!.value = option!.value;
    select!.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

it("renders exactly one Team membership control before and after filtering", async () => {
  const client = new QueryClient();
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client }, createElement(Harness)));
  });

  expect(membershipControls()).toHaveLength(1);
  expect(container.textContent).toContain("Alice");
  expect(container.textContent).toContain("Bob");

  await pickMembership("In teams");
  expect(membershipControls()).toHaveLength(1);
  expect(container.textContent).toContain("Alice");
  expect(container.textContent).not.toContain("Bob");

  await pickMembership("Unassigned");
  expect(membershipControls()).toHaveLength(1);
  expect(container.textContent).not.toContain("Alice");
  expect(container.textContent).toContain("Bob");

  await pickMembership("All");
  expect(membershipControls()).toHaveLength(1);
  expect(container.textContent).toContain("Alice");
  expect(container.textContent).toContain("Bob");
});
