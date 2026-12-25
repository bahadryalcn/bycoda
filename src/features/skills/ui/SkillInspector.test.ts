// @vitest-environment happy-dom
import { act, createElement, createRef } from "react";
import { createRoot } from "react-dom/client";
import { it, expect, vi } from "vitest";
import { SkillInspector } from "./SkillInspector";
it("keeps an unknown remote policy read-only and exposes its path in a nonmodal inspector", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const path = "/skills/arc/SKILL.md";
  const onClose = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(SkillInspector, {
          previewId: "detail",
          previewSkill: { name: "arc", path, scope: "user", source: "agents", description: "" },
          previewMachine: { name: "Mac", environmentId: "mac", cwd: "" },
          cwd: "",
          closePreview: createRef<HTMLButtonElement>(),
          policyTarget: null,
          policyKnown: false,
          policyInMachines: false,
          off: null,
          policySaving: false,
          onToggle: vi.fn(),
          saving: false,
          onClose,
          hasMachines: true,
          detailTab: "machines",
          setDetailTab: vi.fn(),
          showMachines: true,
          machinesPanel: "Mac",
          editingSource: false,
          editable: false,
          split: false,
          setEditing: vi.fn(),
          setSplit: vi.fn(),
          previewMode: "preview",
          setPreviewMode: vi.fn(),
          draft: null,
          dirty: false,
          hasDraft: false,
          savedDocument: null,
          previewText: null,
          previewError: null,
          onRetry: vi.fn(),
          onSave: vi.fn(),
          onChange: vi.fn(),
          onDiscard: vi.fn(),
        }),
      ),
    );
    const panel = host.querySelector('[role="complementary"][aria-label="Skill preview"]')!;
    expect(panel.textContent).toContain(path);
    expect(panel.textContent).toContain("Policy unknown");
    expect(panel.querySelector('[role="switch"]')).toBeNull();
    expect(panel.querySelector('[aria-label="Copy path"]')).toBeTruthy();
    await act(async () =>
      panel.querySelector<HTMLButtonElement>('[aria-label="Close skill preview"]')!.click(),
    );
    expect(onClose).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
